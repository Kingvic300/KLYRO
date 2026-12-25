/**
 * The wallet's Sui account: a Sui multisig of the wallet's passkeys (devices) and, when it has enough
 * guardians that are Klyro wallets, each guardian's first passkey. All read from Stellar, the same way
 * each device reads them from a public node before signing (verify-sui's suiPlanOnChain).
 *
 * The address changes whenever a device or guardian changes, so every address is kept with its keys
 * (sui_accounts): funds left at an earlier one are moved out by one of its devices or, when none of
 * them is still the wallet's (after recovery), by its guardians.
 */
import { SUI_MIN_THRESHOLD, suiMultisig } from '@klyro/sdk/verify/sui'
import type { Ctx } from '../../configuration/context'
import { balances, suiAddress, type SuiNet } from '../../gateway/sui'
import { identityOf } from '../identity.service'
import { stellarNet } from '../stellar/net'
import { readKeys, walletKeys } from '../stellar/state'

/** A multisig's keys as base64 of 33-byte passkey keys. */
export interface SuiPlan {
  devices: string[]
  guardians: string[]
  threshold: number
}

const b64 = (k: Uint8Array) => Buffer.from(k).toString('base64')
const dec = (k: string) => new Uint8Array(Buffer.from(k, 'base64'))
export const planMultisig = (p: SuiPlan) => suiMultisig(p.devices.map(dec), p.guardians.map(dec), p.threshold)
export const compressedB64 = (k: Uint8Array) => b64(suiMultisig([k]).devices[0])

/** The wallet's plan now, from its Stellar contract and its guardians' contracts. */
export async function walletPlan(ctx: Ctx, wallet: string): Promise<{ address: string; plan: SuiPlan } | null> {
  const n = stellarNet(ctx)
  if (!n) return null
  const st = await walletKeys(ctx, n, wallet)
  if (!st.passkeys.length) return null
  const threshold = Math.max(SUI_MIN_THRESHOLD, st.recoveryConfig?.threshold ?? 0)
  // Guardians in parallel, kept in their configured order.
  const firsts = await Promise.all((st.recoveryConfig?.guardians ?? []).filter((g) => g.startsWith('C')).map((g) => readKeys(n, g).then((gs) => gs.passkeys[0] ?? null, () => null)))
  const guardians = firsts.filter((k): k is string => !!k).map(dec)
  const ms = suiMultisig(st.passkeys.map(dec), guardians, threshold)
  return { address: ms.address, plan: { devices: ms.devices.map(b64), guardians: ms.guardians.map(b64), threshold: ms.threshold } }
}

export interface EarlierAccount {
  address: string
  /** Null for the first passkey's own address (before the shared account). */
  plan: SuiPlan | null
}

/** The wallet's current Sui account (recorded, and set as its Sui chain account), and its earlier ones. */
export async function suiHome(ctx: Ctx, n: SuiNet, wallet: string) {
  const now = await walletPlan(ctx, wallet)
  if (!now) return null
  const { address, plan } = now
  const [, who] = await Promise.all([
    ctx.db.query(
      `insert into sui_accounts (address, wallet, network, devices, guardians, threshold) values ($1, $2, $3, $4, $5, $6) on conflict (address) do nothing`,
      [address, wallet, n.name, plan.devices, plan.guardians, plan.threshold],
    ),
    identityOf(ctx, wallet),
  ])
  if (who) await ctx.db.query(`update chain_accounts set address = $4, updated_at = now() where identity_id = $1 and chain = $2 and network = $3 and address <> $4`, [who.id, 'sui', n.name, address])
  const { rows } = await ctx.db.query<{ address: string; devices: string[]; guardians: string[]; threshold: number }>(
    `select address, devices, guardians, threshold from sui_accounts where wallet = $1 and network = $2 and address <> $3 order by created_at desc`,
    [wallet, n.name, address],
  )
  const earlier: EarlierAccount[] = rows.map((r) => ({ address: r.address, plan: { devices: r.devices, guardians: r.guardians, threshold: r.threshold } }))
  const native = who ? suiAddress(new Uint8Array(who.publicKey)) : null
  if (native && native !== address && !earlier.some((e) => e.address === native)) earlier.push({ address: native, plan: null })
  return { address, plan, earlier, native: who ? compressedB64(new Uint8Array(who.publicKey)) : null }
}

/**
 * Who can move what is left at an earlier address: one of the wallet's devices that is still one of its
 * keys, or (none is) its guardians together, or nobody.
 */
export function moverOf(e: EarlierAccount, current: SuiPlan, nativeKey: string | null): 'device' | 'guardians' | 'none' {
  const devices = e.plan ? e.plan.devices : nativeKey ? [nativeKey] : []
  if (devices.some((k) => current.devices.includes(k))) return 'device'
  if (e.plan && e.plan.guardians.length >= e.plan.threshold) return 'guardians'
  return 'none'
}

/** For the app: the account, its keys, its balances, and every earlier address that still holds funds. */
export async function suiHomeView(ctx: Ctx, n: SuiNet, wallet: string) {
  const h = await suiHome(ctx, n, wallet)
  if (!h) return null
  const [{ rows: rescues }, bal, ...olds] = await Promise.all([
    ctx.db.query<{ id: string; from_address: string; asset: string }>(
      `select id, from_address, asset from sui_rescues where ward = $1 and status = 'collecting' and expires_at > now()`,
      [wallet],
    ),
    balances(n, h.address),
    ...h.earlier.map((e) => balances(n, e.address)),
  ])
  const earlier = h.earlier
    .map((e, i) => ({ ...e, balances: olds[i], mover: moverOf(e, h.plan, h.native), rescues: rescues.filter((r) => r.from_address === e.address).map((r) => ({ id: r.id, asset: r.asset })) }))
    .filter((e) => Number(e.balances.SUI) > 0 || Number(e.balances.USDC) > 0)
  return { address: h.address, plan: h.plan, members: h.plan.devices, balances: bal, earlier }
}

/**
 * The wallet's Sui account: a Sui multisig of the wallet's passkeys (devices) and, when it has enough
 * guardians that are Klyro wallets, each guardian's first passkey. All read from Stellar, the same way
 * each device reads them from a public node before signing (verify-sui's suiPlanOnChain).
 *
 * The keys make a new address whenever a device or guardian changes. The wallet can keep the one it had (sui/keep.ts):
 * Sui then takes the new keys' signature for it. Every address is recorded with its keys (sui_accounts): funds left at an earlier one are moved out by one of its devices or, when none of
 * them is still the wallet's (after recovery), by its guardians.
 */
import { SUI_MIN_THRESHOLD, suiMultisig } from '@klyro/sdk/verify/sui'
import type { Ctx } from '../../configuration/context'
import { balances, suiAddress, type SuiNet } from '../../gateway/sui'
import { aliasesOf } from '../../gateway/sui-alias'
import { identityOf } from '../identity.service'
import { keepOffer } from './keep'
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
  /** The keys that sign for it now. Null for the first passkey's own address (before the shared account). */
  plan: SuiPlan | null
}

/** An address whose signer Sui was told (sui_homes). `aliases` null: not yet. `current`: the wallet's keys now, and only they (and its recovery code), sign for it. */
export interface KeptAddress {
  address: string
  aliases: string[] | null
  signer: SuiPlan | null
  current: boolean
  /** The recovery code that may sign for it too, or null. */
  code: string | null
}

/**
 * The wallet's Sui address (recorded, and set as its Sui chain account), the keys that sign for it, and its earlier ones.
 * `account` is what the wallet's keys (`now`) make by themselves; `address` is that, or an address kept from before.
 */
export async function suiHome(ctx: Ctx, n: SuiNet, wallet: string) {
  const now = await walletPlan(ctx, wallet)
  if (!now) return null
  const { address: account, plan: keys } = now
  const [, who, { rows: homes }, { rows: codeRows }] = await Promise.all([
    ctx.db.query(
      `insert into sui_accounts (address, wallet, network, devices, guardians, threshold) values ($1, $2, $3, $4, $5, $6) on conflict (address) do nothing`,
      [account, wallet, n.name, keys.devices, keys.guardians, keys.threshold],
    ),
    identityOf(ctx, wallet),
    ctx.db.query<{ address: string }>('select address from sui_homes where wallet = $1 and network = $2 order by created_at desc', [wallet, n.name]),
    ctx.db.query<{ address: string }>('select address from sui_code_owners where wallet = $1', [wallet]),
  ])
  const codes = codeRows.map((r) => r.address)
  const { rows: all } = await ctx.db.query<{ address: string; devices: string[]; guardians: string[]; threshold: number }>(
    `select address, devices, guardians, threshold from sui_accounts where wallet = $1 and network = $2 order by created_at desc`,
    [wallet, n.name],
  )
  const planOf = (a: string): SuiPlan | null => {
    const r = all.find((x) => x.address === a)
    return r ? { devices: r.devices, guardians: r.guardians, threshold: r.threshold } : null
  }
  const kept: KeptAddress[] = await Promise.all(
    homes.map(async ({ address: a }) => {
      const aliases = await aliasesOf(n, a)
      const signedBy = aliases ? (aliases.find((x) => planOf(x)) ?? null) : a
      const signers = aliases?.filter((x) => !codes.includes(x))
      return { address: a, aliases, signer: signedBy ? planOf(signedBy) : null, current: signers?.length === 1 && signers[0] === account, code: aliases?.find((x) => codes.includes(x)) ?? null }
    }),
  )
  const home = kept.find((k) => k.current)
  const address = home?.address ?? account
  // The keys' own address may itself be one whose signer was changed (a device added, then removed again): its aliases say who signs.
  const plan = home ? keys : (kept.find((k) => k.address === account && k.aliases)?.signer ?? keys)
  if (who) await ctx.db.query(`update chain_accounts set address = $4, updated_at = now() where identity_id = $1 and chain = $2 and network = $3 and address <> $4`, [who.id, 'sui', n.name, address])
  const earlier: EarlierAccount[] = all.filter((r) => r.address !== address).map((r) => ({ address: r.address, plan: kept.find((k) => k.address === r.address && k.aliases)?.signer ?? planOf(r.address) }))
  const native = who ? suiAddress(new Uint8Array(who.publicKey)) : null
  if (native && native !== address && !earlier.some((e) => e.address === native)) earlier.push({ address: native, plan: null })
  return { wallet, address, account, now: keys, kept, plan, earlier, native: who ? compressedB64(new Uint8Array(who.publicKey)) : null }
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
    .map((e, i) => ({ ...e, balances: olds[i], mover: moverOf(e, h.now, h.native), rescues: rescues.filter((r) => r.from_address === e.address).map((r) => ({ id: r.id, asset: r.asset })) }))
    .filter((e) => Number(e.balances.SUI) > 0 || Number(e.balances.USDC) > 0)
  const offer = await keepOffer(ctx, n, h, () => h.address === h.account && Number(bal.SUI) === 0 && Number(bal.USDC) === 0)
  // `keep`: the devices changed and the address people know can stay, with this many approvals.
  // `code`: the recovery code Sui takes for this address too. Null when there is none; undefined when this server can't set one.
  return { address: h.address, code: ctx.cfg.SUI_KEEP_ADDRESS ? (h.kept.find((k) => k.address === h.address)?.code ?? null) : undefined, plan: h.plan, members: h.now.devices, balances: bal, earlier, keep: offer ? { address: offer.address, steps: offer.steps, devices: offer.signers?.devices ?? [] } : null }
}

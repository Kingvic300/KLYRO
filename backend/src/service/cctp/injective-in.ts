/**
 * INJ into USDC in Klyro. Apart from any wallet the person has on Injective, each Klyro account gets one swap address there
 * whose key Klyro makes from its relayer key and the account. Whatever INJ arrives (from any wallet or exchange) goes:
 *
 *   swapping   the address swaps its INJ for USDC through LI.FI, paid to itself: at least 98% of the market, or it waits.
 *   burning    that USDC, less Klyro's fee, is burned for the person's account on Stellar. evm-burn.ts follows it there.
 *   fee        Klyro's fee goes to the relayer. The person's money left first.
 *   done
 *
 * An address holds one account's money only, so its balance says what is there and nothing can be mixed up. Every transaction
 * is saved before it is sent, and a second is made only once the first certainly failed. Too little INJ, or a poor price,
 * waits at the address. Changing BASE_RELAYER_KEY changes these addresses: empty them first.
 */
import { concat, formatUnits, keccak256, toHex, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import type { Ctx } from '../../configuration/context'
import { bad, unavailable } from '../../exception/errors'
import { identityOf } from '../identity.service'
import { evmNets, walletAddressOf } from '../../gateway/evm-wallet'
import { evmWallet, evmWalletFor, type EvmWallet, type Pending } from '../../gateway/base'
import { lifiCall, lifiOn, lifiPrice, INJECTIVE_ID } from '../../gateway/lifi'
import { usdPrice } from '../../gateway/market'
import { randomToken } from '../../utils/encoding'
import { injOf } from '../injective-address'
import { toUnits } from '../stellar/actions'
import { stellarNet, type StellarDeployment } from '../stellar/net'
import { burnToStellarArgs } from './cctp'
import { publicBurn, recordBurn } from './evm-burn'
import { cctpFee, cctpOff, flatFee } from './transfers'

type Row = Record<string, any>
/** INJ kept at the address for its own transactions: a swap, an approval, a burn and the fee, at several times the usual gas price. */
const GAS_KEPT = 5n * 10n ** 15n
/** The least INJ worth swapping. */
export const INJ_LEAST = 5n * 10n ** 17n
/** The swap must pay at least this much of the market price, in basis points. */
const FAIR = 9_800n
/** How long an opened address is looked at every few seconds. */
const WATCH_HOURS = 24

/** Null when INJ can be taken in, else why not. */
export function injInOff(ctx: Ctx): string | null {
  const off = cctpOff(ctx, 'injective')
  if (off) return off
  if (ctx.cfg.STELLAR_NETWORK !== 'mainnet' || !ctx.cfg.BASE_RELAYER_KEY) return 'Swapping INJ is not switched on.'
  if (!lifiOn(ctx, INJECTIVE_ID)) return 'Swapping on Injective is switched off.'
  return null
}

/** The key of an account's address on Injective. Never leaves the server and is never stored. */
const keyFor = (ctx: Ctx, address: string) => keccak256(concat([ctx.cfg.BASE_RELAYER_KEY as Hex, toHex(`klyro:injective-in:v1:${address}`)]))

/** Klyro's fee on `usdc` (6 decimals): what sending the other way costs. */
export const inFee = (ctx: Ctx, usdc: bigint) => (toUnits(cctpFee(ctx, formatUnits(usdc, 6))) + flatFee(ctx) + 9n) / 10n

const show = (inj: bigint | string) => String(+Number(formatUnits(BigInt(inj), 18)).toFixed(6))

/**
 * The person's own wallet on Injective, whose key only their passkey is. Null where wallets there are switched off. With one, the app
 * no longer shows the swap address, so INJ from outside waits where Klyro holds no key; an address someone saved keeps working.
 */
async function ownWallet(ctx: Ctx, address: string): Promise<string | null> {
  if (!ctx.cfg.EVM_WALLETS_ENABLED || !evmNets(ctx).some((e) => e.id === 'injective')) return null
  const who = await identityOf(ctx, address)
  return who ? injOf(walletAddressOf(new Uint8Array(who.publicKey))) : null
}

/** The account's address there, watched closely from now, with what is happening at it. */
export async function injectiveIn(ctx: Ctx, address: string) {
  const off = injInOff(ctx)
  if (off) throw unavailable(off, 'injective_off')
  const at = privateKeyToAccount(keyFor(ctx, address)).address
  const { rows } = await ctx.db.query(
    `insert into injective_addresses (address, deposit_address, watch_until) values ($1, $2, now() + make_interval(hours => $3))
      on conflict (address) do update set watch_until = excluded.watch_until returning deposit_address`,
    [address, at.toLowerCase(), WATCH_HOURS],
  )
  // Shown only when it is the address on file: after a key change, money sent to the new one would not be the one watched.
  if (rows[0].deposit_address !== at.toLowerCase()) throw unavailable('Your Injective address cannot be shown right now. Klyro is looking into it.', 'injective_off')
  const swaps = await ctx.db.query(`select s.*, to_jsonb(b) as burn from injective_swaps s left join cctp_burns b on b.burn_tx = s.burn_tx where s.address = $1 order by s.created_at desc limit 10`, [address])
  const asker = evmWallet(ctx, 'injective')!.address
  const price = await lifiPrice(ctx, 'toUsdc', 10n ** 18n, asker).catch(() => null)
  return {
    /** Their own wallet: the address to show. */
    own: await ownWallet(ctx, address),
    address: injOf(at),
    evmAddress: at,
    minInj: show(INJ_LEAST),
    gasKeptInj: show(GAS_KEPT),
    usdcPerInj: price ? formatUnits(price.out, 6) : null,
    fees: { bps: ctx.cfg.CCTP_FEE_BPS, flatUsdc: ctx.cfg.CROSS_CHAIN_FLAT_FEE_USDC },
    swaps: swaps.rows.map(publicSwap),
  }
}

export function publicSwap(o: Row) {
  const b = o.burn ? publicBurn(o.burn) : null
  return {
    id: o.id as string,
    inj: show(o.inj_in),
    /** 'swapping', then 'moving' to Stellar, then 'done'. */
    stage: b?.status === 'minted' ? ('done' as const) : o.burn_tx ? ('moving' as const) : ('swapping' as const),
    usdc: b?.received ?? (o.usdc_units && o.fee_units ? formatUnits(BigInt(o.usdc_units) - BigInt(o.fee_units), 6) : null),
    fee: o.fee_units ? formatUnits(BigInt(o.fee_units), 6) : null,
    note: b?.note ?? o.error ?? null,
    createdAt: new Date(o.created_at).toISOString(),
  }
}

/** Opens a swap for INJ that arrived, then takes every open one as far as it goes (worker). */
export async function injectiveInTick(ctx: Ctx) {
  const n = stellarNet(ctx)
  // Switched off, nothing new is taken in or swapped. A burn already made is finished by burnTick whatever this says.
  if (!n || injInOff(ctx)) return
  const due = await ctx.db.query(
    `update injective_addresses set checked_at = now() where address in (
       select a.address from injective_addresses a
        where (a.watch_until > now() or a.checked_at < now() - interval '1 hour')
          and not exists (select 1 from injective_swaps s where s.address = a.address and s.status <> 'done')
        order by a.checked_at limit 25) returning *`,
  )
  await Promise.all(due.rows.map((a) => look(ctx, a).catch((e) => ctx.log.warn({ err: (e as Error).message }, 'injective: balance not read'))))
  const open = await ctx.db.query(`select * from injective_swaps where status <> 'done' order by updated_at limit 20`)
  await Promise.all(open.rows.map((o) => advance(ctx, n, o)))
}

async function look(ctx: Ctx, a: Row) {
  const w = walletFor(ctx, a.address, a.deposit_address)
  const held = await w.ethBalance()
  if (held < INJ_LEAST) return
  await ctx.db.query(`insert into injective_swaps (id, address, inj_in) values ($1, $2, $3) on conflict do nothing`, [`ij_${randomToken(8)}`, a.address, held.toString()])
}

function walletFor(ctx: Ctx, address: string, expected: string): EvmWallet {
  const w = evmWalletFor(ctx, 'injective', keyFor(ctx, address))
  if (w.address.toLowerCase() !== expected) throw new Error('the Injective address does not match its key: was BASE_RELAYER_KEY changed?')
  return w
}

/** Changes a swap only if it is still where we read it; null when something else moved it. */
async function move(ctx: Ctx, o: Row, set: string, args: unknown[] = []): Promise<Row | null> {
  const { rows } = await ctx.db.query(`update injective_swaps set ${set}, updated_at = now() where id = $1 and status = $2 and evm_pending->>'hash' is not distinct from $3 returning *`, [o.id, o.status, o.evm_pending?.hash ?? null, ...args])
  return rows[0] ?? null
}
/** Saves the signed transaction before it goes out. Refused if another is already saved. */
const saveFor = (ctx: Ctx, o: Row) => async (p: Pending) => {
  const { rowCount } = await ctx.db.query('update injective_swaps set evm_pending = $3, updated_at = now() where id = $1 and status = $2 and evm_pending is null', [o.id, o.status, JSON.stringify(p)])
  if (!rowCount) throw new Error('Another transaction is already in flight for this swap.')
}

async function advance(ctx: Ctx, n: StellarDeployment, row: Row) {
  try {
    const a = (await ctx.db.query('select deposit_address from injective_addresses where address = $1', [row.address])).rows[0]
    const w = walletFor(ctx, row.address, a.deposit_address)
    let o: Row | null = row
    for (let i = 0; o && o.status !== 'done' && i < 8; i++) {
      if (o.evm_pending) o = await settle(ctx, w, o)
      else {
        const sent: boolean = o.status === 'swapping' ? await swap(ctx, w, o) : o.status === 'burning' ? await burn(ctx, n, w, o) : await payFee(ctx, w, o)
        o = sent ? ((await ctx.db.query('select * from injective_swaps where id = $1', [o.id])).rows[0] ?? null) : null
      }
    }
  } catch (e) {
    ctx.log.warn({ swap: row.id, err: (e as Error).message }, 'injective: a step did not go through; it is tried again')
    await ctx.db.query(`update injective_swaps set attempts = attempts + 1, error = $2, updated_at = now() where id = $1 and status <> 'done'`, [row.id, 'A step did not go through. Klyro is trying again; your money is safe.'])
  }
}

/** What became of the transaction in flight, and so where the swap is now. Null: not known yet. */
async function settle(ctx: Ctx, w: EvmWallet, o: Row): Promise<Row | null> {
  const f = await w.fateOf(o.evm_pending as Pending)
  if (f.state === 'unknown') return null
  if (f.state === 'dead') return move(ctx, o, 'evm_pending = null')
  const hash = o.evm_pending.hash as string
  if (o.status === 'swapping') {
    // All the USDC there: the address is this account's alone.
    const got = await w.usdcBalance()
    const fee = inFee(ctx, got)
    if (got <= fee || got < (f.paidOut ?? 0n)) throw new Error('the node does not show the USDC yet')
    return move(ctx, o, `status = 'burning', swap_tx = $4, usdc_units = $5, fee_units = $6, evm_pending = null, error = null`, [hash, got.toString(), fee.toString()])
  }
  if (o.status === 'burning') {
    const amount = formatUnits(BigInt(o.usdc_units) - BigInt(o.fee_units), 6)
    // Recorded before the swap moves on: this is what mints it on Stellar. Once per burn, however often it is asked.
    const seen = await ctx.db.query('select 1 from cctp_burns where burn_tx = $1', [hash])
    if (!seen.rows.length) await recordBurn(ctx, { address: o.address, network: 'injective', amount, burnTx: hash, from: { amount: show(o.inj_in), asset: 'INJ' } })
    return move(ctx, o, `status = 'fee', burn_tx = $4, evm_pending = null, error = null`, [hash])
  }
  return move(ctx, o, `status = 'done', fee_tx = $4, evm_pending = null, error = null`, [hash])
}

async function swap(ctx: Ctx, w: EvmWallet, o: Row) {
  const units = (await w.ethBalance()) - GAS_KEPT
  if (units <= 0n) throw bad('nothing to swap')
  const usd = await usdPrice(ctx, 'injective-protocol')
  if (!usd) throw unavailable('No price for INJ right now.', 'no_price')
  const least = (((units * BigInt(Math.round(usd * 1e6))) / 10n ** 18n) * FAIR) / 10_000n
  const call = await lifiCall(ctx, 'toUsdc', units, { from: w.address, to: w.address, least, key: o.id })
  if (!call) {
    await move(ctx, o, 'error = $4', ['The price is poor right now. Klyro swaps it as soon as the price is fair.'])
    return false
  }
  await w.sendSaved({ to: call.to, data: call.data, value: call.value }, saveFor(ctx, o))
  return true
}

async function burn(ctx: Ctx, n: StellarDeployment, w: EvmWallet, o: Row) {
  const units = BigInt(o.usdc_units) - BigInt(o.fee_units)
  await w.allow(w.contracts.tokenMessenger, units)
  await w.sendSaved(w.burnCall(burnToStellarArgs(n, units, o.address)), saveFor(ctx, o))
  return true
}

async function payFee(ctx: Ctx, w: EvmWallet, o: Row) {
  await w.sendSaved(w.transferCall(evmWallet(ctx, 'injective')!.address as Address, BigInt(o.fee_units)), saveFor(ctx, o))
  return true
}

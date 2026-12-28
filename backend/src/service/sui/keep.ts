/**
 * Keeping a wallet's Sui address when its devices change. Its keys now make a new account; with one approval the old address
 * names that account as the only one that signs for it, so the address people know stays, and a revoked device stops working
 * there. The first time takes two approvals: Sui wants the address's alias list to exist first.
 */
import type { Ctx } from '../../configuration/context'
import { ApiError, unavailable } from '../../exception/errors'
import { usdPrice } from '../../gateway/market'
import { balances, fromUnits, toUnits, type SuiNet } from '../../gateway/sui'
import { buildKeep } from '../../gateway/sui-alias'
import type { suiHome } from './home'

type Home = NonNullable<Awaited<ReturnType<typeof suiHome>>>

/** Gas of each step, measured on Sui devnet on 2026-12-27: making the alias list keeps storage, changing it does not. */
const KEEP_GAS_SUI = { first: 0.0065, last: 0.0025 }

/** What the app may offer: the address to keep and how many approvals are left. Null when nothing is out of date. */
export async function keepOffer(ctx: Ctx, n: SuiNet, h: Home, currentIsEmpty: () => boolean | Promise<boolean>) {
  if (!ctx.cfg.SUI_KEEP_ADDRESS) return null
  // An address already kept once, whose signer is out of date: always worth fixing, a revoked device may still sign there.
  const stale = h.kept.find((k) => k.aliases && !k.current)
  if (stale) return { address: stale.address, steps: 1, signers: stale.signer }
  // Otherwise the last address before this change, unless people were already given the new one and it holds money.
  const last = h.earlier.find((e) => e.plan && e.plan.devices.some((d) => h.now.devices.includes(d)))
  if (!last || h.kept.some((k) => k.current) || !(await currentIsEmpty())) return null
  const started = h.kept.find((k) => k.address === last.address && k.aliases)
  return { address: last.address, steps: started ? 1 : 2, signers: last.plan }
}

export async function prepareKeep(ctx: Ctx, n: SuiNet, h: Home, me: string) {
  if (!ctx.cfg.SUI_KEEP_ADDRESS) throw unavailable('Keeping your Sui address is not switched on yet.', 'not_configured')
  const offer = await keepOffer(ctx, n, h, async () => Object.values(await balances(n, h.account)).every((v) => Number(v) === 0))
  if (!offer) return null
  if (!offer.signers?.devices.includes(me)) throw new ApiError(403, 'forbidden', 'This device was added after that address was made, so it can’t approve this. Use one of your earlier devices.')
  const last = offer.steps === 1
  // The recovery code stays named: only the devices changed.
  const code = last ? (h.kept.find((k) => k.address === offer.address)?.code ?? null) : null
  const r = await prepareSigners(ctx, n, h.wallet, offer.address, last ? [h.account, ...(code ? [code] : [])] : null, {
    title: last ? 'Update your devices on Sui' : 'Keep your Sui address (1 of 2)',
    what: last ? 'Your Sui address stays the same. The devices on your Klyro account, and only those, will be able to use it.' : 'Gets your Sui address ready to stay the same when your devices change. One more approval finishes it.',
  })
  return r.blocked ? r : { ...r, address: offer.address, signer: last ? h.account : null, code, plan: offer.signers }
}

/** One change to who signs for `address` (`signers` null: its list is made, which must come first), with Klyro's fee, built and dry-run. */
export async function prepareSigners(ctx: Ctx, n: SuiNet, wallet: string, address: string, signers: string[] | null, words: { title: string; what: string }) {
  const [bal, suiUsd] = await Promise.all([balances(n, address), usdPrice(ctx, 'sui')])
  if (suiUsd === null) throw unavailable('Prices are unavailable, so the Sui fee can’t be worked out. Try again in a minute.', 'no_price')
  const usd = Math.max(ctx.cfg.EVM_FEE_MIN_USD, (signers ? KEEP_GAS_SUI.last : KEEP_GAS_SUI.first) * suiUsd * (1 + ctx.cfg.EVM_FEE_MARKUP_BPS / 10_000))
  const inUsdc = toUnits(usd.toFixed(6), 6)
  const inSui = toUnits((usd / suiUsd).toFixed(9), 9)
  const asset = toUnits(bal.USDC ?? '0', 6) >= inUsdc && n.usdc ? ('USDC' as const) : ('SUI' as const)
  const amount = asset === 'USDC' ? inUsdc : inSui
  const places = asset === 'USDC' ? 6 : 9
  const fee = { asset, to: ctx.cfg.SUI_FEE_COLLECTOR ?? n.sponsor.toSuiAddress(), amount }
  const text = `${fromUnits(amount, places)} ${asset} (about $${usd.toFixed(usd < 0.1 ? 3 : 2)})`
  const preview = {
    title: words.title,
    summary: `${words.what} Fee: ${text}, paid from that address.`,
    network: `sui-${n.name}`,
    risks: [] as { level: 'block'; code: string; title: string; explain: string }[],
    effects: [{ asset, delta: `-${fromUnits(amount, places)}` }],
    fee: { amount: fromUnits(amount, places), units: amount.toString(), asset, usd: Number(usd.toFixed(4)), to: fee.to },
    feePaidBy: 'you',
  }
  const blocked = (code: string, title: string, explain: string) => ({ blocked: true as const, preview: { ...preview, risks: [{ level: 'block' as const, code, title, explain }] } })
  if (toUnits(bal[asset] ?? '0', places) < amount) return blocked('balance', 'Not enough on Sui for the fee', `The fee is ${text}, in USDC or SUI at that address.`)
  const bytes = await buildKeep(n, address, signers, fee)
  const dry = await n.client.simulateTransaction({ transaction: bytes })
  if (dry.$kind !== 'Transaction' || !dry.Transaction.status.success) return blocked('simulation', 'The network would refuse this', 'Try again in a minute.')
  // Known before it is sent, so a lost answer never leaves an address whose signer Klyro can't find. Sui says whether it has aliases.
  await ctx.db.query('insert into sui_homes (address, wallet, network) values ($1, $2, $3) on conflict (address) do nothing', [address, wallet, n.name])
  return { blocked: false as const, bytes, preview, fee }
}

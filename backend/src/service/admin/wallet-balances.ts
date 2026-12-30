/**
 * What one wallet holds on every chain Klyro runs. The Stellar wallet is a contract (C…), which Horizon
 * does not serve, so it is read from the token contracts. Also what a developer's customer holds, as far as Klyro can know.
 */
import { formatUnits, type Address } from 'viem'
import { adapter, adapters } from '../../chains/adapters'
import type { Ctx } from '../../configuration/context'
import { bad, notFound } from '../../exception/errors'
import { extraBalances } from '../../gateway/chains'
import { ugnotOf } from '../../gateway/gno-transfer'
import { balancesOn, evmNet, evmNets, walletAddressOf } from '../../gateway/evm-wallet'
import { identityOf } from '../identity.service'
import { starknetNet } from '../starknet/net'
import { CHAINS } from '../stellar/bridge'
import { stellarNet, tokens } from '../stellar/net'
import { balancesOf } from '../stellar/state'
import { balances as horizonBalances } from './admin'
import { PAID_TO_APP, linkedAccounts } from './transactions'

export interface ChainHolding {
  chain: string
  network: string
  name: string
  address: string | null
  /** Null when there is no account on this chain, or when the chain could not be read. */
  assets: { asset: string; amount: string }[] | null
  error?: string
}

/** Read here, not through an adapter. Their addresses are made on the person's phone, so there is none until they open it there. */
const DIRECT = ['bitcoin', 'gno']

const within = <T>(ms: number, p: Promise<T>) => {
  let timer: NodeJS.Timeout
  return Promise.race([p, new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error('The network did not answer in time.')), ms)))]).finally(() => clearTimeout(timer))
}

async function read(ctx: Ctx, chain: string, network: string, address: string): Promise<ChainHolding['assets']> {
  if (chain === 'stellar') {
    const n = stellarNet(ctx)!
    if (address.startsWith('G')) {
      const h = await horizonBalances(ctx, address)
      if (!h || h.exists === null) throw new Error('Horizon did not answer.')
      return [{ asset: 'XLM', amount: h.xlm ?? '0' }, { asset: 'USDC', amount: h.usdc ?? '0' }]
    }
    const raw = await balancesOf(n, address)
    return Object.values(tokens(n)).map((t) => ({ asset: t.symbol, amount: formatUnits(BigInt(raw[t.symbol] ?? '0'), t.decimals) }))
  }
  if (chain === 'bitcoin') return (await extraBalances(ctx, 'bitcoin', address)).map((b) => ({ asset: b.symbol, amount: String(b.amount) }))
  if (chain === 'gno') return [{ asset: 'GNOT', amount: formatUnits(await ugnotOf(ctx, address), 6) }]
  const evm = chain === 'evm' ? evmNet(ctx, network) : null
  if (evm) {
    const b = await balancesOn(evm, address as Address)
    return [{ asset: evm.native.symbol, amount: formatUnits(b.native, 18) }, { asset: 'USDC', amount: formatUnits(b.usdc, 6) }, ...(evm.usdt ? [{ asset: 'USDT', amount: formatUnits(b.usdt, 6) }] : [])]
  }
  const raw = await adapter(ctx, chain, network)!.balances!(address)
  // Starknet answers in base units; the other adapters already answer in whole coins.
  const sn = chain === 'starknet' ? starknetNet(ctx) : null
  return Object.entries(raw).map(([asset, v]) => {
    const t = sn && Object.values(sn.tokens).find((x) => x.symbol === asset)
    return { asset, amount: t ? formatUnits(BigInt(v), t.decimals) : v }
  })
}

export async function holding(ctx: Ctx, r: Pick<ChainHolding, 'chain' | 'network' | 'name' | 'address'>): Promise<ChainHolding> {
  if (!r.address) return { ...r, assets: null }
  if (!DIRECT.includes(r.chain) && !(r.chain === 'evm' && evmNet(ctx, r.network)) && !adapter(ctx, r.chain, r.network)?.balances) return { ...r, assets: null, error: 'Balances are not read for this network.' }
  try {
    return { ...r, assets: await within(20_000, read(ctx, r.chain, r.network, r.address)) }
  } catch (e) {
    return { ...r, assets: null, error: (e as Error).message.slice(0, 160) }
  }
}

/** Null for a key that is not a point on the curve: one bad record must not hide the other networks. */
const evmAddressOf = (key: Buffer) => {
  try {
    return walletAddressOf(new Uint8Array(key))
  } catch {
    return null
  }
}

export async function walletBalances(ctx: Ctx, wallet: string): Promise<ChainHolding[]> {
  const linked = (await linkedAccounts(ctx, wallet)).items as { chain: string; network: string; address: string }[]
  const all = adapters(ctx)
  // One address on every EVM network Klyro runs, fixed by the passkey the wallet was made with. Everyone has it from the start.
  const first = await identityOf(ctx, wallet)
  const evmAddress = linked.find((l) => l.chain === 'evm')?.address ?? (first ? evmAddressOf(first.publicKey) : null)
  // Every chain the person can have an account on, then any account on a chain not listed here.
  const chains = all.filter((a) => a.balances && a.profile.controller !== 'watch_only' && a.chain !== 'evm')
  const rows = chains.flatMap((a) => {
    const own = a.chain === 'stellar' ? [{ address: wallet }] : linked.filter((l) => l.chain === a.chain && l.network === a.network)
    return (own.length ? own : [{ address: null }]).map((o) => ({ chain: a.chain, network: a.network, name: a.profile.name, address: o.address as string | null }))
  })
  for (const n of evmNets(ctx)) rows.push({ chain: 'evm', network: n.id, name: n.name, address: evmAddress })
  const { rows: phone } = await ctx.db.query<{ btc: string | null; gno: string | null; sol: string | null }>(
    'select (select address from btc_wallets where identity_id = $1) as btc, (select address from gno_wallets where identity_id = $1) as gno, (select address from sol_wallets where identity_id = $1) as sol', [first?.id ?? null])
  rows.push({ chain: 'bitcoin', network: 'mainnet', name: 'Bitcoin', address: phone[0]?.btc ?? null }, { chain: 'gno', network: 'mainnet', name: 'Gno.land', address: phone[0]?.gno ?? null }, { chain: 'solana', network: 'mainnet', name: 'Solana', address: phone[0]?.sol ?? null })
  for (const l of linked) {
    if (l.chain === 'evm' || DIRECT.includes(l.chain) || rows.some((r) => r.chain === l.chain && r.address === l.address)) continue
    const a = all.find((x) => x.chain === l.chain && x.network === l.network)
    rows.push({ chain: l.chain, network: l.network, name: a?.profile.name ?? l.chain, address: l.address })
  }
  return Promise.all(rows.map((r) => holding(ctx, r)))
}

/** What one Stellar account holds, and nothing else: a Klyro wallet (C…) or a plain account (G…). Quick enough for a list. */
export async function stellarBalance(ctx: Ctx, address: string): Promise<ChainHolding> {
  if (!/^[CG][A-Z2-7]{55}$/.test(address)) throw bad('That is not a Stellar address.')
  const n = stellarNet(ctx)
  return n ? holding(ctx, { chain: 'stellar', network: n.name, name: 'Stellar', address }) : { chain: 'stellar', network: '', name: 'Stellar', address, assets: null, error: 'Stellar is not set up here.' }
}

/** The networks an app can be paid on, by the names the bridge gives them, where the adapters use another name. */
const ADAPTER: Record<string, string> = { btc: 'bitcoin', bsc: 'bnb', arb: 'arbitrum', pol: 'polygon', op: 'optimism', avax: 'avalanche', sol: 'solana' }

/**
 * A developer's naira customer. They pay inside the app, so Klyro keeps no balance for them. What it can show: their own Klyro
 * wallet when the same person has one, the addresses the app had their purchases sent to, and what was paid to the app instead.
 */
export async function customerBalance(ctx: Ctx, app: string, customer: string) {
  const c = (await ctx.db.query(`select d.name as app, coalesce(c.shared_ref, c.linq_ref) as ref from connect_naira_customers c join dev_apps d on d.id = c.app_id where c.app_id = $1 and c.customer_ref = $2`, [app, customer])).rows[0]
  if (!c) throw notFound('No such customer.')
  const mine = `from onramp_orders where app_id = $1 and app_customer_ref = $2 and status = 'delivered'`
  const [wallets, toApp, sent] = await Promise.all([
    ctx.db.query<{ address: string }>('select address from linq_customers where customer_ref = $1 and verified_at is not null', [c.ref]),
    // An order that came back from the bridge was paid to the app less the bridge's costs.
    ctx.db.query(`select count(*)::int as orders, trim_scale(coalesce(sum(coalesce((select b.refund_amount::numeric / 10000000 from bridge_orders b where b.id = onramp_orders.bridge_id), deliver_usdc::numeric)), 0))::text as usdc ${mine} and ${PAID_TO_APP}`, [app, customer]),
    ctx.db.query<{ chain: string; address: string; orders: number }>(`select dest_chain as chain, dest_recipient as address, count(*)::int as orders ${mine} and not (${PAID_TO_APP}) group by 1, 2 order by max(created_at) desc limit 5`, [app, customer]),
  ])
  const all = adapters(ctx)
  return {
    app: c.app as string,
    wallets: await Promise.all(wallets.rows.map(async (w) => ({ address: w.address, holdings: await walletBalances(ctx, w.address) }))),
    paidToApp: toApp.rows[0] as { orders: number; usdc: string },
    sentTo: await Promise.all(
      sent.rows.map(async (s) => {
        const name = ADAPTER[s.chain] ?? s.chain
        const a = all.find((x) => x.balances && (name === 'base' ? x.network === 'base' : x.chain === name))
        return { orders: s.orders, ...(await holding(ctx, { chain: a?.chain ?? name, network: a?.network ?? '', name: CHAINS[s.chain]?.name ?? a?.profile.name ?? s.chain, address: s.address })) }
      }),
    ),
  }
}

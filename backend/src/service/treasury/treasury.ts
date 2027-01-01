/**
 * The gas treasury's worker: once an hour it follows moves still on their way, reads every gas
 * wallet, plans (plan.ts) and makes the moves through 1Click, then tops up EVM paymaster deposits from
 * their relayers. A relayer running low is filled before anything else. A chain that can't pay for TREASURY_LOW_USERS new users is filled first, from fees.
 * Off unless TREASURY_ENABLED. One worker at a time (a Redis lock); every move is a
 * row in treasury_moves before any money leaves, so a crash never sends twice.
 */
import { createWalletClient, http, type Address } from 'viem'
import type { Ctx } from '../../configuration/context'
import { evmNets, relayer, sendFees, sponsor } from '../../gateway/evm-wallet'
import { usdPrice } from '../../gateway/market'
import { randomToken } from '../../utils/encoding'
import { oc } from '../stellar/bridge'
import { depositGap, plan, type ChainState, bridgeMinimums } from './plan'
import { opsOver } from './volume'
import { gasWallets, type GasWallet, type Holdings } from './wallets'

const LOCK = 'treasury:lock'
const units = (x: bigint, d: number) => Number(x) / 10 ** d
const toUnits = (x: number, d: number) => BigInt(Math.floor(x * 10 ** Math.min(d, 12))) * 10n ** BigInt(Math.max(0, d - 12))

export async function treasuryTick(ctx: Ctx) {
  if (!ctx.cfg.TREASURY_ENABLED) return { skipped: 'off' }
  if ((await ctx.redis.set(LOCK, '1', 'EX', 1800, 'NX')) !== 'OK') return { skipped: 'busy' }
  try {
    await follow(ctx)
    return await round(ctx)
  } finally {
    await ctx.redis.del(LOCK)
  }
}

/** Moves on their way: asks 1Click where each is. */
async function follow(ctx: Ctx) {
  const { rows } = await ctx.db.query<{ id: string; deposit_address: string; deposit_memo: string | null; created_at: Date }>(`select id, deposit_address, deposit_memo, created_at from treasury_moves where status = 'sent'`)
  for (const m of rows) {
    try {
      const s = await oc<{ status: string }>(ctx, `/v0/status?depositAddress=${encodeURIComponent(m.deposit_address)}${m.deposit_memo ? `&depositMemo=${encodeURIComponent(m.deposit_memo)}` : ''}`)
      const status = s.status === 'SUCCESS' ? 'done' : s.status === 'REFUNDED' ? 'refunded' : s.status === 'FAILED' ? 'failed' : Date.now() - m.created_at.getTime() > 6 * 3600_000 ? 'stuck' : null
      if (status) await ctx.db.query(`update treasury_moves set status = $2, updated_at = now() where id = $1`, [m.id, status])
      if (status === 'stuck') ctx.log.error({ move: m.id }, 'treasury move stuck for 6 hours: check it by hand')
    } catch (e) {
      ctx.log.warn({ move: m.id, err: (e as Error).message }, 'treasury move status unavailable')
    }
  }
}

const minimums = bridgeMinimums()

async function round(ctx: Ctx) {
  const wallets = gasWallets(ctx)
  if (wallets.length < 1) return { skipped: 'no wallets' }
  const read = await Promise.all(
    wallets.map(async (w) => {
      try {
        const [h, price] = await Promise.all([w.read(), usdPrice(ctx, w.gas.gecko)])
        return price ? { w, h, price } : null
      } catch (e) {
        ctx.log.warn({ chain: w.chain, err: (e as Error).message }, 'treasury: wallet unreadable, left out')
        return null
      }
    }),
  )
  const ok = read.filter((x): x is { w: GasWallet; h: Holdings; price: number } => !!x)
  const first = Object.fromEntries(await Promise.all(ok.map(async ({ w }) => [w.chain, await w.firstSend().catch(() => 0n)] as const)))
  // A move left 'sending' by a crash would block its route for ever. Balances are read afresh, so dropping it is safe.
  await ctx.db.query(`update treasury_moves set status = 'stuck', error = coalesce(error, 'no result after a day'), updated_at = now() where status = 'sending' and updated_at < now() - interval '1 day'`)
  const { rows: open } = await ctx.db.query<{ from_chain: string; to_chain: string }>(`select from_chain, to_chain from treasury_moves where status in ('quoted', 'sending', 'sent')`)
  const busy = new Set(open.flatMap((m) => [m.from_chain, m.to_chain]))
  const ops = await opsOver(ctx, ok.map((x) => x.w.chain), ctx.cfg.TREASURY_WINDOW_DAYS)
  const states: ChainState[] = ok.map(({ w, h, price }) => ({
    chain: w.chain,
    gasUsd: units(h.gas, w.gas.decimals) * price,
    movableGasUsd: units(h.movableGas, w.gas.decimals) * price,
    feesUsd: units(h.usdc, w.usdc.decimals),
    firstSendUsd: units(first[w.chain] ?? 0n, w.gas.decimals) * price,
    ops: ops[w.chain] ?? 0,
    idle: !busy.has(w.chain),
    ...(h.relayer ? { relayer: { usd: units(h.relayer.gas, w.gas.decimals) * price, lowUsd: units(h.relayer.low, w.gas.decimals) * price, fullUsd: units(h.relayer.full, w.gas.decimals) * price } } : {}),
  }))
  const { rows: spent } = await ctx.db.query<{ usd: string | null }>(`select sum(usd) as usd from treasury_moves where kind <> 'deposit' and created_at > now() - interval '1 day' and status not in ('failed')`)
  const budgetUsd = Math.max(0, ctx.cfg.TREASURY_DAILY_MAX_USD - Number(spent[0]?.usd ?? 0))
  const p = plan(states, { minUsd: ctx.cfg.TREASURY_MIN_CHAIN_USD, lowUsers: ctx.cfg.TREASURY_LOW_USERS, minMoveUsd: ctx.cfg.TREASURY_MIN_MOVE_USD, maxMoveUsd: ctx.cfg.TREASURY_MAX_MOVE_USD, budgetUsd })
  ctx.log.info({ states, targets: p.targets, moves: p.moves }, 'treasury round')

  const by = new Map(ok.map((x) => [x.w.chain, x]))
  const done: string[] = []
  for (const m of p.moves) {
    const from = by.get(m.from)!
    const to = by.get(m.to)!
    const asset = m.asset === 'fees' ? 'usdc' : 'gas'
    const amount = asset === 'usdc' ? toUnits(m.usd, from.w.usdc.decimals) : toUnits(m.usd / from.price, from.w.gas.decimals)
    const route = `${m.from}>${m.to}:${asset}`
    if (minimums.tooSmall(route, amount)) continue
    const id = `trs_${randomToken(8)}`
    try {
      const q = await oc<{ quote: { amountOut: string; depositAddress?: string; depositMemo?: string } }>(ctx, '/v0/quote', {
        method: 'POST',
        body: {
          dry: false,
          depositMode: from.w.depositMode,
          swapType: 'EXACT_INPUT',
          slippageTolerance: 100,
          originAsset: asset === 'usdc' ? from.w.usdc.oc : from.w.gas.oc,
          depositType: 'ORIGIN_CHAIN',
          destinationAsset: to.w.gas.oc,
          amount: amount.toString(),
          refundTo: from.w.address,
          refundType: 'ORIGIN_CHAIN',
          recipient: to.w.address,
          recipientType: 'DESTINATION_CHAIN',
          deadline: new Date(Date.now() + 3600_000).toISOString(),
          referral: 'klyro',
        },
      })
      const { depositAddress, depositMemo } = q.quote
      if (!depositAddress || (from.w.depositMode === 'MEMO' && !depositMemo)) throw new Error('1Click gave no deposit address')
      // Recorded before any money leaves: a crash after this never pays twice (the row stays 'sending' for a person).
      await ctx.db.query(
        `insert into treasury_moves (id, kind, from_chain, to_chain, asset, usd, amount_in, origin_asset, dest_asset, deposit_address, deposit_memo, expected_out, status)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'sending')`,
        [id, m.from === m.to ? 'swap' : 'bridge', m.from, m.to, asset, m.usd, amount.toString(), asset === 'usdc' ? from.w.usdc.oc : from.w.gas.oc, to.w.gas.oc, depositAddress, depositMemo ?? null, q.quote.amountOut],
      )
      const tx = await from.w.pay(asset, depositAddress, amount, depositMemo)
      await ctx.db.query(`update treasury_moves set status = 'sent', deposit_tx = $2, updated_at = now() where id = $1`, [id, tx])
      await oc(ctx, '/v0/deposit/submit', { method: 'POST', body: { txHash: tx, depositAddress, ...(depositMemo ? { memo: depositMemo } : {}) } }).catch(() => {})
      done.push(`${m.from}→${m.to} $${m.usd}`)
    } catch (e) {
      const msg = (e as Error).message.slice(0, 300)
      // A quote refused (too small, no route) moves nothing; a failed payment after 'sending' is left for a person.
      await ctx.db.query(`update treasury_moves set status = 'failed', error = $2, updated_at = now() where id = $1 and status = 'sending' and deposit_tx is null`, [id, msg]).catch(() => {})
      minimums.learn(route, msg)
      ctx.log.warn({ move: m, err: msg }, 'treasury move not made')
    }
  }
  await topUpDeposits(ctx, p.targets)
  return { targets: p.targets, moves: done }
}

/**
 * EVM chains: what pays users' gas is the paymaster's deposit, not the relayer. Keeps the deposit at
 * 80% of the chain's target, from what the relayer holds above full (a plain deposit() call, no bridge).
 */
async function topUpDeposits(ctx: Ctx, targets: Record<string, number>) {
  const from = relayer(ctx)
  const sp = sponsor(ctx)
  if (!from || !sp) return
  for (const w of gasWallets(ctx).filter((x) => evmNets(ctx).some((n) => n.id === x.chain))) {
    const n = evmNets(ctx).find((x) => x.id === w.chain)!
    if (n.noPaymaster) continue // no paymaster there: the relayer's own balance is what pays
    try {
      const [h, price] = await Promise.all([w.read(), usdPrice(ctx, w.gas.gecko)])
      if (!price || targets[w.chain] === undefined) continue
      const add = toUnits(depositGap(targets[w.chain], units(h.relayer?.full ?? 0n, 18) * price, units(h.locked, 18) * price) / price, 18)
      if (add <= 0n || add > h.movableGas) continue
      const c = createWalletClient({ account: from, chain: n.chain, transport: http(n.rpc) })
      const hash = await c.sendTransaction({ to: sp.paymaster as Address, value: add, data: '0xd0e30db0', ...(await sendFees(n)) }) // deposit()
      await ctx.db.query(`insert into treasury_moves (id, kind, from_chain, to_chain, asset, usd, amount_in, deposit_tx, status) values ($1, 'deposit', $2, $2, 'gas', $3, $4, $5, 'done')`, [`trs_${randomToken(8)}`, w.chain, Math.round(units(add, 18) * price * 100) / 100, add.toString(), hash])
    } catch (e) {
      ctx.log.warn({ chain: w.chain, err: (e as Error).message }, 'paymaster top-up failed')
    }
  }
}

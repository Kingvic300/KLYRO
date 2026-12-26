/**
 * Deposits from anywhere that can only pay a G address (exchanges, most wallets): one shared deposit
 * account (STELLAR_DEPOSIT_SECRET) and a numeric memo per Klyro wallet, or the same thing as one M
 * address. The worker reads the account's incoming payments from Horizon in order and forwards each
 * one, by its memo, to the wallet. Each operation is handled once (its ID is the primary key) and
 * claimed before it is forwarded, so nothing is paid twice.
 *
 * A separate account, never the paymaster: the paymaster also receives Linq refunds and deliveries,
 * which must never be mistaken for a user's deposit. Unknown memos and unsupported assets are kept
 * as 'unmatched' for a person to resolve. A failed forward is never retried by itself.
 */
import { track } from './payouts'
import { Keypair } from '@stellar/stellar-sdk'
import type { Ctx } from '../../configuration/context'
import { paymasterTransfer } from './core'
import { fromUnits, muxed, toUnits } from './actions'
import { stellarNet, tokens, type StellarDeployment } from './net'

const HORIZON = { mainnet: 'https://horizon.stellar.org', testnet: 'https://horizon-testnet.stellar.org' } as const
const CURSOR = 'st:dep:cursor'
/** Memos from here up belong to app payouts and developer top-ups, not wallets. */
const ORDER_MEMOS = 1_000_000_000_000_000n

export function depositAccount(ctx: Ctx): Keypair | null {
  return ctx.cfg.STELLAR_DEPOSIT_SECRET ? Keypair.fromSecret(ctx.cfg.STELLAR_DEPOSIT_SECRET) : null
}

/** The wallet's deposit details, assigning its memo on first use. */
export async function depositFor(ctx: Ctx, address: string) {
  const kp = depositAccount(ctx)
  if (!kp) return null
  const { rows } = await ctx.db.query(
    `insert into stellar_deposit_memos (address) values ($1) on conflict (address) do update set address = excluded.address returning memo::text`,
    [address],
  )
  const memo = rows[0].memo as string
  return { address: kp.publicKey(), memo, muxed: muxed(kp.publicKey(), memo) }
}

type Rec = Record<string, any>
/** The incoming transfers to `to` in one Horizon payment record, with the memo that routes each. */
function incoming(r: Rec, to: string, n: StellarDeployment): { asset: 'XLM' | 'USDC' | null; amount: string; memo: string | null; from: string | null }[] {
  const assetOf = (type: string, code?: string, issuer?: string) => (type === 'native' ? 'XLM' : code === 'USDC' && issuer === n.usdcIssuer ? 'USDC' : null)
  const txMemo = r.transaction && (r.transaction.memo_type === 'id' || (r.transaction.memo_type === 'text' && /^\d{1,19}$/.test(r.transaction.memo ?? ''))) ? String(r.transaction.memo) : null
  if (['payment', 'path_payment_strict_send', 'path_payment_strict_receive'].includes(r.type) && r.to === to)
    return [{ asset: assetOf(r.asset_type, r.asset_code, r.asset_issuer), amount: r.amount, memo: r.to_muxed_id ? String(r.to_muxed_id) : txMemo, from: r.from ?? null }]
  // A transfer made by a contract (a Soroban wallet paying the M address) shows up as balance changes.
  if (r.type === 'invoke_host_function')
    return ((r.asset_balance_changes ?? []) as Rec[])
      .filter((b) => b.type === 'transfer' && b.to === to)
      .map((b) => ({ asset: assetOf(b.asset_type, b.asset_code, b.asset_issuer), amount: b.amount, memo: b.destination_muxed_id ? String(b.destination_muxed_id) : txMemo, from: b.from ?? null }))
  return []
}

/**
 * Money in for the monthly summary, recorded as the forward lands. Same key as the transfer-event
 * scan (forward tx, from the deposit account), so the two never count a deposit twice.
 */
export async function recordIncoming(ctx: Ctx, address: string, tx: string, asset: string, from: string, amount: string) {
  await ctx.db
    .query(`insert into stellar_incoming (address, tx, asset, from_address, amount, at) values ($1,$2,$3,$4,$5, now()) on conflict do nothing`, [address, tx, asset, from, amount.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')])
    .catch((e: Error) => ctx.log.warn({ err: e.message }, 'incoming save failed'))
}

/**
 * Pays money back to a wallet (a refund, a returned difference) and counts it as money in for the
 * monthly summary at once, rather than waiting for the transfer-event scan to notice it. Same key
 * as that scan (tx, asset, the paying account), so it is never counted twice.
 */
export async function refundToWallet(ctx: Ctx, n: Parameters<typeof paymasterTransfer>[0], sac: string, to: string, amount: bigint, onSigned?: Parameters<typeof paymasterTransfer>[4]) {
  const sent = await paymasterTransfer(n, sac, to, amount, onSigned)
  const d = n as Partial<StellarDeployment>
  const asset = sac === d.usdcSac ? 'USDC' : sac === d.xlmSac ? 'XLM' : null
  if (asset) await recordIncoming(ctx, to, sent.hash, asset, n.paymaster.publicKey(), fromUnits(amount))
  return sent
}

/**
 * Sends an unmatched deposit back where it came from, when that is safe to do without a person: the
 * sender is a contract (a Klyro wallet, or another smart wallet), which needs no memo to be credited.
 * A G sender is often an exchange, where a payment without its memo is lost again, so those wait for
 * a person. Claimed like a forward, so it is sent once; a failure is left for a person, never retried.
 */
export async function sendBack(ctx: Ctx, n: StellarDeployment, kp: Keypair, opId: string) {
  const { rows } = await ctx.db.query(
    `update stellar_deposits set status = 'forwarding', address = from_address, updated_at = now()
      where op_id = $1 and status = 'unmatched' and forward_tx is null and asset in ('XLM', 'USDC') and from_address like 'C%' returning *`,
    [opId],
  )
  const d = rows[0]
  if (!d || toUnits(String(d.amount)) <= 0n) {
    if (d) await ctx.db.query(`update stellar_deposits set status = 'unmatched', address = null where op_id = $1`, [opId])
    return
  }
  const why = d.error === 'no memo' ? 'it had no memo' : 'its memo matched no wallet'
  try {
    const sent = await paymasterTransfer({ ...n, paymaster: kp }, tokens(n)[d.asset as 'XLM' | 'USDC'].contract, d.from_address, toUnits(String(d.amount)), await track(ctx, `deposit:${opId}`))
    await ctx.db.query(`update stellar_deposits set status = 'forwarded', forward_tx = $2, staff_note = $3, updated_at = now() where op_id = $1`, [opId, sent.hash, `Sent back to the sender automatically: ${why}.`])
    await ctx.db.query(`insert into stellar_events (address, kind, title, detail, tx_hash, status) values ($1, 'deposit', $2, $3, $4, 'confirmed')`, [
      d.from_address,
      `Returned ${String(d.amount).replace(/\.?0+$/, '')} ${d.asset}`,
      JSON.stringify({ reason: `Your payment to Klyro's deposit address was sent back because ${why}.`, depositTx: d.tx_hash, feeMode: 'deposit' }),
      sent.hash,
    ])
    await recordIncoming(ctx, d.from_address, sent.hash, d.asset, kp.publicKey(), String(d.amount))
  } catch (e) {
    await ctx.db.query(`update stellar_deposits set status = 'failed', error = $2, updated_at = now() where op_id = $1`, [opId, `sending back: ${(e as Error).message.slice(0, 280)}`])
    ctx.log.error({ opId, err: (e as Error).message }, 'deposit send-back failed')
  }
}

/** Reads new payments to the deposit account and forwards them (worker). */
export async function depositTick(ctx: Ctx) {
  const n = stellarNet(ctx)
  const kp = depositAccount(ctx)
  if (!n || !kp) return
  const to = kp.publicKey()
  // Unmatched deposits from before sending back was automatic.
  const { rows: waiting } = await ctx.db.query(`select op_id from stellar_deposits where status = 'unmatched' and forward_tx is null and asset in ('XLM', 'USDC') and from_address like 'C%' limit 20`)
  for (const w of waiting) await sendBack(ctx, n, kp, w.op_id)
  await import('./klyro-payouts').then((m) => m.expireKlyroPayouts(ctx)).catch((e: Error) => ctx.log.warn({ err: e.message }, 'expiring klyro payouts failed'))
  for (let page = 0; page < 5; page++) {
    const cursor = (await ctx.redis.get(CURSOR)) ?? '0'
    const r = await ctx.fetch(`${HORIZON[n.name]}/accounts/${to}/payments?order=asc&limit=50&cursor=${encodeURIComponent(cursor)}&join=transactions`, { signal: AbortSignal.timeout(20_000) }).catch(() => null)
    if (!r?.ok) return
    const recs = (((await r.json().catch(() => null)) as { _embedded?: { records?: Rec[] } } | null)?._embedded?.records ?? []) as Rec[]
    for (const rec of recs) {
      if (rec.transaction_successful === false) continue
      for (const [i, d] of incoming(rec, to, n).entries()) await handle(ctx, n, kp, `${rec.id}:${i}`, rec.transaction_hash, d)
      await ctx.redis.set(CURSOR, rec.paging_token)
    }
    if (recs.length < 50) return
  }
}

async function handle(ctx: Ctx, n: StellarDeployment, kp: Keypair, opId: string, txHash: string, d: { asset: 'XLM' | 'USDC' | null; amount: string; memo: string | null; from: string | null }) {
  if (d.memo && /^\d+$/.test(d.memo) && BigInt(d.memo) >= ORDER_MEMOS) return handleOrder(ctx, kp, opId, txHash, d)
  const address = d.memo ? ((await ctx.db.query('select address from stellar_deposit_memos where memo = $1', [d.memo])).rows[0]?.address ?? null) : null
  const ok = !!address && !!d.asset && toUnits(d.amount) > 0n
  // Claim it first: a second worker (or a re-read page) finds the row and does nothing.
  const claim = await ctx.db.query(
    `insert into stellar_deposits (op_id, tx_hash, from_address, asset, amount, memo, address, status, error) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (op_id) do nothing returning op_id`,
    [opId, txHash, d.from, d.asset ?? 'other', d.amount, d.memo, address, ok ? 'forwarding' : 'unmatched', ok ? null : !d.asset ? 'unsupported asset' : !d.memo ? 'no memo' : 'unknown memo'],
  )
  if (!claim.rowCount || !ok) {
    if (claim.rowCount) {
      ctx.log.warn({ opId, memo: d.memo, asset: d.asset, amount: d.amount }, 'deposit could not be matched to a wallet')
      await sendBack(ctx, n, kp, opId)
    }
    return
  }
  try {
    const sent = await paymasterTransfer({ ...n, paymaster: kp }, tokens(n)[d.asset!].contract, address!, toUnits(d.amount), await track(ctx, `deposit:${opId}`))
    await ctx.db.query(`update stellar_deposits set status = 'forwarded', forward_tx = $2, updated_at = now() where op_id = $1`, [opId, sent.hash])
    await ctx.db.query(
      `insert into stellar_events (address, kind, title, detail, tx_hash, status) values ($1, 'deposit', $2, $3, $4, 'confirmed')`,
      [address, `Received ${d.amount.replace(/\.?0+$/, '')} ${d.asset}`, JSON.stringify({ from: d.from, depositTx: txHash, memo: d.memo, feeMode: 'deposit' }) /* not one of the account's free transactions */, sent.hash],
    )
    await recordIncoming(ctx, address!, sent.hash, d.asset!, kp.publicKey(), d.amount)
  } catch (e) {
    // A forward that may have gone through must be checked by a person, not retried.
    await ctx.db.query(`update stellar_deposits set status = 'failed', error = $2, updated_at = now() where op_id = $1`, [opId, (e as Error).message.slice(0, 300)])
    ctx.log.error({ opId, err: (e as Error).message }, 'deposit forward failed')
  }
}

/** A payment for an app payout or a developer top-up (memos from ORDER_MEMOS up). USDC only, except payouts to Klyro users. */
async function handleOrder(ctx: Ctx, kp: Keypair, opId: string, txHash: string, d: { asset: 'XLM' | 'USDC' | null; amount: string; memo: string | null; from: string | null }) {
  const kpo = (await ctx.db.query('select * from klyro_payouts where deposit_memo = $1', [d.memo])).rows[0]
  if (kpo) {
    const claim = await ctx.db.query(
      `insert into stellar_deposits (op_id, tx_hash, from_address, asset, amount, memo, address, status, error) values ($1,$2,$3,$4,$5,$6,$7,'forwarding',null) on conflict (op_id) do nothing returning op_id`,
      [opId, txHash, d.from, d.asset ?? 'other', d.amount, d.memo, kpo.to_address],
    )
    if (!claim.rowCount) return
    try {
      const { fundKlyroPayout } = await import('./klyro-payouts')
      const r = await fundKlyroPayout(ctx, kp, kpo, d, txHash)
      await ctx.db.query(`update stellar_deposits set status = $2, forward_tx = $3, staff_note = $4, updated_at = now() where op_id = $1`, [opId, r.forwarded ? 'forwarded' : 'resolved', r.tx, `klyro payout ${kpo.id}${r.note ? `: ${r.note}` : ''}`])
    } catch (e) {
      await ctx.db.query(`update stellar_deposits set status = 'failed', error = $2, updated_at = now() where op_id = $1`, [opId, `klyro payout ${kpo.id}: ${(e as Error).message.slice(0, 250)}`])
      ctx.log.error({ opId, payout: kpo.id, err: (e as Error).message }, 'klyro payout delivery failed')
    }
    return
  }
  const bill = (await ctx.db.query('select * from bill_orders where deposit_memo = $1', [d.memo])).rows[0]
  if (bill) {
    const claim = await ctx.db.query(
      `insert into stellar_deposits (op_id, tx_hash, from_address, asset, amount, memo, address, status, error) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (op_id) do nothing returning op_id`,
      [opId, txHash, d.from, d.asset ?? 'other', d.amount, d.memo, bill.address, d.asset ? 'forwarding' : 'unmatched', d.asset ? null : 'unsupported asset'],
    )
    if (!claim.rowCount || !d.asset) return
    try {
      const { fundAppBill } = await import('../connect/bills')
      const r = await fundAppBill(ctx, kp, bill, d, txHash)
      await ctx.db.query(`update stellar_deposits set status = $2, forward_tx = $3, staff_note = $4, updated_at = now() where op_id = $1`, [opId, r.forwarded ? 'forwarded' : 'resolved', r.tx, `app bill ${bill.id}${r.note ? `: ${r.note}` : ''}`])
    } catch (e) {
      await ctx.db.query(`update stellar_deposits set status = 'failed', error = $2, updated_at = now() where op_id = $1`, [opId, `app bill ${bill.id}: ${(e as Error).message.slice(0, 250)}`])
      ctx.log.error({ opId, bill: bill.id, err: (e as Error).message }, 'app bill funding failed')
    }
    return
  }
  const [payout, topup] = await Promise.all([
    ctx.db.query('select * from cashout_orders where deposit_memo = $1', [d.memo]),
    ctx.db.query('select owner from dev_balances where topup_memo = $1', [d.memo]),
  ])
  const o = payout.rows[0]
  const owner = topup.rows[0]?.owner as string | undefined
  const ok = (!!o || !!owner) && d.asset === 'USDC' && toUnits(d.amount) > 0n
  const claim = await ctx.db.query(
    `insert into stellar_deposits (op_id, tx_hash, from_address, asset, amount, memo, address, status, error) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (op_id) do nothing returning op_id`,
    [opId, txHash, d.from, d.asset ?? 'other', d.amount, d.memo, o?.address ?? owner ?? null, ok ? 'forwarding' : 'unmatched', ok ? null : !o && !owner ? 'unknown memo' : 'only USDC is accepted here'],
  )
  if (!claim.rowCount || !ok) return
  if (owner) {
    await ctx.db.query('insert into dev_topups (op_id, owner, usd, tx_hash) values ($1,$2,$3,$4)', [opId, owner, d.amount, txHash])
    await ctx.db.query('update dev_balances set usd = usd + $2, updated_at = now() where owner = $1', [owner, d.amount])
    await ctx.db.query(`update stellar_deposits set status = 'resolved', staff_note = 'developer top-up', updated_at = now() where op_id = $1`, [opId])
    return
  }
  try {
    const { fundAppPayout } = await import('./cashout')
    const r = await fundAppPayout(ctx, kp, o, d.amount, txHash)
    await ctx.db.query(`update stellar_deposits set status = $2, forward_tx = $3, staff_note = $4, updated_at = now() where op_id = $1`, [opId, r.forwarded ? 'forwarded' : 'resolved', r.tx, `app payout ${o.id}${r.note ? `: ${r.note}` : ''}`])
  } catch (e) {
    await ctx.db.query(`update stellar_deposits set status = 'failed', error = $2, updated_at = now() where op_id = $1`, [opId, `app payout ${o.id}: ${(e as Error).message.slice(0, 250)}`])
    ctx.log.error({ opId, order: o.id, err: (e as Error).message }, 'app payout funding failed')
  }
}


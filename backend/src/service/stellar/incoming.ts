/**
 * Payments received by a wallet, saved to stellar_incoming from token transfer events. Public RPCs
 * refuse an event query over more than a few thousand ledgers ("exceeded processing limit"), so it
 * scans in slices of SLICE ledgers, carrying on from where the last scan for this wallet stopped
 * (Redis cursor). Used by the incoming-payments route and by automation rules that react to money in.
 */
import { Address, scValToNative, xdr } from '@stellar/stellar-sdk'
import type { Ctx } from '../../configuration/context'
import { server } from './core'
import { fromUnits, tokenOf } from './actions'
import { depositAccount } from './deposits'
import type { StellarDeployment } from './net'

/** Klyro's own paying accounts. Money from them is income only when Klyro was passing on someone else's payment. */
export const klyroPayers = (ctx: Ctx, n: StellarDeployment) => [n.paymaster.publicKey(), depositAccount(ctx)?.publicKey()].filter((x): x is string => !!x)

/**
 * SQL that keeps only money somebody paid this wallet, for `stellar_incoming i`; `payers` is the parameter holding
 * klyroPayers. A swap's result, a refund and dollars bought with naira all arrive like payments and are not. Money from
 * Klyro's accounts counts only once an order names its transaction, so an arrival not yet explained waits. The pause
 * gives a swap time to be recorded as one.
 */
export const incomeOnly = (payers: string) => `
  i.at <= now() - interval '30 seconds'
  and not exists (select 1 from stellar_events s where s.address = i.address and s.kind = 'swap' and s.tx_hash = i.tx)
  and (
    not (i.from_address = any(${payers}::text[]))
    or exists (select 1 from bridge_in_orders b where b.address = i.address and b.credit_tx = i.tx and (b.pay_to is null or b.paid_back))
    or exists (select 1 from bridge_in_orders b where b.pay_to = i.address and b.credit_tx = i.tx and not b.paid_back)
    or exists (select 1 from stellar_deposits d where d.address = i.address and d.forward_tx = i.tx)
    or exists (select 1 from klyro_payouts k where k.to_address = i.address and k.delivered_tx = i.tx)
  )`

export async function scanIncoming(ctx: Ctx, n: StellarDeployment, address: string) {
  const SLICE = 1_000 // larger slices start failing under load on public RPCs
  const MAX_SLICES = 24 // first scan for a wallet: about 33 hours
  const PARALLEL = 4
  const CURSOR = `st:in:${address}`
  // Several screens ask at once: only one of them scans, the rest read what is saved.
  const scanning = await ctx.redis.set(`${CURSOR}:lock`, '1', 'EX', 60, 'NX').catch(() => null)
  if (scanning) {
    try {
      const s = server(n)
      const latest = (await s.getLatestLedger()).sequence
      const last = Number(await ctx.redis.get(CURSOR).catch(() => null)) || 0
      // A new wallet, or one not checked for a long time, starts from the most recent slices.
      const first = Math.max(last + 1, latest - SLICE * MAX_SLICES + 1)
      const to = new Address(address).toScVal().toXDR('base64')
      const transfer = xdr.ScVal.scvSymbol('transfer').toXDR('base64')
      const filters = [
        {
          type: 'contract' as const,
          contractIds: [n.xlmSac, n.usdcSac],
          topics: [[transfer, '*', to, '*']],
        },
      ]
      type In = {
        asset: string
        from: string
        amount: string
        at: string
        tx: string
      }
      const slice = async (start: number, end: number) => {
        const items: In[] = []
        let page = await s.getEvents({
          startLedger: start,
          endLedger: end,
          filters,
          limit: 100,
        }) // endLedger is exclusive
        for (;;) {
          for (const e of page.events) {
            const v = scValToNative(e.value) as bigint | { amount: bigint }
            items.push({
              asset: tokenOf(n, e.contractId?.toString() ?? '').symbol,
              from: scValToNative(e.topic[1]) as string,
              amount: fromUnits(typeof v === 'bigint' ? v : v.amount),
              at: e.ledgerClosedAt,
              tx: e.txHash,
            })
          }
          if (page.events.length < 100) return items
          page = await s.getEvents({
            cursor: page.cursor,
            filters,
            limit: 100,
          })
        }
      }
      const ranges: [number, number][] = []
      for (let f = first; f <= latest; f += SLICE) ranges.push([f, Math.min(f + SLICE, latest + 1)])
      for (let i = 0; i < ranges.length; i += PARALLEL) {
        const batch = ranges.slice(i, i + PARALLEL)
        const items = (await Promise.all(batch.map(([a, b]) => slice(a, b)))).flat()
        if (items.length)
          await ctx.db.query(
            `insert into stellar_incoming (address, tx, asset, from_address, amount, at) select $1, * from unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::timestamptz[]) on conflict do nothing`,
            [address, items.map((x) => x.tx), items.map((x) => x.asset), items.map((x) => x.from), items.map((x) => x.amount), items.map((x) => x.at)],
          )
        // Only past a batch once it is saved, so a failure retries it next time.
        await ctx.redis.set(CURSOR, String(batch[batch.length - 1][1] - 1), 'EX', 30 * 86_400)
      }
    } catch (e) {
      ctx.log.warn({ err: (e as Error).message }, 'incoming events failed')
    } finally {
      await ctx.redis.del(`${CURSOR}:lock`).catch(() => {})
    }
  }
}

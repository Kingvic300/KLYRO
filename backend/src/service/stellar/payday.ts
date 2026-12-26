/**
 * Payday: one payment in, shared out the way its owner set. Shares for other people are split_incoming rules, each on
 * its own capped session key (automations.ts). The bank share stays in the account, counted as ready to cash out until
 * the owner approves a cash-out: nothing here can move money.
 */
import { z } from 'zod'
import type { Ctx } from '../../configuration/context'
import { bad } from '../../exception/errors'
import { fromUnits, toUnits } from './actions'
import { publicRule, splitPercent, stopRule } from './automations'
import { CHAINS } from './bridge'
import { incomeOnly, klyroPayers, scanIncoming } from './incoming'
import type { StellarDeployment } from './net'
import { balancesOf } from './state'
import { event } from './wallet'

export const paydayInput = z.object({ bankPercent: z.number().int().min(0).max(100) })

const share = (amount: string, percent: number) => (toUnits(amount) * BigInt(Math.round(percent * 100))) / 10_000n
/** Database amounts can carry more zeros than an amount field takes. */
const clean = (v: unknown) => fromUnits(toUnits(String(v).replace(/(\.\d{7})\d+$/, '$1')))

export async function payday(ctx: Ctx, n: StellarDeployment, address: string) {
  await scanIncoming(ctx, n, address)
  const payers = klyroPayers(ctx, n)
  const [plan, rules, ins, arriving, since, out, balances] = await Promise.all([
    ctx.db.query<{ bank_percent: number; since: Date }>('select bank_percent, since from payday_plans where address = $1', [address]),
    ctx.db.query(`select * from automation_rules where address = $1 and kind = 'split_incoming' and asset = 'USDC' and active order by created_at`, [address]),
    ctx.db.query<{ tx: string; amount: string; at: Date; sender: string; name: string | null; symbol: string | null; chain: string | null }>(
      `select i.tx, i.amount, i.at, coalesce(d.from_address, i.from_address) as sender, u.name, b.origin_symbol as symbol, b.origin_chain as chain
         from stellar_incoming i
         left join lateral (select from_address from stellar_deposits where forward_tx = i.tx and address = i.address limit 1) d on true
         left join lateral (select origin_symbol, origin_chain from bridge_in_orders where credit_tx = i.tx and address = i.address limit 1) b on true
         left join stellar_usernames u on u.address = coalesce(d.from_address, i.from_address)
        where i.address = $1 and i.asset = 'USDC' and i.at > now() - interval '90 days' and ${incomeOnly('$2')}
        order by i.at desc limit 12`,
      [address, payers],
    ),
    ctx.db.query(`select id, origin_symbol, origin_chain, amount_out, status, created_at from bridge_in_orders where address = $1 and status in ('deposited', 'processing', 'received') and (pay_to is null or paid_back) order by created_at desc limit 5`, [address]),
    ctx.db.query<{ amount: string }>(
      `select i.amount from stellar_incoming i join payday_plans p on p.address = i.address where i.address = $1 and i.asset = 'USDC' and i.at >= p.since and ${incomeOnly('$2')}`,
      [address, payers],
    ),
    // Paid for and not given back.
    ctx.db.query<{ usdc: string; fee: string | null }>(
      `select c.amount_usdc as usdc, c.fee_usdc as fee from cashout_orders c join payday_plans p on p.address = c.address
        where c.address = $1 and c.created_at >= p.since and c.deposit_tx is not null and c.status in ('deposited', 'processing', 'success')`,
      [address],
    ),
    balancesOf(n, address),
  ])
  const bank = plan.rows[0]?.bank_percent ?? 0
  const { rows: runs } = await ctx.db.query(
    `select x.trigger_ref, x.amount, x.status, x.tx_hash, x.error, r.id, r.label, r.to_address, r.percent
       from automation_runs x join automation_rules r on r.id = x.rule_id
      where r.address = $1 and r.kind = 'split_incoming' and x.trigger_ref = any($2::text[]) order by r.created_at`,
    [address, ins.rows.map((i) => i.tx)],
  )
  const earned = since.rows.reduce((t, i) => t + share(i.amount, bank), 0n)
  const cashed = out.rows.reduce((t, o) => t + toUnits(clean(o.usdc)) + toUnits(clean(o.fee ?? '0')), 0n)
  const held = BigInt(balances.USDC ?? '0')
  const ready = earned > cashed ? earned - cashed : 0n
  return {
    bank: plan.rows[0] ? { percent: bank, since: new Date(plan.rows[0].since).toISOString() } : null,
    people: rules.rows.map(publicRule),
    /** USDC set aside for the bank and not cashed out yet, never more than the account holds. */
    ready: fromUnits(ready < held ? ready : held),
    arriving: arriving.rows.map((o) => ({
      id: o.id as string,
      symbol: o.origin_symbol as string,
      network: CHAINS[o.origin_chain]?.name ?? (o.origin_chain as string),
      expected: fromUnits(BigInt(o.amount_out)),
      status: o.status as string,
      at: new Date(o.created_at).toISOString(),
    })),
    payments: ins.rows.map((i) => {
      const parts = runs
        .filter((r) => r.trigger_ref === i.tx)
        .map((r) => ({ ruleId: r.id as string, name: (r.label as string | null) ?? null, to: r.to_address as string, percent: Number(r.percent), amount: r.amount as string, status: r.status as 'sending' | 'sent' | 'failed', tx: (r.tx_hash as string | null) ?? null, error: (r.error as string | null) ?? null }))
      const people = parts.filter((p) => p.status !== 'failed').reduce((t, p) => t + toUnits(p.amount), 0n)
      const forBank = plan.rows[0] && i.at >= plan.rows[0].since ? share(i.amount, bank) : 0n
      const keep = toUnits(i.amount) - people - forBank
      return {
        tx: i.tx,
        amount: i.amount,
        at: new Date(i.at).toISOString(),
        from: payers.includes(i.sender) ? null : i.sender,
        fromName: i.name ? `${i.name}@klyro` : null,
        /** What the payer sent, when it was another coin. */
        source: i.symbol ? { symbol: i.symbol, network: CHAINS[i.chain!]?.name ?? i.chain! } : null,
        parts,
        bank: fromUnits(forBank),
        keep: fromUnits(keep > 0n ? keep : 0n),
      }
    }),
  }
}

/** Sets the bank share; 0 turns it off. */
export async function setPayday(ctx: Ctx, address: string, bankPercent: number, ipHash?: string) {
  const people = await splitPercent(ctx, address, 'USDC', false)
  if (people + bankPercent > 100) throw bad(`Your splits already take ${people}% of each payment. Your bank can take ${100 - people}% at most.`)
  if (!bankPercent) await ctx.db.query('delete from payday_plans where address = $1', [address])
  else
    await ctx.db.query(`insert into payday_plans (address, bank_percent) values ($1, $2) on conflict (address) do update set bank_percent = excluded.bank_percent, updated_at = now()`, [address, bankPercent])
  await event(ctx, { address, kind: 'session', title: bankPercent ? `Payday: ${bankPercent}% of each payment set aside for your bank` : 'Payday: nothing set aside for your bank', ipHash })
  return { ok: true as const }
}

/** Ends the whole split. Each person's key is wiped here, so nothing more can be sent with it. */
export async function cancelPayday(ctx: Ctx, address: string, ipHash?: string) {
  const { rows } = await ctx.db.query<{ id: string }>(`select id from automation_rules where address = $1 and kind = 'split_incoming' and asset = 'USDC' and active`, [address])
  for (const r of rows) await stopRule(ctx, address, r.id, ipHash)
  if ((await ctx.db.query('delete from payday_plans where address = $1', [address])).rowCount) await event(ctx, { address, kind: 'session', title: 'Payday: nothing set aside for your bank', ipHash })
  return { ok: true as const, stopped: rows.length }
}

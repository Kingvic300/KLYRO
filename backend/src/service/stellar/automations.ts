/**
 * Rule-based automations: "when X happens, send to Y". Each rule holds its own session key, which
 * the contract fixes to one token, one recipient and a total until it expires, so a rule can never
 * pay anyone else or more than the owner approved, whatever this code does.
 *
 *   split_incoming  someone pays this wallet in `asset` → send `percent` of it to the recipient
 *   sweep_above     the `asset` balance is over `keep` → send the excess to the recipient
 *   price_trigger   XLM's USD price goes above/below `price_usd` → send `amount` once, then stop
 *
 * Every firing is claimed in automation_runs (unique per rule and trigger) before it is sent, so a
 * trigger acts at most once. A send that fails is not retried by itself: it may have gone through.
 */
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { z } from 'zod'
import type { Ctx } from '../../configuration/context'
import { usdPrice } from '../../gateway/market'
import { randomToken } from '../../utils/encoding'
import { bad, unavailable } from '../../exception/errors'
import { amount as amountField, fromUnits, stellarAddress, toUnits, tokenOf } from './actions'
import { incomeOnly, klyroPayers, scanIncoming } from './incoming'
import { stellarNet, type StellarDeployment } from './net'
import { sendWithSession } from './recurring'
import { encryptSecret } from './secrets'
import { balancesOf, readSession } from './state'
import { changeFeesOwed, event, explainChainError } from './wallet'

/** Smallest amount a rule sends: below this a split or sweep is dust and waits. */
const MIN_SEND = toUnits('0.01')
/** How often each kind is checked. */
const EVERY: Record<Kind, string> = {
  split_incoming: '1 minute',
  sweep_above: '10 minutes',
  price_trigger: '2 minutes',
}

export type Kind = 'split_incoming' | 'sweep_above' | 'price_trigger'

export const ruleInput = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('split_incoming'),
      percent: z.number().gt(0).max(100),
    }),
    z.object({
      kind: z.literal('sweep_above'),
      keep: z.string().regex(/^\d{1,15}(\.\d{1,7})?$/, 'must be a decimal amount with up to 7 places'),
    }),
    z.object({
      kind: z.literal('price_trigger'),
      priceOp: z.enum(['above', 'below']),
      priceUsd: z.number().positive().max(1_000_000),
      amount: amountField,
    }),
  ])
  .and(
    z.object({
      to: stellarAddress,
      asset: z.enum(['XLM', 'USDC']),
      label: z.string().max(60).optional(),
      sessionSecret: z.string().regex(/^S[A-Z2-7]{55}$/),
    }),
  )
export type RuleInput = z.infer<typeof ruleInput>

/** What a rule does, in one line, for the activity feed and the list. */
export function summary(r: Record<string, any>) {
  const to = r.label ?? `${r.to_address.slice(0, 4)}…${r.to_address.slice(-4)}`
  if (r.kind === 'split_incoming') return `Send ${Number(r.percent)}% of incoming ${r.asset} to ${to}`
  if (r.kind === 'sweep_above') return `Move ${r.asset} above ${r.keep} to ${to}`
  return `Send ${r.amount} ${r.asset} to ${to} when XLM is ${r.price_op} $${Number(r.price_usd)}`
}

/** How much of each payment is already promised: to people, and in USDC to the owner's bank (Payday). */
export async function splitPercent(ctx: Ctx, address: string, asset: string, withBank = true) {
  const { rows } = await ctx.db.query<{ people: string; bank: string }>(
    `select coalesce((select sum(percent) from automation_rules where address = $1 and asset = $2 and kind = 'split_incoming' and active), 0) as people,
            coalesce((select bank_percent from payday_plans where address = $1 and $2 = 'USDC'), 0) as bank`,
    [address, asset],
  )
  return Number(rows[0]!.people) + (withBank ? Number(rows[0]!.bank) : 0)
}

/** Stores a rule after checking its session key really is fixed to this recipient and token. */
export async function createRule(ctx: Ctx, address: string, i: RuleInput, ipHash?: string) {
  const n = stellarNet(ctx)
  if (!n) throw unavailable('Stellar is not configured.')
  const kp = Keypair.fromSecret(i.sessionSecret)
  const s = await readSession(n, address, kp.rawPublicKey())
  if (!s) throw bad('Create the session key on your account first.')
  if (s.recipient !== i.to) throw bad('The session key must be fixed to this recipient.')
  if (s.token !== tokenOf(n, i.asset).contract) throw bad('The session key is for another token.')
  if (i.to === address) throw bad('A rule cannot pay the account it watches.')
  if (i.kind === 'price_trigger' && BigInt(s.limit) - BigInt(s.spent) < toUnits(i.amount)) throw bad('The session limit is below the amount.')
  if (i.kind === 'split_incoming') {
    const taken = await splitPercent(ctx, address, i.asset)
    if (taken + i.percent > 100) throw bad(`Your other splits already take ${taken}% of incoming ${i.asset}. This one can take ${Math.max(0, 100 - taken)}% at most.`)
  }
  const id = randomToken(9)
  await ctx.db.query(
    `insert into automation_rules (id, address, kind, asset, to_address, label, percent, keep, price_op, price_usd, amount, session_public, session_secret_enc, ends_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      id,
      address,
      i.kind,
      i.asset,
      i.to,
      i.label ?? null,
      i.kind === 'split_incoming' ? i.percent : null,
      i.kind === 'sweep_above' ? i.keep : null,
      i.kind === 'price_trigger' ? i.priceOp : null,
      i.kind === 'price_trigger' ? i.priceUsd : null,
      i.kind === 'price_trigger' ? i.amount : null,
      kp.publicKey(),
      encryptSecret(ctx, i.sessionSecret),
      new Date(s.expiresAt * 1000),
    ],
  )
  const row = (await ctx.db.query('select * from automation_rules where id = $1', [id])).rows[0]
  await event(ctx, {
    address,
    kind: 'session',
    title: `Automation on: ${summary(row)}`,
    detail: { ruleId: id, sessionKey: kp.publicKey() },
    ipHash,
  })
  return publicRule(row)
}

export function publicRule(r: Record<string, any>) {
  return {
    id: r.id as string,
    kind: r.kind as Kind,
    asset: r.asset as 'XLM' | 'USDC',
    to: r.to_address as string,
    label: (r.label as string | null) ?? null,
    percent: r.percent == null ? null : Number(r.percent),
    keep: (r.keep as string | null) ?? null,
    priceOp: (r.price_op as 'above' | 'below' | null) ?? null,
    priceUsd: r.price_usd == null ? null : Number(r.price_usd),
    amount: (r.amount as string | null) ?? null,
    sessionKey: r.session_public as string,
    summary: summary(r),
    active: !!r.active,
    runs: Number(r.runs),
    lastTx: (r.last_tx as string | null) ?? null,
    lastError: (r.last_error as string | null) ?? null,
    endsAt: new Date(r.ends_at).toISOString(),
    createdAt: new Date(r.created_at).toISOString(),
  }
}

export async function listRules(ctx: Ctx, address: string) {
  const { rows } = await ctx.db.query('select * from automation_rules where address = $1 order by active desc, created_at desc limit 50', [address])
  const { rows: runs } = await ctx.db.query(
    `select r.rule_id, r.amount, r.status, r.tx_hash, r.error, r.at from automation_runs r join automation_rules a on a.id = r.rule_id where a.address = $1 order by r.at desc limit 50`,
    [address],
  )
  return {
    items: rows.map(publicRule),
    runs: runs.map((r) => ({
      ruleId: r.rule_id as string,
      amount: r.amount as string,
      status: r.status as string,
      tx: (r.tx_hash as string | null) ?? null,
      error: (r.error as string | null) ?? null,
      at: new Date(r.at).toISOString(),
    })),
  }
}

export async function stopRule(ctx: Ctx, address: string, id: string, ipHash?: string) {
  const { rows } = await ctx.db.query(`update automation_rules set active = false, session_secret_enc = '' where id = $1 and address = $2 returning *`, [id, address])
  if (!rows[0]) return null
  await event(ctx, {
    address,
    kind: 'session',
    title: `Automation off: ${summary(rows[0])}`,
    detail: { ruleId: id },
    ipHash,
  })
  return { ok: true as const, sessionKey: rows[0].session_public as string }
}

const off = (ctx: Ctx, id: string, why: string) => ctx.db.query(`update automation_rules set active = false, session_secret_enc = '', last_error = $2 where id = $1`, [id, why])

/** Checks due rules and fires the ones whose condition holds (worker). */
export async function automationTick(ctx: Ctx) {
  const n = stellarNet(ctx)
  if (!n) return 0
  // Claim a batch: pushing next_check_at forward keeps a second worker off the same rules.
  const { rows } = await ctx.db.query(
    `update automation_rules set next_check_at = now() + interval '5 minutes'
      where id in (select id from automation_rules where active and next_check_at <= now() order by next_check_at limit 20 for update skip locked)
      returning *`,
  )
  for (const r of rows) {
    try {
      await check(ctx, n, r)
    } catch (e) {
      ctx.log.warn({ rule: r.id, err: (e as Error).message }, 'automation check failed')
    }
    await ctx.db.query(`update automation_rules set next_check_at = now() + $2::interval where id = $1 and active`, [r.id, EVERY[r.kind as Kind]])
  }
  return rows.length
}

async function check(ctx: Ctx, n: StellarDeployment, r: Record<string, any>) {
  if (new Date(r.ends_at) <= new Date()) return off(ctx, r.id, 'The session key expired. Turn the automation on again to continue.')
  const s = await readSession(n, r.address, StrKey.decodeEd25519PublicKey(r.session_public))
  if (!s) return off(ctx, r.id, 'The session key was revoked or the account was recovered.')
  const left = BigInt(s.limit) - BigInt(s.spent)

  if (r.kind === 'price_trigger') {
    const price = await usdPrice(ctx, 'stellar')
    if (price == null) return
    const hit = r.price_op === 'above' ? price >= Number(r.price_usd) : price <= Number(r.price_usd)
    if (!hit) return
    await fire(ctx, n, r, 'price', toUnits(r.amount), left, `XLM at $${price.toFixed(4)}`)
    // One-shot: it has done its job whether the send went through or not.
    return off(ctx, r.id, '')
  }

  if (r.kind === 'sweep_above') {
    const bal = BigInt((await balancesOf(n, r.address))[r.asset] ?? '0')
    const excess = bal - toUnits(r.keep)
    if (excess < MIN_SEND) return
    // One sweep per check; the claim key is the minute, so two workers never sweep the same excess.
    return fire(ctx, n, r, `sweep:${Math.floor(Date.now() / 60_000)}`, excess, left, `balance over ${r.keep} ${r.asset}`)
  }

  // split_incoming: payments that arrived after the rule was made, not already split. Money from the
  // rule's own recipient is never split back to it, which stops two accounts bouncing funds.
  await scanIncoming(ctx, n, r.address)
  const { rows: ins } = await ctx.db.query<{
    tx: string
    amount: string
    from_address: string
  }>(
    `select i.tx, i.amount, i.from_address from stellar_incoming i
      where i.address = $1 and i.asset = $2 and i.at >= $3 and i.from_address <> $4 and ${incomeOnly('$6')}
        and not exists (select 1 from automation_runs x where x.rule_id = $5 and x.trigger_ref = i.tx)
      order by i.at limit 10`,
    [r.address, r.asset, r.created_at, r.to_address, r.id, klyroPayers(ctx, n)],
  )
  let remaining = left
  for (const i of ins) {
    const share = (toUnits(i.amount) * BigInt(Math.round(Number(r.percent) * 100))) / 10_000n
    if (share < MIN_SEND) {
      // Too small to send: mark it handled so it is not looked at again.
      await ctx.db.query(`insert into automation_runs (rule_id, trigger_ref, amount, status, error) values ($1,$2,$3,'failed','below the 0.01 minimum') on conflict do nothing`, [
        r.id,
        i.tx,
        fromUnits(share),
      ])
      continue
    }
    if (!(await fire(ctx, n, r, i.tx, share, remaining, `${i.amount} ${r.asset} received`))) return
    remaining -= share
  }
}

/** Claims the trigger, then sends. Returns false when the rule cannot go on (limit reached). */
async function fire(ctx: Ctx, n: StellarDeployment, r: Record<string, any>, ref: string, units: bigint, left: bigint, why: string) {
  if (units > left) {
    await off(ctx, r.id, `The automation reached its limit of ${fromUnits(BigInt(left))} ${r.asset} left. Turn it on again with a new limit.`)
    return false
  }
  const amount = fromUnits(units)
  const claim = await ctx.db.query(`insert into automation_runs (rule_id, trigger_ref, amount, status) values ($1,$2,$3,'sending') on conflict (rule_id, trigger_ref) do nothing returning id`, [
    r.id,
    ref,
    amount,
  ])
  if (!claim.rowCount) return true
  const runId = claim.rows[0].id
  const action = {
    type: 'transfer' as const,
    asset: r.asset as string,
    to: r.to_address as string,
    amount,
  }
  const title = `Sent ${amount} ${r.asset} (automation${r.label ? `: ${r.label}` : ''})`
  try {
    const sent = await sendWithSession(ctx, n, r.address, r.session_secret_enc, action)
    await ctx.db.query(`update automation_runs set status = 'sent', tx_hash = $2 where id = $1`, [runId, sent.hash])
    await ctx.db.query(`update automation_rules set runs = runs + 1, last_tx = $2, last_error = null where id = $1`, [r.id, sent.hash])
    await event(ctx, {
      address: r.address,
      kind: 'transfer',
      title,
      detail: {
        action,
        counterparties: [r.to_address],
        ruleId: r.id,
        trigger: why,
        feeStroops: sent.feeCharged,
        feeMode: 'later',
        feeUsdc: String(ctx.cfg.RUN_FEE_USDC),
      },
      txHash: sent.hash,
    })
    // Owed, like a recurring run's: paid with the next payment approved on the phone.
    await changeFeesOwed(ctx, r.address, toUnits(String(ctx.cfg.RUN_FEE_USDC)))
    return true
  } catch (e) {
    const msg = explainChainError((e as Error).message)
    await ctx.db.query(`update automation_runs set status = 'failed', error = $2 where id = $1`, [runId, msg])
    await ctx.db.query(`update automation_rules set last_error = $2 where id = $1`, [r.id, msg])
    await event(ctx, {
      address: r.address,
      kind: 'transfer',
      title: `${title}, refused`,
      detail: { action, error: msg, ruleId: r.id, trigger: why },
      status: 'failed',
    })
    return true
  }
}

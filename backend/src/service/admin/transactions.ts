/** Every movement of money Klyro records, from its own tables, as one list. */
import type { Ctx } from '../../configuration/context'
import { bad, notFound } from '../../exception/errors'
import { whoIs } from './who'

export const TYPES = ['transfer', 'deposit', 'purchase', 'cashout', 'bill', 'bridge_out', 'bridge_in', 'cctp', 'payment', 'starknet', 'onchain', 'sui_rescue', 'solana', 'move', 'giveaway'] as const
export type TxType = (typeof TYPES)[number]
export const STATES = ['settled', 'pending', 'failed', 'refunded'] as const

/** Raw status → settled | pending | failed | refunded. Anything unknown is pending, never settled. */
const state = (settled: string[], failed: string[], refunded: string[] = []) => {
  const list = (a: string[]) => a.map((s) => `'${s}'`).join(',')
  return `case when status in (${list(settled)}) then 'settled' when status in (${list(failed)}) then 'failed'${refunded.length ? ` when status in (${list(refunded)}) then 'refunded'` : ''} else 'pending' end`
}

/** An app's delivered purchase that reached the app's own account: it named no other address, or the bridge gave the money back. */
export const PAID_TO_APP = `((onramp_orders.dest_asset is null and (onramp_orders.dest_recipient is null or onramp_orders.settle_choice = 'app_instead')) or (onramp_orders.dest_asset is not null and onramp_orders.settle_address is null and (onramp_orders.bridge_id is null or exists (select 1 from bridge_orders pb where pb.id = onramp_orders.bridge_id and pb.status = 'refunded'))))`

interface Source {
  table: string
  /** SQL for each column of the list. */
  cols: Record<'id' | 'at' | 'updated' | 'address' | 'asset' | 'amount' | 'from_chain' | 'to_chain' | 'state' | 'tx_hash' | 'ref' | 'error' | 'network' | 'stage' | 'info', string>
  where?: string
  /** Columns that hold transaction hashes, for finding related records. */
  hashes: string[]
}

const base = { network: 'network', from_chain: `'stellar'`, to_chain: `'stellar'`, updated: 'updated_at', at: 'created_at', error: 'error', id: 'id::text', address: 'address', stage: 'status', info: `'{}'::jsonb` }
/** Fixed order: the sources are joined with UNION, which matches columns by position. */
const COLS = ['id', 'at', 'updated', 'address', 'asset', 'amount', 'from_chain', 'to_chain', 'state', 'stage', 'tx_hash', 'ref', 'error', 'network', 'info'] as const

export const SOURCES: Record<TxType, Source> = {
  transfer: { table: 'stellar_events', where: `kind = 'transfer'`, hashes: ['tx_hash'], cols: { ...base, network: 'null::text', updated: 'at', at: 'at', asset: `detail->'action'->>'asset'`, amount: `detail->'action'->>'amount'`, state: state(['confirmed'], ['failed']), tx_hash: 'tx_hash', ref: 'null::text', error: `detail->>'error'` } },
  deposit: { table: 'stellar_deposits', hashes: ['tx_hash', 'forward_tx'], cols: { ...base, info: `jsonb_build_object('from', from_address, 'memo', memo, 'wallet', address, 'note', staff_note)`, id: 'op_id', network: 'null::text', address: 'coalesce(address, from_address)', asset: 'asset', amount: 'amount', state: state(['forwarded', 'resolved'], ['failed']), tx_hash: 'tx_hash', ref: 'memo' } },
  purchase: { table: 'onramp_orders', hashes: ['received_tx', 'delivered_tx', 'bridge_tx'], cols: { ...base, info: `jsonb_build_object('app_id', app_id, 'app_customer_ref', app_customer_ref, 'naira', amount_ngn, 'rate', rate, 'bank', pay_bank, 'account', pay_account_name,
    'paid_to_app', case when app_id is not null and status = 'delivered' and ${PAID_TO_APP} then (select d.name from dev_apps d where d.id = onramp_orders.app_id) end)`, to_chain: `coalesce(dest_chain, 'stellar')`, from_chain: `'bank'`, asset: `coalesce(asset, 'USDC')`, amount: 'deliver_usdc::text', state: state(['delivered'], ['failed', 'expired'], ['refunded']), tx_hash: 'delivered_tx', ref: 'linq_order_id' } },
  cashout: { table: 'cashout_orders', hashes: ['deposit_tx', 'refund_tx', 'bridge_tx'], cols: { ...base, info: `jsonb_build_object('app_id', app_id, 'app_customer_ref', app_customer_ref, 'naira', amount_ngn, 'rate', rate, 'bank', bank_name, 'account', account_name, 'last4', account_last4)`, to_chain: `'bank'`, asset: `'USDC'`, amount: 'amount_usdc::text', state: state(['success'], ['failed', 'expired'], ['refunded']), tx_hash: 'deposit_tx', ref: 'linq_order_id' } },
  bill: { table: 'bill_orders', hashes: ['refund_tx'], cols: { ...base, info: `jsonb_build_object('app_id', app_id, 'app_customer_ref', app_customer_ref, 'product', product_name, 'customer', customer_id, 'naira', amount_ngn, 'category', category)`, network: 'null::text', to_chain: `'bill'`, asset: `'USDC'`, amount: 'amount_usdc::text', state: state(['delivered'], ['failed', 'expired'], ['refunded']), tx_hash: 'refund_tx', ref: 'coalesce(provider_ref, request_id)' } },
  bridge_out: { table: 'bridge_orders', hashes: ['deposit_tx', 'dest_tx', 'refund_tx'], cols: { ...base, from_chain: `coalesce(origin_chain, 'stellar')`, to_chain: 'dest_chain', asset: 'asset', amount: 'amount_in::text', state: state(['success'], ['failed', 'expired', 'incomplete'], ['refunded']), tx_hash: 'coalesce(dest_tx, deposit_tx)', ref: 'request_id' } },
  bridge_in: { table: 'bridge_in_orders', hashes: ['origin_tx', 'dest_tx', 'credit_tx'], cols: { ...base, from_chain: 'origin_chain', asset: 'origin_symbol', amount: 'amount_in::text', state: state(['credited'], ['failed', 'expired', 'incomplete', 'requires_attention'], ['refunded']), tx_hash: 'coalesce(credit_tx, origin_tx)', ref: 'deposit_address' } },
  cctp: { table: 'cctp_transfers', hashes: ['paid_tx', 'burn_tx', 'mint_tx', 'refund_tx'], cols: { ...base, from_chain: 'from_chain', to_chain: 'to_chain', asset: `'USDC'`, amount: 'amount::text', state: state(['completed'], ['failed', 'expired', 'requires_attention'], ['refunded']), tx_hash: 'coalesce(mint_tx, burn_tx, paid_tx)', ref: 'request_id' } },
  starknet: { table: 'starknet_events', where: `kind in ('transfer', 'swap')`, hashes: ['tx_hash'], cols: { ...base, address: 'wallet', network: 'null::text', updated: 'at', at: 'at', from_chain: `'starknet'`, to_chain: `'starknet'`, asset: `detail->'action'->>'asset'`, amount: `detail->'action'->>'amount'`, state: state(['confirmed'], ['failed']), tx_hash: 'tx_hash', ref: 'null::text', error: `detail->>'error'` } },
  onchain: { table: 'chain_events', hashes: ['tx_hash'], cols: { ...base, address: 'wallet', updated: 'at', at: 'at', from_chain: 'chain', to_chain: 'chain', asset: 'asset', amount: 'amount', state: state(['confirmed'], ['failed']), tx_hash: 'tx_hash', ref: 'to_address' } },
  sui_rescue: { table: 'sui_rescues', hashes: ['digest'], cols: { ...base, address: 'ward', network: 'null::text', updated: 'created_at', from_chain: `'sui'`, to_chain: `'sui'`, asset: 'asset', amount: 'amount', state: state(['sent'], ['failed', 'expired']), tx_hash: 'digest', ref: 'to_address' } },
  solana: { table: 'solana_events', where: `kind = 'transfer'`, hashes: ['tx_hash'], cols: { ...base, address: 'wallet', updated: 'at', at: 'at', from_chain: `'solana'`, to_chain: `'solana'`, asset: 'asset', amount: 'amount', state: state(['confirmed'], ['failed']), tx_hash: 'tx_hash', ref: 'null::text', error: 'null::text' } },
  move: { table: 'wallet_moves', hashes: ['deposit_tx'], cols: { ...base, address: 'wallet', network: 'null::text', from_chain: 'from_network', to_chain: 'to_network', asset: 'asset', amount: 'amount_in', state: state(['success', 'delivered', 'done'], ['failed', 'expired'], ['refunded']), tx_hash: 'deposit_tx', ref: 'deposit_address' } },
  // Shares still on their way. A paid one is in the giver's own transfers. Only safe columns: the giveaway holds a key.
  giveaway: { table: `(select c.id, g.address, g.asset, g.share, c.wallet as claimed_by, g.id as giveaway_id, g.note, c.status, c.hash as tx_hash, c.at from giveaway_claims c join giveaways g on g.id = c.giveaway_id where c.status = 'sending') shares`, hashes: ['tx_hash'], cols: { ...base, network: 'null::text', updated: 'at', at: 'at', asset: 'asset', amount: 'share', state: `'pending'`, tx_hash: 'tx_hash', ref: 'claimed_by', error: 'null::text' } },
  payment: { table: 'payment_requests', hashes: ['paid_tx'], cols: { ...base, address: 'to_address', updated: 'coalesce(paid_at, created_at)', asset: 'asset', amount: 'coalesce(paid_amount, amount)::text', state: state(['paid'], ['failed', 'expired', 'declined'], ['refunded']), tx_hash: 'paid_tx', ref: 'memo', error: 'null::text' } },
}

const select = (type: TxType) => {
  const s = SOURCES[type]
  return `select '${type}'::text as type, ${COLS.map((k) => `${s.cols[k]} as ${k}`).join(', ')} from ${s.table}${s.where ? ` where ${s.where}` : ''}`
}

export interface TxQuery {
  types?: TxType[]
  state?: string
  asset?: string
  chain?: string
  q?: string
  address?: string
  from?: string
  to?: string
  stuck?: boolean
  /** One customer of a developer's app: the app's id and its own reference for them. */
  app?: string
  customer?: string
  sort?: 'asc' | 'desc'
  offset?: number
  limit?: number
}

export async function transactions(ctx: Ctx, s: TxQuery) {
  const args: unknown[] = []
  const p = (v: unknown) => `$${args.push(v)}`
  const where: string[] = []
  if (s.asset) where.push(`upper(asset) = upper(${p(s.asset)})`)
  if (s.chain) {
    const c = p(s.chain)
    where.push(`(from_chain = ${c} or to_chain = ${c})`)
  }
  if (s.address) where.push(`address = ${p(s.address)}`)
  if (s.app && s.customer) {
    const [a, c] = [p(s.app), p(s.customer)]
    where.push(`(type, id) in (${[['purchase', 'onramp_orders'], ['cashout', 'cashout_orders'], ['bill', 'bill_orders']].map(([t, table]) => `select '${t}'::text, id::text from ${table} where app_id = ${a} and app_customer_ref = ${c}`).join(' union all ')})`)
  }
  if (s.from) where.push(`at >= ${p(s.from)}::date`)
  if (s.to) where.push(`at < ${p(s.to)}::date + 1`)
  // Stuck: still pending an hour after anything last happened to it. An unpaid payment request is just unpaid.
  if (s.stuck) where.push(`state = 'pending' and updated < now() - interval '1 hour' and type <> 'payment'`)
  if (s.q?.trim()) {
    const like = p(`%${s.q.trim().replace(/[\\%_]/g, '\\$&')}%`)
    where.push(`(id ilike ${like} or address ilike ${like} or tx_hash ilike ${like} or ref ilike ${like})`)
  }
  const union = (s.types?.length ? s.types : TYPES).map(select).join(' union all ')
  // The totals ignore the status filter, so choosing one status doesn't blank the others.
  const overall = where.length ? ` where ${where.join(' and ')}` : ''
  const overallArgs = [...args]
  if (s.state) where.push(`state = ${p(s.state)}`)
  const filter = where.length ? ` where ${where.join(' and ')}` : ''
  const limit = Math.min(Math.max(s.limit ?? 25, 1), 2000)
  const [rows, count, totals] = await Promise.all([
    ctx.db.query(`select * from (${union}) t${filter} order by at ${s.sort === 'asc' ? 'asc' : 'desc'}, id limit ${limit} offset ${Math.max(s.offset ?? 0, 0)}`, args),
    ctx.db.query(`select count(*)::int as n from (${union}) t${filter}`, args),
    ctx.db.query(`select state, count(*)::int as n, coalesce(sum(case when asset = 'USDC' and amount ~ '^[0-9]+(\\.[0-9]+)?$' then amount::numeric end), 0)::text as usdc from (${union}) t${overall} group by state`, overallArgs),
  ])
  const who = await whoIs(ctx, rows.rows.map((r) => ({ address: r.address, app_id: r.info?.app_id, app_customer_ref: r.info?.app_customer_ref })))
  return { items: rows.rows.map((r, i) => ({ ...r, who: who[i] })), total: count.rows[0].n as number, limit, totals: totals.rows as { state: string; n: number; usdc: string }[] }
}

const SECRET = /secret|_hash$|ip_hash|idempotency/i
const shown = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).filter(([k, v]) => v !== null && (k === 'tx_hash' || !SECRET.test(k))))

/** Why an order that ran out of time did, in words. Null when the record has a reason of its own, or did not run out. */
async function lapsed(ctx: Ctx, type: string, o: Record<string, unknown>) {
  if (o.status !== 'expired' || o.error) return null
  if (type === 'purchase') return 'No naira arrived in time, so nothing was bought.'
  if (type !== 'cashout' || o.deposit_tx || o.refund_tx) return null
  const paid = o.request_id ? (await ctx.db.query('select status from payment_requests where id = $1', [o.request_id])).rows[0]?.status === 'paid' : false
  return paid ? null : `${o.app_id ? 'The app never sent the USDC for it' : 'They never paid for it'}, so it ran out of time. No money moved.`
}

/** One record in full, with everything else that shares a transaction hash with it. */
export async function transaction(ctx: Ctx, type: string, id: string) {
  if (!(TYPES as readonly string[]).includes(type)) throw bad('Unknown transaction type.')
  const s = SOURCES[type as TxType]
  const row = (await ctx.db.query(`select * from ${s.table} where ${s.cols.id} = $1`, [id])).rows[0] as Record<string, unknown> | undefined
  if (!row) throw notFound('No such transaction.')
  const summary = (await ctx.db.query(`select * from (${select(type as TxType)}) t where id = $1`, [id])).rows[0]
  const hashes = [...new Set(s.hashes.map((h) => row[h]).filter((h): h is string => typeof h === 'string' && h.length > 20))]
  const related: { type: string; id: string; state: string; at: string }[] = []
  let disputes: unknown[] = []
  if (hashes.length) {
    const union = TYPES.map((t) => `select '${t}'::text as type, ${SOURCES[t].cols.id} as id, ${SOURCES[t].cols.state} as state, ${SOURCES[t].cols.at} as at from ${SOURCES[t].table} where (${SOURCES[t].hashes.map((h) => `${h} = any($1)`).join(' or ')})${SOURCES[t].where ? ` and ${SOURCES[t].where}` : ''}`).join(' union all ')
    related.push(...((await ctx.db.query(`select * from (${union}) r where not (type = $2 and id = $3) order by at limit 20`, [hashes, type, id])).rows as typeof related))
    disputes = (await ctx.db.query('select id, status, reason, created_at from transaction_disputes where tx_hash = any($1)', [hashes])).rows
  }
  const [[who], note] = await Promise.all([whoIs(ctx, [{ address: summary?.address, app_id: summary?.info?.app_id, app_customer_ref: summary?.info?.app_customer_ref }]), lapsed(ctx, type, row)])
  return { summary: { ...summary, who, note }, record: shown(row), related, disputes }
}

/** The accounts a wallet's owner holds on other chains. */
export async function linkedAccounts(ctx: Ctx, wallet: string) {
  const { rows } = await ctx.db.query(
    `select 'sui' as chain, network, address, created_at from sui_accounts where wallet = $1
     union all select 'starknet', network, address, created_at from starknet_accounts where wallet = $1
     union select c.chain, c.network, c.address, c.created_at from chain_accounts c
       where c.chain not in ('stellar', 'sui', 'starknet') and c.identity_id in (select identity_id from chain_accounts where chain = 'stellar' and address = $1)`,
    [wallet],
  )
  return { items: rows }
}

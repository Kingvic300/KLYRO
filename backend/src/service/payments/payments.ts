/**
 * Payments: one record per payment, whatever moves the money. A payment intent is projected from
 * the order row that runs it (cashout_orders, onramp_orders, bill_orders, bridge_orders), so every
 * flow keeps its own worker and nothing that works today changes shape. Orders queue themselves in
 * payment_outbox on every change (database triggers); paymentsTick projects them.
 *
 * derive*() are pure: an order row in, a status and its legs out. A payment is `completed` only when
 * its LAST leg is confirmed (the bank paid, the tokens delivered, the bridge delivered), never because
 * the first transaction went through. Money that arrived for an order that then failed or expired
 * without a refund is `requires_attention`, never just `failed`.
 */
import { formatUnits } from 'viem'
import type { Ctx } from '../../configuration/context'
import { tx } from '../../data/db'
import { randomToken } from '../../utils/encoding'
import { type State, transition } from './lifecycle'

export type Status = 'created' | 'processing' | 'source_confirmed' | 'awaiting_destination' | 'completed' | 'refunded' | 'failed' | 'expired' | 'requires_attention'
export type Source = 'cashout' | 'onramp' | 'bill' | 'bridge' | 'cctp' | 'bridge_in' | 'move' | 'payout'
/** Recorded for Klyro's own books; not listed to wallets or apps (their API predates them). */
const INTERNAL: Source[] = ['move', 'payout']
export const FINAL: Status[] = ['completed', 'refunded', 'failed', 'expired']

export interface Leg {
  step: string
  rail: 'chain' | 'fiat' | 'bridge' | 'provider'
  network: string
  status: 'pending' | 'confirmed' | 'failed' | 'skipped'
  txHash?: string | null
  providerRef?: string | null
  amount?: string | null
  asset?: string | null
}
export interface Projection {
  kind: 'cash_out' | 'buy' | 'bill' | 'bridge' | 'cross_chain' | 'receive_crypto' | 'move' | 'payout'
  address: string
  appId: string | null
  status: Status
  asset: string
  amount: string
  fiatAmount: string | null
  fromNetwork: string
  toNetwork: string
  destination: string | null
  error: string | null
  createdAt: Date
  legs: Leg[]
}

type Row = Record<string, any>
/** A transaction hash that really exists ('sending' marks one being submitted). */
const real = (h: unknown): h is string => typeof h === 'string' && h.length > 0 && h !== 'sending'
/** Money reached Klyro, the order did not complete, and nothing went back: a person must look. */
const stranded = (arrived: boolean, refunded: boolean) => arrived && !refunded

export function deriveCashout(o: Row): Projection {
  const funded = real(o.deposit_tx)
  const refunded = o.status === 'refunded' && real(o.refund_tx)
  const status: Status =
    o.status === 'awaiting_deposit'
      ? o.converting_at
        ? 'processing'
        : 'created'
      : o.status === 'success'
        ? 'completed'
        : o.status === 'refunded'
          ? 'refunded'
          : o.status === 'refund_due'
            ? 'requires_attention'
            : o.status === 'failed' || o.status === 'expired'
              ? stranded(funded, refunded)
                ? 'requires_attention'
                : o.status
              : 'processing' // deposited, processing, refunding
  const legs: Leg[] = [{ step: 'deposit', rail: 'chain', network: 'stellar', status: funded ? 'confirmed' : o.status === 'expired' || o.status === 'failed' ? 'skipped' : 'pending', txHash: funded ? o.deposit_tx : null, amount: o.amount_usdc, asset: 'USDC' }]
  if (funded)
    legs.push({
      step: 'bank_payout',
      rail: 'fiat',
      network: 'ngn',
      status: o.status === 'success' ? 'confirmed' : ['refund_due', 'refunding', 'refunded', 'failed'].includes(o.status) ? 'failed' : 'pending',
      providerRef: o.linq_order_id ?? null,
      amount: o.paid_ngn ?? o.amount_ngn,
      asset: 'NGN',
    })
  if (['refund_due', 'refunding', 'refunded'].includes(o.status) || real(o.refund_tx))
    legs.push({ step: 'refund', rail: 'chain', network: 'stellar', status: refunded ? 'confirmed' : 'pending', txHash: real(o.refund_tx) ? o.refund_tx : null, amount: o.refund_amount ?? null, asset: 'USDC' })
  return {
    kind: 'cash_out',
    address: o.address,
    appId: o.app_id ?? o.via_app_id ?? null,
    status,
    asset: 'USDC',
    amount: o.amount_usdc,
    fiatAmount: o.amount_ngn,
    fromNetwork: o.from_chain ?? 'stellar',
    toNetwork: 'ngn',
    destination: `${o.bank_name} ••${o.account_last4}`,
    error: o.error ?? null,
    createdAt: new Date(o.created_at),
    legs,
  }
}

export function deriveOnramp(o: Row): Projection {
  const asset = o.asset ?? 'USDC'
  const arrived = real(o.received_tx) || o.status === 'received' || o.status === 'delivered'
  const refunded = o.status === 'refunded'
  const status: Status =
    o.status === 'awaiting_payment'
      ? 'created'
      : o.status === 'delivered'
        ? 'completed'
        : o.status === 'refunded'
          ? 'refunded'
          : o.status === 'failed' || o.status === 'expired'
            ? stranded(arrived, refunded)
              ? 'requires_attention'
              : o.status
            : 'processing' // processing, received, refunding
  const legs: Leg[] = [
    {
      step: 'bank_transfer',
      rail: 'fiat',
      network: 'ngn',
      status: arrived || o.status === 'processing' ? 'confirmed' : o.status === 'expired' || o.status === 'failed' ? 'skipped' : 'pending',
      providerRef: o.linq_order_id ?? null,
      amount: o.amount_ngn,
      asset: 'NGN',
    },
  ]
  if (arrived || o.status === 'processing') legs.push({ step: 'provider_delivery', rail: 'provider', network: 'stellar', status: arrived ? 'confirmed' : 'pending', txHash: real(o.received_tx) ? o.received_tx : null, amount: o.amount_usdc, asset })
  if (arrived) legs.push({ step: 'delivery', rail: 'chain', network: 'stellar', status: o.status === 'delivered' && real(o.delivered_tx) ? 'confirmed' : o.status === 'failed' ? 'failed' : 'pending', txHash: real(o.delivered_tx) ? o.delivered_tx : null, amount: o.deliver_usdc, asset })
  return {
    kind: 'buy',
    address: o.address,
    appId: o.app_id ?? null,
    status,
    asset,
    amount: o.deliver_usdc,
    fiatAmount: o.amount_ngn,
    fromNetwork: 'ngn',
    toNetwork: 'stellar',
    destination: null,
    error: o.error ?? null,
    createdAt: new Date(o.created_at),
    legs,
  }
}

/** `paid_tx` is the payment request's transaction: the bill was paid through a payment request. */
export function deriveBill(o: Row & { paid_tx?: string | null }): Projection {
  const paid = !!o.paid_by && o.status !== 'awaiting_payment'
  const refunded = o.status === 'refunded' && real(o.refund_tx)
  const status: Status =
    o.status === 'awaiting_payment' ? 'created' : o.status === 'delivered' ? 'completed' : o.status === 'refunded' ? 'refunded' : o.status === 'expired' || o.status === 'cancelled' ? 'expired' : o.status === 'failed' ? (stranded(paid, refunded) ? 'requires_attention' : 'failed') : 'processing'
  const legs: Leg[] = [{ step: 'payment', rail: 'chain', network: 'stellar', status: paid ? 'confirmed' : ['failed', 'expired', 'cancelled'].includes(o.status) ? 'skipped' : 'pending', txHash: real(o.deposit_tx) ? o.deposit_tx : real(o.paid_tx) ? o.paid_tx : null, amount: o.amount_usdc, asset: 'USDC' }]
  if (paid) legs.push({ step: 'delivery', rail: 'provider', network: 'ngn', status: o.status === 'delivered' ? 'confirmed' : ['failed', 'refunded'].includes(o.status) ? 'failed' : 'pending', providerRef: o.provider_ref ?? null, amount: String(o.amount_ngn), asset: 'NGN' })
  if (o.status === 'refunded' || real(o.refund_tx)) legs.push({ step: 'refund', rail: 'chain', network: 'stellar', status: refunded ? 'confirmed' : 'pending', txHash: real(o.refund_tx) ? o.refund_tx : null, amount: o.amount_usdc, asset: 'USDC' })
  return {
    kind: 'bill',
    address: o.address,
    appId: o.app_id ?? null,
    status,
    asset: 'USDC',
    amount: o.amount_usdc,
    fiatAmount: String(o.amount_ngn),
    fromNetwork: 'stellar',
    toNetwork: 'ngn',
    destination: `${o.product_name} · ${o.customer_id}`,
    error: o.error ?? null,
    createdAt: new Date(o.created_at),
    legs,
  }
}

/** NEAR Intents 1Click: the source leg is ours, the destination is the bridge's. Not CCTP. */
export function deriveBridge(o: Row): Projection {
  const funded = real(o.deposit_tx)
  const refunded = o.status === 'refunded' && real(o.refund_tx)
  const status: Status =
    o.status === 'awaiting_deposit'
      ? 'created'
      : o.status === 'deposited'
        ? 'source_confirmed'
        : o.status === 'processing'
          ? 'awaiting_destination'
          : o.status === 'success'
            ? 'completed'
            : o.status === 'refunded'
              ? 'refunded'
              : o.status === 'incomplete'
                ? 'requires_attention'
                : o.status === 'failed' || o.status === 'expired'
                  ? stranded(funded, refunded)
                    ? 'requires_attention'
                    : o.status
                  : 'processing' // refunding
  const legs: Leg[] = [{ step: 'source', rail: 'chain', network: 'stellar', status: funded ? 'confirmed' : ['expired', 'failed'].includes(o.status) ? 'skipped' : 'pending', txHash: funded ? o.deposit_tx : null, amount: o.amount_in, asset: o.asset }]
  if (funded)
    legs.push({
      step: 'destination',
      rail: 'bridge',
      network: o.dest_chain,
      status: o.status === 'success' ? 'confirmed' : ['incomplete', 'refunding', 'refunded', 'failed'].includes(o.status) ? 'failed' : 'pending',
      txHash: o.dest_tx ?? null,
      amount: o.amount_out ?? null,
      asset: o.dest_symbol ?? null,
    })
  if (['refunding', 'refunded'].includes(o.status) || real(o.refund_tx)) legs.push({ step: 'refund', rail: 'chain', network: 'stellar', status: refunded ? 'confirmed' : 'pending', txHash: real(o.refund_tx) ? o.refund_tx : null, amount: o.refund_amount ?? null, asset: o.asset })
  return {
    kind: 'bridge',
    address: o.address,
    appId: null,
    status,
    asset: o.asset,
    amount: o.amount_in,
    fiatAmount: null,
    fromNetwork: 'stellar',
    toNetwork: o.dest_chain,
    destination: o.recipient,
    error: o.error ?? null,
    createdAt: new Date(o.created_at),
    legs,
  }
}

/** Received from another chain through 1Click: completed only once the account is credited on Stellar. */
export function deriveBridgeIn(o: Row): Projection {
  const status: Status = (
    {
      awaiting_deposit: 'created',
      deposited: 'source_confirmed',
      processing: 'awaiting_destination',
      incomplete: 'requires_attention',
      received: 'awaiting_destination',
      credited: 'completed',
      refunded: 'refunded',
      failed: 'failed',
      expired: 'expired',
      requires_attention: 'requires_attention',
    } as Record<string, Status>
  )[o.status]
  const seen = !!o.origin_tx || !['awaiting_deposit', 'expired'].includes(o.status)
  const legs: Leg[] = [{ step: 'deposit', rail: 'chain', network: o.origin_chain, status: seen ? 'confirmed' : o.status === 'expired' ? 'skipped' : 'pending', txHash: o.origin_tx ?? null, amount: o.amount_in, asset: o.origin_symbol }]
  if (seen) legs.push({ step: 'swap', rail: 'bridge', network: 'near_intents', status: o.dest_tx ? 'confirmed' : ['refunded', 'failed'].includes(o.status) ? 'failed' : 'pending', txHash: o.dest_tx ?? null, amount: o.received_units ? String(Number(o.received_units) / 1e7) : null, asset: 'USDC' })
  if (o.dest_tx) legs.push({ step: 'credit', rail: 'chain', network: 'stellar', status: o.status === 'credited' ? 'confirmed' : 'pending', txHash: o.credit_tx && o.credit_tx !== 'sending' ? o.credit_tx : null, amount: o.received_units && o.fee_units ? String((Number(o.received_units) - Number(o.fee_units)) / 1e7) : null, asset: 'USDC' })
  return {
    kind: 'receive_crypto',
    address: o.address,
    appId: null,
    status,
    asset: o.origin_symbol,
    amount: o.amount_in,
    fiatAmount: null,
    fromNetwork: o.origin_chain,
    toNetwork: 'stellar',
    destination: o.pay_to && !o.paid_back ? o.pay_to : o.address,
    error: o.error ?? null,
    createdAt: new Date(o.created_at),
    legs,
  }
}

/** Circle CCTP, Stellar → Base: completed only when the mint on Base is confirmed. */
export function deriveCctp(o: Row): Projection {
  const status: Status = (
    {
      awaiting_payment: 'created',
      paid: 'processing',
      burned: 'source_confirmed',
      attested: 'awaiting_destination',
      completed: 'completed',
      refunded: 'refunded',
      failed: 'failed',
      expired: 'expired',
      requires_attention: 'requires_attention',
    } as Record<string, Status>
  )[o.status]
  const legs: Leg[] = [{ step: 'payment', rail: 'chain', network: 'stellar', status: real(o.paid_tx) ? 'confirmed' : o.status === 'expired' ? 'skipped' : 'pending', txHash: real(o.paid_tx) ? o.paid_tx : null, amount: o.amount, asset: 'USDC' }]
  if (real(o.paid_tx)) {
    legs.push({ step: 'burn', rail: 'chain', network: 'stellar', status: real(o.burn_tx) ? 'confirmed' : o.status === 'refunded' ? 'failed' : 'pending', txHash: real(o.burn_tx) ? o.burn_tx : null, amount: o.amount, asset: 'USDC' })
    if (real(o.burn_tx)) {
      legs.push({ step: 'attestation', rail: 'provider', network: 'circle', status: o.message_nonce ? 'confirmed' : 'pending', providerRef: o.message_nonce ?? null })
      legs.push({ step: 'mint', rail: 'chain', network: o.to_chain, status: o.status === 'completed' || o.swap_state ? 'confirmed' : 'pending', txHash: o.mint_tx ?? null, amount: o.minted_units ? String(Number(o.minted_units) / 1e6) : o.amount, asset: 'USDC' })
    }
  }
  if (o.swap_to && real(o.burn_tx)) legs.push({ step: 'swap', rail: 'chain', network: o.to_chain, status: o.swap_state === 'swapped' ? 'confirmed' : o.swap_state && o.swap_state !== 'swapping' ? 'failed' : 'pending', txHash: o.swap_tx ?? null, amount: o.swap_out ? formatUnits(BigInt(o.swap_out), 18) : null, asset: o.swap_asset })
  if (real(o.refund_tx)) legs.push({ step: 'refund', rail: 'chain', network: 'stellar', status: 'confirmed', txHash: o.refund_tx, amount: o.refund_amount, asset: 'USDC' })
  return {
    kind: 'cross_chain',
    address: o.address,
    appId: null,
    status,
    asset: 'USDC',
    amount: o.amount,
    fiatAmount: null,
    fromNetwork: o.from_chain,
    toNetwork: o.to_chain,
    destination: o.swap_to ?? o.recipient,
    error: o.error ?? null,
    createdAt: new Date(o.created_at),
    legs,
  }
}

/** Between the wallet's own accounts on two chains. */
export function deriveMove(o: Row): Projection {
  const funded = real(o.deposit_tx)
  const refunded = o.status === 'refunded'
  const status: Status =
    o.status === 'awaiting_deposit'
      ? 'created'
      : o.status === 'deposited'
        ? 'source_confirmed'
        : o.status === 'success'
          ? 'completed'
          : refunded
            ? 'refunded'
            : o.status === 'incomplete'
              ? 'requires_attention'
              : o.status === 'failed' || o.status === 'expired'
                ? stranded(funded, refunded)
                  ? 'requires_attention'
                  : o.status
                : 'processing'
  const legs: Leg[] = [{ step: 'source', rail: 'chain', network: o.from_network, status: funded ? 'confirmed' : ['expired', 'failed'].includes(o.status) ? 'skipped' : 'pending', txHash: funded ? o.deposit_tx : null, amount: o.amount_in, asset: o.asset }]
  if (funded) legs.push({ step: 'destination', rail: 'bridge', network: o.to_network, status: o.status === 'success' ? 'confirmed' : ['incomplete', 'refunding', 'refunded', 'failed'].includes(o.status) ? 'failed' : 'pending', txHash: real(o.forward_tx) ? o.forward_tx : (o.dest_tx ?? null), amount: o.amount_out, asset: o.asset })
  if (['refunding', 'refunded'].includes(o.status)) legs.push({ step: 'refund', rail: 'chain', network: o.from_network, status: refunded ? 'confirmed' : 'pending', txHash: real(o.refund_tx) ? o.refund_tx : null, amount: o.refund_amount ?? null, asset: o.asset })
  return { kind: 'move', address: o.wallet, appId: null, status, asset: o.asset, amount: o.amount_in, fiatAmount: null, fromNetwork: o.from_network, toNetwork: o.to_network, destination: o.recipient, error: o.error ?? null, createdAt: new Date(o.created_at), legs }
}

/** An app's payout to an account, through Klyro. */
export function derivePayout(o: Row): Projection {
  const funded = real(o.deposit_tx)
  const refunded = real(o.refund_tx)
  const status: Status =
    o.status === 'awaiting_deposit' ? 'created' : o.status === 'delivered' ? 'completed' : o.status === 'expired' ? 'expired' : o.status === 'failed' ? (refunded ? 'refunded' : stranded(funded, refunded) ? 'requires_attention' : 'failed') : 'processing'
  const legs: Leg[] = [{ step: 'deposit', rail: 'chain', network: 'stellar', status: funded ? 'confirmed' : ['expired', 'failed'].includes(o.status) ? 'skipped' : 'pending', txHash: funded ? o.deposit_tx : null, amount: o.amount, asset: o.asset }]
  if (funded) legs.push({ step: 'delivery', rail: 'chain', network: 'stellar', status: o.status === 'delivered' ? 'confirmed' : o.status === 'failed' ? 'failed' : 'pending', txHash: real(o.delivered_tx) ? o.delivered_tx : null, amount: o.amount, asset: o.asset })
  if (refunded) legs.push({ step: 'refund', rail: 'chain', network: 'stellar', status: 'confirmed', txHash: o.refund_tx, amount: o.amount, asset: o.asset })
  return { kind: 'payout', address: o.to_address, appId: o.app_id, status, asset: o.asset, amount: o.amount, fiatAmount: null, fromNetwork: 'stellar', toNetwork: 'stellar', destination: o.username ?? o.to_address, error: o.error ?? null, createdAt: new Date(o.created_at), legs }
}

const PLAIN: Record<Status, State> = { created: 'INITIATED', processing: 'PROCESSING', source_confirmed: 'PROCESSING', awaiting_destination: 'PENDING', completed: 'SUCCESS', failed: 'FAILED', refunded: 'REVERSED', expired: 'EXPIRED', requires_attention: 'RECONCILIATION_REQUIRED' }

/** Money on its way back is a reversal: today every refund leg is Klyro returning a failed payment. */
export function stateOf(p: Projection): State {
  const returning = p.status !== 'refunded' && p.status !== 'completed' && p.legs.some((l) => l.step === 'refund' && l.status === 'pending')
  return returning ? 'REVERSAL_PENDING' : PLAIN[p.status]
}

type Q = { query: Ctx['db']['query'] }
async function load(c: Q, source: Source, id: string): Promise<Projection | null> {
  if (source === 'bill') {
    const o = (await c.query(`select b.*, r.paid_tx from bill_orders b left join payment_requests r on r.id = b.request_id where b.id = $1`, [id])).rows[0]
    return o ? deriveBill(o) : null
  }
  const table = { cashout: 'cashout_orders', onramp: 'onramp_orders', bridge: 'bridge_orders', cctp: 'cctp_transfers', bridge_in: 'bridge_in_orders', move: 'wallet_moves', payout: 'klyro_payouts' }[source]
  const o = (await c.query(`select * from ${table} where id = $1`, [id])).rows[0]
  if (!o) return null
  // It pays for a cash-out, which is the payment people see.
  if (source === 'bridge_in' && o.for_cashout) return null
  // Opened by someone with a payment link who has not sent anything: not a payment yet.
  if (source === 'bridge_in' && o.via_link && (o.status === 'awaiting_deposit' || o.status === 'expired')) return null
  return source === 'cashout' ? deriveCashout(o) : source === 'onramp' ? deriveOnramp(o) : source === 'cctp' ? deriveCctp(o) : source === 'bridge_in' ? deriveBridgeIn(o) : source === 'move' ? deriveMove(o) : source === 'payout' ? derivePayout(o) : deriveBridge(o)
}

/** Brings one payment up to date with its order. Returns whether its status changed. */
export async function project(c: Q, source: Source, id: string): Promise<boolean> {
  const p = await load(c, source, id)
  if (!p) return false
  const prior = (await c.query<{ id: string; status: Status; state: State | null }>('select id, status, state from payment_intents where source = $1 and source_id = $2 for update', [source, id])).rows[0]
  const intentId = prior?.id ?? `pay_${randomToken(12)}`
  const done = p.status === 'completed'
  if (!prior)
    await c.query(
      `insert into payment_intents (id, source, source_id, kind, address, app_id, status, asset, amount, fiat_amount, from_network, to_network, destination, error, created_at, completed_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15, case when $16 then now() end)`,
      [intentId, source, id, p.kind, p.address, p.appId, p.status, p.asset, p.amount, p.fiatAmount, p.fromNetwork, p.toNetwork, p.destination, p.error, p.createdAt, done],
    )
  else
    await c.query(
      `update payment_intents set status = $2, amount = $3, fiat_amount = $4, destination = $5, error = $6, app_id = coalesce(app_id, $7),
              completed_at = case when $8 then coalesce(completed_at, now()) else null end, updated_at = now()
        where id = $1`,
      [intentId, p.status, p.amount, p.fiatAmount, p.destination, p.error, p.appId, done],
    )
  for (const [seq, l] of p.legs.entries())
    await c.query(
      `insert into payment_legs (intent_id, step, seq, rail, network, status, tx_hash, provider_ref, amount, asset) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       on conflict (intent_id, step) do update set status = excluded.status, tx_hash = coalesce(excluded.tx_hash, payment_legs.tx_hash),
         provider_ref = coalesce(excluded.provider_ref, payment_legs.provider_ref), amount = excluded.amount, updated_at = now()
       where (payment_legs.status, payment_legs.tx_hash, payment_legs.provider_ref, payment_legs.amount) is distinct from (excluded.status, coalesce(excluded.tx_hash, payment_legs.tx_hash), coalesce(excluded.provider_ref, payment_legs.provider_ref), excluded.amount)`,
      [intentId, l.step, seq, l.rail, l.network, l.status, l.txHash ?? null, l.providerRef ?? null, l.amount ?? null, l.asset ?? null],
    )
  const want = stateOf(p)
  // UNKNOWN stays until the order itself says something new.
  const next = prior?.state === 'UNKNOWN' && (want === 'PROCESSING' || want === 'PENDING') ? prior.state : want
  const { state, refused } = transition(prior?.state ?? null, next)
  const moved = state !== prior?.state
  if (moved) await c.query('update payment_intents set state = $2, flagged_at = case when $3 then now() else flagged_at end where id = $1', [intentId, state, refused])
  if (prior?.status === p.status && !moved) return false
  // A final payment moving again (a refund after completion, say) is real, but unusual: say so.
  const odd = prior && FINAL.includes(prior.status) ? 'left a final status' : null
  const note = refused ? `refused: ${prior?.state} to ${next}` : (odd ?? p.error)
  await c.query('insert into payment_events (intent_id, from_status, to_status, note, from_state, to_state) values ($1,$2,$3,$4,$5,$6)', [intentId, prior?.status ?? null, p.status, note, prior?.state ?? null, state])
  return true
}

/** A payment with no news for an hour after money moved: its outcome is not known. */
export async function markUnknown(c: Q) {
  const { rows } = await c.query(
    `with stale as (select id, status, state from payment_intents where state in ('PROCESSING', 'PENDING') and updated_at < now() - interval '1 hour' limit 200 for update skip locked),
          moved as (update payment_intents i set state = 'UNKNOWN', updated_at = now() from stale s where i.id = s.id returning i.id)
     insert into payment_events (intent_id, from_status, to_status, note, from_state, to_state)
     select s.id, s.status, s.status, 'no news for an hour', s.state, 'UNKNOWN' from stale s join moved m on m.id = s.id returning id`,
  )
  return rows.length
}

/** Projects queued orders (worker). Same outbox pattern as the ledger. */
export async function paymentsTick(ctx: Ctx, limit = 200) {
  const { rows } = await ctx.db.query(`select source, source_id, queued_at::text as queued_at from payment_outbox order by attempts, queued_at limit $1`, [limit])
  let changed = 0
  for (const q of rows) {
    try {
      if (
        await tx(ctx.db, async (c) => {
          const moved = await project(c, q.source, q.source_id)
          await c.query(`delete from payment_outbox where source = $1 and source_id = $2 and queued_at = $3::timestamptz`, [q.source, q.source_id, q.queued_at])
          return moved
        })
      )
        changed++
    } catch (e) {
      ctx.log.error({ source: q.source, order: q.source_id, err: (e as Error).message }, 'payment projection failed')
      await ctx.db.query(`update payment_outbox set attempts = attempts + 1, last_error = $3 where source = $1 and source_id = $2`, [q.source, q.source_id, (e as Error).message.slice(0, 300)]).catch(() => {})
    }
  }
  await markUnknown(ctx.db)
  return { queued: rows.length, changed }
}

const pub = (r: Row) => ({
  id: r.id as string,
  kind: r.kind as Projection['kind'],
  status: r.status as Status,
  state: (r.state as State | null) ?? null,
  asset: r.asset as string,
  amount: r.amount as string,
  fiatAmount: (r.fiat_amount as string | null) ?? null,
  fromNetwork: r.from_network as string,
  toNetwork: r.to_network as string,
  destination: (r.destination as string | null) ?? null,
  error: (r.error as string | null) ?? null,
  order: { source: r.source as Source, id: r.source_id as string },
  createdAt: new Date(r.created_at).toISOString(),
  updatedAt: new Date(r.updated_at).toISOString(),
  completedAt: r.completed_at ? new Date(r.completed_at).toISOString() : null,
})

export type Owner = { address: string } | { appId: string }
const ownerWhere = (o: Owner, i: number) => ('address' in o ? [`address = $${i}`, o.address] : [`app_id = $${i}`, o.appId]) as [string, string]

/** Newest first, keyset-paged by (created_at, id). */
export async function listPayments(ctx: Ctx, owner: Owner, q: { status?: Status; kind?: string; cursor?: string; limit?: number }) {
  const [where, value] = ownerWhere(owner, 1)
  const args: unknown[] = [value]
  const conds = [where, `source <> all($${args.push(INTERNAL)})`]
  if (q.status) conds.push(`status = $${args.push(q.status)}`)
  if (q.kind) conds.push(`kind = $${args.push(q.kind)}`)
  if (q.cursor) {
    const [at, id] = Buffer.from(q.cursor, 'base64url').toString().split('|')
    conds.push(`(created_at, id) < ($${args.push(at)}::timestamptz, $${args.push(id)})`)
  }
  const limit = Math.min(Math.max(q.limit ?? 25, 1), 100)
  const { rows } = await ctx.db.query(`select *, created_at::text as cursor_at from payment_intents where ${conds.join(' and ')} order by created_at desc, id desc limit ${limit + 1}`, args)
  const more = rows.length > limit
  const page = rows.slice(0, limit)
  const last = page[page.length - 1]
  return { items: page.map(pub), nextCursor: more && last ? Buffer.from(`${last.cursor_at}|${last.id}`).toString('base64url') : null }
}

/** One payment with every leg and every status change: its audit trail. */
export async function getPayment(ctx: Ctx, owner: Owner | null, id: string) {
  const args: unknown[] = [id]
  let cond = 'id = $1'
  if (owner) {
    const [w, v] = ownerWhere(owner, 2)
    cond += ` and ${w} and source <> all($3)`
    args.push(v, INTERNAL)
  }
  const r = (await ctx.db.query(`select * from payment_intents where ${cond}`, args)).rows[0]
  if (!r) return null
  const [legs, events] = await Promise.all([
    ctx.db.query('select step, rail, network, status, tx_hash, provider_ref, amount, asset, updated_at from payment_legs where intent_id = $1 order by seq', [id]),
    ctx.db.query('select from_status, to_status, from_state, to_state, note, at from payment_events where intent_id = $1 order by id', [id]),
  ])
  return {
    ...pub(r),
    legs: legs.rows.map((l) => ({ step: l.step, rail: l.rail, network: l.network, status: l.status, txHash: l.tx_hash, providerRef: l.provider_ref, amount: l.amount, asset: l.asset, updatedAt: new Date(l.updated_at).toISOString() })),
    history: events.rows.map((e) => ({ from: e.from_status, to: e.to_status, fromState: e.from_state, toState: e.to_state, note: e.note, at: new Date(e.at).toISOString() })),
  }
}

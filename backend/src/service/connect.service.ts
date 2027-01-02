/** Klyro Connect routes: payment requests, naira orders, payouts and account lookup for other apps. */
import { Injectable } from '@nestjs/common'
import type { Response } from 'express'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { ApiError, bad, notFound, unavailable } from '../exception/errors'
import { b64Field } from '../dtos/common.dto'
import { rateLimit } from '../utils/ratelimit'
import { b64url, decodeB64, randomToken } from '../utils/encoding'
import { verifyAssertion } from './auth/webauthn'
import { screenPerson } from './aml/screen'
import { hash } from './stellar/kyc'
import { stellarAddress, recipientAddress, amount as amountField, baseAccount, fromUnits, muxed, toUnits } from './stellar/actions'
import { stellarNet } from './stellar/net'
import { refuseExpired } from './connect/problems'
import { appOrders, destination, settleChoice, settleField, settleNetworks, settleQuote, settleRequired, stellarRecipient } from './connect/naira-settle'
import { assertSwapsOn, cancelSwap, depositSent, getSwap, listSwaps, openSwap, quoteSwap, swapCoins, swapField } from './connect/swaps'
import { prepareTransfer, transferAssets, transferField, transferStatus } from './connect/transfers'
import { cancelBill, getBill, listBills, openBill } from './connect/bills'
import { cancelReceive, getReceive, listReceives, namePayment, openReceive, receiveField } from './connect/receives'
import { cancelSchedule, getSchedule, listSchedules, openSchedule, scheduleField, scheduleTerms } from './connect/schedules'
import { sharedBalance, sharedHistory } from './connect/shared'
import { appNetworks, sharedNetworks } from './connect/networks'
import { billsProvider, category, checkCustomer, findProduct } from './stellar/bills'
import { readAccount } from './stellar/state'
import { uncompressed } from './stellar/core'
import { messageChallenge, meter } from './connect/connect'
import { pageField, pageOf } from './connect/paging'
import { publicRequest, type FeePaidBy } from './connect/amounts'
import type { DevApp } from './connect/connect'

/** Helpers shared by this service's routes. */
const helpers = (ctx: Ctx) => {
/* ---------------------------------------------------------- naira collections (Linq) */
// An app's users pay naira by bank transfer; Linq converts it; Klyro forwards the USDC (less its
// fee) to the app's settlement address and sends a signed webhook. Same pipeline as Klyro's own Buy.
const nairaOn = async () => {
  const { onrampOff } = await import('./stellar/onramp')
  const why = onrampOff(ctx)
  if (why) throw new ApiError(503, 'naira_off', why.replace('Buying with naira', 'Naira collections'))
}
const linqRefFor = (appId: string, customerRef: string) => `kla_${createHash('sha256').update(`${appId}:${customerRef}`).digest('hex').slice(0, 24)}`
const customerRefField = z.string().trim().min(1).max(64).regex(/^[\w.:@-]+$/, 'letters, digits and . _ : @ - only')

/* ---------------------------------------------------------- naira payouts (Linq) */
// The app pays naira into a bank account: Klyro checks the account and opens the Linq order; the
// app sends the USDC from its own Stellar wallet to the order's deposit address within 10 minutes.
// Klyro never holds the app's funds. A failed payout's USDC comes back to the app's settlement address.
const payoutsOn = async () => {
  const { cashoutOff } = await import('./stellar/cashout')
  const why = cashoutOff(ctx)
  if (why) throw new ApiError(503, 'naira_off', why.replace('Cash-out to a bank', 'Naira payouts'))
}
const bankFields = { bankCode: z.string().regex(/^\d{3,6}$/), accountNumber: z.string().regex(/^\d{10}$/, '10 digits') }
  return { nairaOn, linqRefFor, customerRefField, payoutsOn, bankFields }
}

const billField = z.object({ productId: z.string().max(80), customerId: z.string().regex(/^[0-9-]{6,20}$/, 'digits only'), amountNgn: z.number().int().min(50).max(500_000).optional() })
/** What every order an app opens may carry. */
const orderFields = (ctx: Ctx) => ({ idempotencyKey: z.string().trim().min(8).max(100), customerRef: helpers(ctx).customerRefField.optional(), metadata: z.record(z.string(), z.unknown()).optional() })

/** The coin a payout is paid with. `refundTo`: the payer's address on that network; not used for USDC on Stellar. */
const payFrom = z
  .object({ chain: z.string().trim().toLowerCase().max(20), asset: z.string().trim().toUpperCase().max(12), amount: z.string().trim().regex(/^\d{1,30}(\.\d{1,18})?$/, 'a decimal amount as text, like "25.5"'), refundTo: z.string().trim().max(200).optional() })
  .strict()
const isStellarUsdc = (f: { chain: string; asset: string }) => f.chain === 'stellar' && f.asset === 'USDC'
/** USDC on Stellar needs no swap: `amount` is everything the payer sends, Klyro's fee included. */
const stellarUsdc = async (ctx: Ctx, amount: string) => (await import('./stellar/cashout-any')).quoteUsdc(ctx, amount)

/** A payment request as apps see it. `amount` is what was asked (null: any amount); `paidAmount` what was paid. */
@Injectable()
export class ConnectService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /** What the popup shows and checks: the app's name and the origins it may answer. */
  async getAppsById(id: string, ipHash: string) {
    const ctx = this.ctx
    await rateLimit(ctx.redis, `ca:${ipHash}`, 120, 60)
    const { rows } = await ctx.db.query('select id, name, origins from dev_apps where id = $1 and revoked_at is null', [id])
    if (!rows[0]) throw notFound('No such app.')
    return { id: rows[0].id, name: rows[0].name, origins: rows[0].origins }
  }

  /** The popup reports a completed connect, for the app's usage. */
  async postAppsByIdEvents(id: string, ipHash: string, body: Reader) {
    const ctx = this.ctx
    await rateLimit(ctx.redis, `ce:${ipHash}`, 60, 60)
    const i = body(z.object({ kind: z.enum(['connect', 'sign', 'session', 'share', 'schedule']) }))
    const { rows } = await ctx.db.query('select id from dev_apps where id = $1 and revoked_at is null', [id])
    if (rows[0]) await meter(ctx, rows[0].id, i.kind)
    return { ok: true }
  }

  async postPaymentRequests(devApp: DevApp, body: Reader) {
    const ctx = this.ctx
    const app = devApp
    const n = stellarNet(ctx)
    if (!n) throw new ApiError(503, 'not_configured', 'Stellar is not enabled.')
    // `to` may be a muxed M address, or a G address with `memoId`: Klyro wallets pay through Soroban,
    // which carries no transaction memo, but the token contract records a muxed address's 64-bit ID.
    const i = body(
      z.object({
        to: recipientAddress,
        memoId: z.string().regex(/^\d{1,20}$/).optional(),
        asset: z.enum(['XLM', 'USDC']),
        amount: amountField.optional(),
        memo: z.string().max(80).optional(),
        expiresInSecs: z.number().int().min(300).max(90 * 86_400).default(86_400),
        // Who pays Klyro's fee; the app's default (console) when left out.
        feePaidBy: z.enum(['merchant', 'payer']).optional(),
        idempotencyKey: z.string().trim().min(8).max(100).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    if (i.metadata && JSON.stringify(i.metadata).length > 2000) throw bad('metadata is limited to 2,000 characters.')
    // A retry with the same key gets the same request back, whatever else it says.
    const prior = i.idempotencyKey ? (await ctx.db.query('select * from payment_requests where app_id = $1 and idempotency_key = $2', [app.id, i.idempotencyKey])).rows[0] : null
    if (prior) return { ...publicRequest(prior), url: `${ctx.cfg.APP_URL}/pay/${prior.id}`, replayed: true }
    let to = i.to
    if (i.memoId) {
      if (!to.startsWith('G')) throw bad('memoId needs a G address in `to` (an M address already carries its ID).', 'bad_memo_id')
      try {
        to = muxed(to, i.memoId)
      } catch {
        throw bad('memoId must be a whole number below 2^64.', 'bad_memo_id')
      }
    }
    const id = randomToken(9)
    const feePaidBy: FeePaidBy = i.feePaidBy ?? (await ctx.db.query('select fee_paid_by from dev_apps where id = $1', [app.id])).rows[0]?.fee_paid_by ?? 'merchant'
    const { rows } = await ctx.db.query(
      `insert into payment_requests (id, network, to_address, asset, amount, memo, webhook_url, webhook_secret, expires_at, app_id, fee_paid_by, idempotency_key, metadata)
       values ($1,$2,$3,$4,$5,$6,$7,$8, now() + make_interval(secs => $9), $10, $11, $12, $13) on conflict (app_id, idempotency_key) where idempotency_key is not null do nothing returning *`,
      [id, n.name, to, i.asset, i.amount ?? null, i.memo ?? null, app.webhook_url, app.webhook_url ? app.webhook_secret : null, i.expiresInSecs, app.id, feePaidBy, i.idempotencyKey ?? null, i.metadata === undefined ? null : JSON.stringify(i.metadata)],
    )
    // Raced with the same key: the other one won.
    const row = rows[0] ?? (await ctx.db.query('select * from payment_requests where app_id = $1 and idempotency_key = $2', [app.id, i.idempotencyKey])).rows[0]
    if (rows[0]) await meter(ctx, app.id, 'payment_request')
    return { ...publicRequest(row), url: `${ctx.cfg.APP_URL}/pay/${row.id}`, replayed: !rows[0] }
  }

  async getPaymentRequestsById(id: string, devApp: DevApp) {
    const ctx = this.ctx
    const app = devApp
    const { rows } = await ctx.db.query('select * from payment_requests where id = $1 and app_id = $2', [id, app.id])
    const p = rows[0]
    if (!p) throw notFound('No such payment request for this app.')
    await meter(ctx, app.id, 'read')
    return publicRequest(p)
  }

  /** Finds this app's request paid by a transaction, so a payment can be matched when the browser lost the request id. */
  async getPaymentRequests(devApp: DevApp, query: Reader) {
    const ctx = this.ctx
    const q = query(z.object({ paidTx: z.string().regex(/^[0-9a-f]{64}$/i, 'paidTx is a 64-character transaction hash') }))
    const { rows } = await ctx.db.query('select * from payment_requests where paid_tx = $1 and app_id = $2', [q.paidTx.toLowerCase(), devApp.id])
    await meter(ctx, devApp.id, 'read')
    return { items: rows.map(publicRequest) }
  }

  async getNairaRate() {
    const ctx = this.ctx
    const { nairaOn } = helpers(ctx)
    await nairaOn()
    const { onrampRateShown } = await import('./stellar/onramp')
    return { rate: await onrampRateShown(ctx), currency: 'NGN', per: 'USDC', feeBps: ctx.cfg.STELLAR_ONRAMP_FEE_BPS, minNgn: ctx.cfg.LINQ_ONRAMP_MIN_NGN, maxNgn: ctx.cfg.LINQ_ONRAMP_MAX_NGN }
  }

  /** The networks and coins an order can be delivered as (`settle`). */
  async getNairaNetworks() {
    const ctx = this.ctx
    await helpers(ctx).nairaOn()
    return { items: await settleNetworks(ctx) }
  }

  /** What an order would deliver at `settle`, before it is opened. Nothing is ordered. */
  async getNairaQuote(devApp: DevApp, query: Reader) {
    const ctx = this.ctx
    await helpers(ctx).nairaOn()
    await rateLimit(ctx.redis, `cnq:${devApp.id}`, 600, 3600)
    const i = query(settleField.extend({ amountNgn: z.coerce.number().min(ctx.cfg.LINQ_ONRAMP_MIN_NGN).max(ctx.cfg.LINQ_ONRAMP_MAX_NGN) }))
    const q = await settleQuote(ctx, await destination(ctx, i), i.amountNgn)
    return { amountNgn: q.amountNgn, rate: q.rate, amountUsdc: q.usdc, feeUsdc: q.fees.klyroUsdc, networkFeeUsdc: q.fees.bridgeUsdc, settle: { chain: q.to.chain, asset: q.to.symbol, address: q.to.recipient, expectedAmount: q.expectedOut, minAmount: q.minOut }, timeEstimateSecs: q.timeEstimateSecs }
  }

  /* ---------------------------------------------------------- swaps */

  /** Every network Klyro runs, and what can be done there through this API. */
  async getNetworks(devApp: DevApp) {
    await rateLimit(this.ctx.redis, `cn:${devApp.id}`, 600, 3600)
    return { items: await appNetworks(this.ctx) }
  }

  getTransferAssets() {
    return { items: transferAssets(this.ctx) }
  }

  /** An unsigned transfer of one coin on its own network. Nothing is stored or sent. */
  async postTransfers(devApp: DevApp, body: Reader) {
    await rateLimit(this.ctx.redis, `ctr:${devApp.id}`, 1200, 3600)
    const transfer = await prepareTransfer(this.ctx, body(transferField))
    await meter(this.ctx, devApp.id, 'transfer')
    return { transfer }
  }

  async getTransfer(devApp: DevApp, chain: string, txHash: string) {
    await rateLimit(this.ctx.redis, `cts:${devApp.id}`, 6000, 3600)
    return { status: await transferStatus(this.ctx, chain.toLowerCase(), txHash) }
  }

  async getSwapAssets() {
    assertSwapsOn(this.ctx)
    return { items: (await swapCoins(this.ctx)).map(({ chain, chainName, asset, decimals }) => ({ chain, chainName, asset, decimals })) }
  }

  /** What a swap would deliver. Nothing is opened. */
  async postSwapQuote(devApp: DevApp, body: Reader) {
    assertSwapsOn(this.ctx)
    await rateLimit(this.ctx.redis, `csq:${devApp.id}`, 1200, 3600)
    return { quote: await quoteSwap(this.ctx, body(swapField)) }
  }

  /** Opens a swap: the user pays `deposit`, and the coin arrives at `to.address`. */
  async postSwaps(devApp: DevApp, body: Reader, res: Response) {
    const ctx = this.ctx
    assertSwapsOn(ctx)
    await rateLimit(ctx.redis, `cso:${devApp.id}`, 300, 3600)
    const i = body(swapField.extend({ idempotencyKey: z.string().trim().min(8).max(100), customerRef: helpers(ctx).customerRefField.optional(), metadata: z.record(z.string(), z.unknown()).optional() }))
    if (i.metadata && JSON.stringify(i.metadata).length > 2000) throw bad('metadata is limited to 2,000 characters.')
    const r = await openSwap(ctx, devApp, i)
    if (!r.replayed) await meter(ctx, devApp.id, 'swap')
    return (res.status(r.replayed ? 200 : 201), r)
  }

  async getSwapsById(id: string, devApp: DevApp) {
    await meter(this.ctx, devApp.id, 'read')
    return { swap: await getSwap(this.ctx, devApp, id) }
  }

  async getSwaps(devApp: DevApp, query: Reader) {
    const q = query(pageField(100))
    await meter(this.ctx, devApp.id, 'read')
    return listSwaps(this.ctx, devApp, q)
  }

  async postSwapsDeposit(id: string, devApp: DevApp, body: Reader) {
    const i = body(z.object({ txHash: z.string().trim().min(32).max(120).regex(/^[\w+/=-]+$/) }))
    return { swap: await depositSent(this.ctx, devApp, id, i.txHash) }
  }

  async postSwapsCancel(id: string, devApp: DevApp) {
    return { swap: await cancelSwap(this.ctx, devApp, id) }
  }

  /* ---------------------------------------------------------- bills */

  async getBillProducts(devApp: DevApp, query: Reader) {
    const ctx = this.ctx
    const q = query(z.object({ category }))
    const p = billsProvider(ctx)
    if (!p || !stellarNet(ctx)) throw unavailable('Bills are not enabled on this deployment.', 'not_configured')
    await meter(ctx, devApp.id, 'read')
    return { ngnPerUsdc: p.rate ? await p.rate() : ctx.cfg.NGN_PER_USD, needsCustomer: !!p.needsCustomer, items: await p.catalog(q.category) }
  }

  /** The name on a meter or smartcard, or the phone number back when it is valid. */
  async postBillVerify(devApp: DevApp, body: Reader) {
    const ctx = this.ctx
    await rateLimit(ctx.redis, `cbv:${devApp.id}`, 300, 3600)
    const i = body(billField.pick({ productId: true, customerId: true }))
    const p = billsProvider(ctx)
    const product = p && (await findProduct(p, i.productId))
    if (!p || !product) throw notFound('No such product.')
    return { name: await checkCustomer(p, product, i.customerId) }
  }

  async postBills(devApp: DevApp, body: Reader, res: Response) {
    const ctx = this.ctx
    await rateLimit(ctx.redis, `cbo:${devApp.id}`, 300, 3600)
    const i = body(billField.extend(orderFields(ctx)))
    if (i.metadata && JSON.stringify(i.metadata).length > 2000) throw bad('metadata is limited to 2,000 characters.')
    const r = await openBill(ctx, devApp, i)
    if (!r.replayed) await meter(ctx, devApp.id, 'bill', Number(r.bill.amountUsdc))
    return (res.status(r.replayed ? 200 : 201), r)
  }

  async getBillsById(id: string, devApp: DevApp) {
    await meter(this.ctx, devApp.id, 'read')
    return getBill(this.ctx, devApp, id)
  }

  async getBills(devApp: DevApp, query: Reader) {
    const q = query(pageField(100))
    await meter(this.ctx, devApp.id, 'read')
    return listBills(this.ctx, devApp, q)
  }

  postBillsCancel(id: string, devApp: DevApp) {
    return cancelBill(this.ctx, devApp, id)
  }

  /* ---------------------------------------------------------- schedules */

  /** Asks to be paid in any listed coin, straight to the app's own address. */
  async postReceives(devApp: DevApp, body: Reader, res: Response) {
    const ctx = this.ctx
    await rateLimit(ctx.redis, `crv:${devApp.id}`, 600, 3600)
    const i = body(receiveField.extend({ idempotencyKey: z.string().trim().min(8).max(100), customerRef: helpers(ctx).customerRefField.optional(), metadata: z.record(z.string(), z.unknown()).optional() }))
    if (i.metadata && JSON.stringify(i.metadata).length > 2000) throw bad('metadata is limited to 2,000 characters.')
    const r = await openReceive(ctx, devApp, i)
    if (!r.replayed) await meter(ctx, devApp.id, 'receive')
    return (res.status(r.replayed ? 200 : 201), r)
  }

  async getReceivesById(id: string, devApp: DevApp) {
    return { receive: await getReceive(this.ctx, devApp, id) }
  }

  getReceives(devApp: DevApp, query: Reader) {
    return listReceives(this.ctx, devApp, query(pageField(100)))
  }

  async postReceivesPaid(id: string, devApp: DevApp, body: Reader) {
    await rateLimit(this.ctx.redis, `crp:${devApp.id}`, 1200, 3600)
    return { receive: await namePayment(this.ctx, devApp, id, body(z.object({ txHash: z.string().trim().max(100) })).txHash) }
  }

  async postReceivesCancel(id: string, devApp: DevApp) {
    return { receive: await cancelReceive(this.ctx, devApp, id) }
  }

  async postSchedules(devApp: DevApp, body: Reader, res: Response) {
    const ctx = this.ctx
    await rateLimit(ctx.redis, `csc:${devApp.id}`, 300, 3600)
    const i = body(scheduleField.extend(orderFields(ctx)))
    if (i.metadata && JSON.stringify(i.metadata).length > 2000) throw bad('metadata is limited to 2,000 characters.')
    const r = await openSchedule(ctx, devApp, i)
    if (!r.replayed) await meter(ctx, devApp.id, 'schedule')
    return (res.status(r.replayed ? 200 : 201), r)
  }

  async getSchedulesById(id: string, devApp: DevApp) {
    await meter(this.ctx, devApp.id, 'read')
    return { schedule: await getSchedule(this.ctx, devApp, id) }
  }

  async getSchedules(devApp: DevApp, query: Reader) {
    const q = query(pageField(100))
    await meter(this.ctx, devApp.id, 'read')
    return listSchedules(this.ctx, devApp, q)
  }

  async postSchedulesCancel(id: string, devApp: DevApp) {
    return { schedule: await cancelSchedule(this.ctx, devApp, id) }
  }

  /** What the popup shows before a person approves a schedule. */
  async getAppsSchedule(appId: string, id: string, ipHash: string) {
    await rateLimit(this.ctx.redis, `cst:${ipHash}`, 120, 60)
    return { schedule: await scheduleTerms(this.ctx, appId, id) }
  }

  /* ---------------------------------------------------------- an account its owner shared */

  async getAccountsBalance(address: string, devApp: DevApp) {
    await rateLimit(this.ctx.redis, `cab:${devApp.id}`, 1200, 3600)
    await meter(this.ctx, devApp.id, 'read')
    return sharedBalance(this.ctx, devApp, address)
  }

  /** Their account and balance on every network. Reads them all, so it is asked for less often than the balance. */
  async getAccountsNetworks(address: string, devApp: DevApp) {
    await rateLimit(this.ctx.redis, `can:${devApp.id}`, 600, 3600)
    await meter(this.ctx, devApp.id, 'read')
    return sharedNetworks(this.ctx, devApp, address)
  }

  async getAccountsHistory(address: string, devApp: DevApp, query: Reader) {
    const q = query(z.object({ before: z.string().datetime().optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }))
    await rateLimit(this.ctx.redis, `cah:${devApp.id}`, 600, 3600)
    await meter(this.ctx, devApp.id, 'read')
    return sharedHistory(this.ctx, devApp, address, q)
  }

  /** Registers one of the app's users and checks their NIN with Linq (once). The NIN is never stored. */
  async postNairaCustomers(devApp: DevApp, body: Reader) {
    const ctx = this.ctx
    const { nairaOn, linqRefFor, customerRefField } = helpers(ctx)
    const app = devApp
    await nairaOn()
    await rateLimit(ctx.redis, `cnk:${app.id}`, 300, 3600)
    const i = body(z.object({
        customerRef: customerRefField,
        firstName: z.string().trim().min(1).max(60),
        lastName: z.string().trim().min(1).max(60),
        email: z.string().trim().email().max(120),
        phone: z.string().trim().regex(/^(\+?234|0)[789][01]\d{8}$/, 'a Nigerian phone number, e.g. 08012345678'),
        nin: z.string().regex(/^\d{11}$/, '11 digits'),
      }),
    )
    const ref = linqRefFor(app.id, i.customerRef)
    await ctx.db.query(
      `insert into connect_naira_customers (app_id, customer_ref, linq_ref, first_name, last_name, email, phone) values ($1,$2,$3,$4,$5,$6,$7)
       on conflict (app_id, customer_ref) do update set first_name = $4, last_name = $5, email = $6, phone = $7, updated_at = now()`,
      [app.id, i.customerRef, ref, i.firstName, i.lastName, i.email, i.phone],
    )
    await screenPerson(ctx, { appId: app.id, customerRef: i.customerRef, ninHash: hash(ctx, 'nin', i.nin), names: [`${i.firstName} ${i.lastName}`] })
    const { verifyPerson } = await import('./stellar/onramp')
    const linqRef = await verifyPerson(ctx, ref, i, i.nin, async (held) => {
      const own = (await ctx.db.query('select customer_ref, verified_at from connect_naira_customers where app_id = $1 and linq_ref = $2', [app.id, held])).rows[0]
      if (!own) return null
      return `You already registered this email as customerRef "${own.customer_ref}". ${own.verified_at ? 'That customer is verified: use that customerRef for their orders.' : 'Verify them again with that customerRef.'}`
    })
    await ctx.db.query('update connect_naira_customers set verified_at = coalesce(verified_at, now()), shared_ref = $3, updated_at = now() where app_id = $1 and customer_ref = $2', [app.id, i.customerRef, linqRef === ref ? null : linqRef])
    await meter(ctx, app.id, 'naira_customer')
    return { customerRef: i.customerRef, verified: true }
  }

  async getNairaCustomersByRef(ref: string, devApp: DevApp) {
    const ctx = this.ctx
    const app = devApp
    const { rows } = await ctx.db.query('select verified_at from connect_naira_customers where app_id = $1 and customer_ref = $2', [app.id, ref])
    if (!rows[0]) throw notFound('No such customer for this app.')
    return { customerRef: ref, verified: !!rows[0].verified_at }
  }

  /** Opens a naira payment for a verified customer: show payTo to them; credit them on naira.order.delivered. */
  async postNairaOrders(devApp: DevApp, body: Reader, res: Response) {
    const ctx = this.ctx
    const { nairaOn, customerRefField } = helpers(ctx)
    const app = devApp
    await nairaOn()
    const i = body(z.object({
        customerRef: customerRefField,
        amountNgn: z.number().min(ctx.cfg.LINQ_ONRAMP_MIN_NGN).max(ctx.cfg.LINQ_ONRAMP_MAX_NGN),
        idempotencyKey: z.string().trim().min(8).max(100),
        metadata: z.record(z.string(), z.unknown()).optional(),
        // Who gets the USDC. Checked below, so leaving it out has its own error code.
        settle: settleChoice.optional(),
      }),
    )
    const { openOrder } = await import('./stellar/onramp')
    // The same key returns the same order, never a second one.
    const prior = (await ctx.db.query('select * from onramp_orders where app_id = $1 and idempotency_key = $2', [app.id, i.idempotencyKey])).rows[0]
    if (prior) return ({ order: (await appOrders(ctx, [prior]))[0], replayed: true })
    const mine = (await ctx.db.query('select coalesce(settlement_address, owner) as account from dev_apps where id = $1', [app.id])).rows[0] as { account: string }
    if (!i.settle) throw settleRequired()
    if (i.metadata && JSON.stringify(i.metadata).length > 2000) throw bad('metadata is limited to 2,000 characters.')
    await rateLimit(ctx.redis, `cno:${app.id}`, 600, 3600)
    const cust = (await ctx.db.query('select coalesce(shared_ref, linq_ref) as linq_ref, verified_at from connect_naira_customers where app_id = $1 and customer_ref = $2', [app.id, i.customerRef])).rows[0]
    if (!cust?.verified_at) throw new ApiError(400, 'customer_not_verified', 'Register and verify this customer first (POST /v1/connect/naira/customers).')
    const given = i.settle && !('to' in i.settle) ? i.settle : undefined
    const payee = given?.chain === 'stellar' ? await stellarRecipient(ctx, given) : undefined
    const dest = given && !payee ? await destination(ctx, given) : undefined
    // Priced first: an amount or a route that could not be delivered is refused before the user is shown a bank account.
    if (dest) await settleQuote(ctx, dest, i.amountNgn)
    const row = await openOrder(ctx, { linqRef: cust.linq_ref, amountNgn: i.amountNgn, deliverTo: mine.account, dest, payee, settleChoice: given ? 'address' : 'app', appId: app.id, appCustomerRef: i.customerRef, metadata: i.metadata, idempotencyKey: i.idempotencyKey })
    await meter(ctx, app.id, 'naira_order', Number(row.amount_usdc))
    return (res.status(201), { order: (await appOrders(ctx, [row]))[0], replayed: false })
  }

  async getNairaOrdersById(id: string, devApp: DevApp) {
    const ctx = this.ctx
    const app = devApp
    const { rows } = await ctx.db.query('select * from onramp_orders where id = $1 and app_id = $2', [id, app.id])
    if (!rows[0]) throw notFound('No such order for this app.')
    const { onrampOff, refresh } = await import('./stellar/onramp')
    const o = onrampOff(ctx) ? rows[0] : await refresh(ctx, rows[0]).catch(() => rows[0])
    await meter(ctx, app.id, 'read')
    return { order: (await appOrders(ctx, [o]))[0] }
  }

  async getNairaOrders(devApp: DevApp, query: Reader) {
    const ctx = this.ctx
    const q = query(pageField(50))
    const { rows, before } = await pageOf(ctx, 'onramp_orders', devApp.id, q)
    return { items: await appOrders(ctx, rows), before }
  }

  async getNairaBanks() {
    const ctx = this.ctx
    const { payoutsOn } = helpers(ctx)
    await payoutsOn()
    const { nairaBanks } = await import('./stellar/cashout')
    return { items: await nairaBanks(ctx) }
  }

  async postNairaVerifyBank(devApp: DevApp, body: Reader) {
    const ctx = this.ctx
    const { payoutsOn, bankFields } = helpers(ctx)
    const app = devApp
    await payoutsOn()
    await rateLimit(ctx.redis, `cvb:${app.id}`, 600, 3600)
    const i = body(z.object(bankFields))
    const { verifyBank } = await import('./stellar/cashout')
    await meter(ctx, app.id, 'read')
    return { accountName: await verifyBank(ctx, i.bankCode, i.accountNumber) }
  }

  async postNairaPayouts(devApp: DevApp, body: Reader, res: Response) {
    const ctx = this.ctx
    const { customerRefField, payoutsOn, bankFields } = helpers(ctx)
    const app = devApp
    await payoutsOn()
    const i = body(z.object({
        ...bankFields,
        // One of the two: naira to pay, funded with USDC on Stellar, or a coin to cash out, from any network Klyro can swap from.
        amountNgn: z.number().min(100).max(ctx.cfg.LINQ_MAX_NGN).optional(),
        from: payFrom.optional(),
        idempotencyKey: z.string().trim().min(8).max(100),
        customerRef: customerRefField.optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    if ((i.amountNgn === undefined) === (i.from === undefined)) throw bad('Send either amountNgn (you fund it with USDC on Stellar) or from (the coin to cash out), not both.')
    const { appPayout, openPayout, cashoutFee } = await import('./stellar/cashout')
    const any = await import('./stellar/cashout-any')
    const { depositAccount } = await import('./stellar/deposits')
    const kp = depositAccount(ctx)
    const swapped = !!i.from && !isStellarUsdc(i.from)
    if (!kp && !swapped) throw unavailable('Payouts are not set up on this deployment yet.', 'payouts_unavailable')
    // The app pays Klyro's deposit account (the amount plus Klyro's fee) with this payout's memo,
    // or the same as one M address. Klyro forwards the amount to the payout provider.
    const deposit = (o: Record<string, any>) => ({
      chain: 'stellar',
      address: kp!.publicKey(),
      memo: String(o.deposit_memo),
      muxed: muxed(kp!.publicKey(), String(o.deposit_memo)),
      asset: 'USDC',
      amount: fromUnits(toUnits(o.amount_usdc) + (o.fee_usdc ? toUnits(o.fee_usdc) : 0n)),
      payoutUsdc: o.amount_usdc,
      klyroFeeUsdc: o.fee_usdc ?? '0',
      expiresAt: o.deadline,
    })
    const prior = (await ctx.db.query('select * from cashout_orders where app_id = $1 and idempotency_key = $2', [app.id, i.idempotencyKey])).rows[0]
    if (prior) refuseExpired(prior as { id: string; status: string })
    if (prior) return ({ payout: appPayout(prior), deposit: prior.bridge_in_id ? await any.depositOf(ctx, prior) : deposit(prior), replayed: true })
    if (i.metadata && JSON.stringify(i.metadata).length > 2000) throw bad('metadata is limited to 2,000 characters.')
    await rateLimit(ctx.redis, `cpo:${app.id}`, 600, 3600)
    const refundTo = (await ctx.db.query('select coalesce(settlement_address, owner) as s from dev_apps where id = $1', [app.id])).rows[0].s as string
    if (i.from && swapped) {
      if (!i.from.refundTo) throw bad('from.refundTo is needed: an address on that network, where the coin goes back if it cannot be swapped.')
      const r = await any.openAny(ctx, { bankCode: i.bankCode, accountNumber: i.accountNumber, owner: refundTo, from: { ...i.from, refundTo: i.from.refundTo }, leastFee: 0, app: { id: app.id, customerRef: i.customerRef, metadata: i.metadata, idempotencyKey: i.idempotencyKey } })
      await meter(ctx, app.id, 'naira_payout', Number(r.order.amount_usdc))
      return (res.status(201), { payout: appPayout(r.order), deposit: r.deposit, replayed: false })
    }
    const amountNgn = i.amountNgn ?? Number((await stellarUsdc(ctx, i.from!.amount)).expectedNgn)
    const opened = await openPayout(ctx, { bankCode: i.bankCode, accountNumber: i.accountNumber, amountNgn, owner: refundTo, appId: app.id, appCustomerRef: i.customerRef, metadata: i.metadata, idempotencyKey: i.idempotencyKey })
    const row = (await ctx.db.query(`update cashout_orders set fee_usdc = $2, deposit_memo = nextval('order_deposit_memo_seq') where id = $1 returning *`, [opened.id, cashoutFee(ctx, opened.amount_usdc)])).rows[0]
    await meter(ctx, app.id, 'naira_payout', Number(row.amount_usdc))
    return (res.status(201), { payout: appPayout(row), deposit: deposit(row), replayed: false })
  }

  /** The networks and coins a payout can be paid with (`from`). */
  async getNairaPayoutNetworks() {
    await helpers(this.ctx).payoutsOn()
    return { items: await (await import('./stellar/cashout-any')).cashoutCoins(this.ctx) }
  }

  /** What cashing out a coin would pay into a bank. Nothing is opened. */
  async postNairaPayoutQuote(devApp: DevApp, body: Reader) {
    const ctx = this.ctx
    await helpers(ctx).payoutsOn()
    await rateLimit(ctx.redis, `cpq:${devApp.id}`, 1200, 3600)
    const { from } = body(z.object({ from: payFrom }))
    if (isStellarUsdc(from)) return { quote: await stellarUsdc(ctx, from.amount) }
    if (!from.refundTo) throw bad('from.refundTo is needed: an address on that network, where the coin goes back if it cannot be swapped.')
    const owner = (await ctx.db.query('select coalesce(settlement_address, owner) as s from dev_apps where id = $1', [devApp.id])).rows[0].s as string
    return { quote: await (await import('./stellar/cashout-any')).quoteAny(ctx, owner, { ...from, refundTo: from.refundTo }, 0) }
  }

  /** Calls off a payout paid with a coin that was not sent. One funded with USDC on Stellar lapses by itself in 10 minutes. */
  async postNairaPayoutsCancel(id: string, devApp: DevApp) {
    const ctx = this.ctx
    const o = (await ctx.db.query('select * from cashout_orders where id = $1 and app_id = $2', [id, devApp.id])).rows[0]
    if (!o) throw notFound('No such payout for this app.')
    if (!o.bridge_in_id) throw new ApiError(409, 'not_cancellable', 'A payout funded with USDC on Stellar cannot be cancelled. If you do not fund it, it expires within 10 minutes and costs nothing.')
    const { appPayout } = await import('./stellar/cashout')
    return { payout: appPayout(await (await import('./stellar/cashout-any')).cancelAny(ctx, o)) }
  }

  /** Pays a Klyro user (by wallet address or username): the app funds Klyro's deposit account, Klyro delivers. */
  async postKlyroPayouts(devApp: DevApp, body: Reader, res: Response) {
    const ctx = this.ctx
    const n = stellarNet(ctx)
    const { depositAccount } = await import('./stellar/deposits')
    const kp = depositAccount(ctx)
    if (!n || !kp) throw unavailable('Payouts to Klyro users are not set up on this deployment yet.', 'payouts_unavailable')
    const i = body(
      z.object({
        to: z.string().trim().min(3).max(69),
        asset: z.enum(['USDC', 'XLM']),
        amount: amountField,
        idempotencyKey: z.string().trim().min(8).max(100),
        customerRef: z.string().regex(/^[\w.:@-]{1,64}$/).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    const { findKlyroWallet, payoutDeposit, publicPayout, PAYOUT_HOURS } = await import('./stellar/klyro-payouts')
    const prior = (await ctx.db.query('select * from klyro_payouts where app_id = $1 and idempotency_key = $2', [devApp.id, i.idempotencyKey])).rows[0]
    if (prior) return { payout: publicPayout(prior), deposit: payoutDeposit(kp, prior), replayed: true }
    if (i.metadata && JSON.stringify(i.metadata).length > 2000) throw bad('metadata is limited to 2,000 characters.')
    if (toUnits(i.amount) <= 0n) throw bad('amount must be more than 0.')
    await rateLimit(ctx.redis, `kpo:${devApp.id}`, 600, 3600)
    const w = await findKlyroWallet(ctx, n.name, i.to)
    if (!w) throw new ApiError(404, 'not_klyro', 'That is not a Klyro wallet or username. Check it with GET /v1/connect/accounts/:address first.')
    const id = `kpo_${randomToken(9)}`
    const { rows } = await ctx.db.query(
      `insert into klyro_payouts (id, app_id, network, to_address, username, asset, amount, idempotency_key, customer_ref, metadata, expires_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now() + make_interval(hours => $11)) on conflict (app_id, idempotency_key) do nothing returning *`,
      [id, devApp.id, n.name, w.address, w.username, i.asset, i.amount, i.idempotencyKey, i.customerRef ?? null, i.metadata === undefined ? null : JSON.stringify(i.metadata), PAYOUT_HOURS],
    )
    // Raced with the same key: return the one that won.
    const row = rows[0] ?? (await ctx.db.query('select * from klyro_payouts where app_id = $1 and idempotency_key = $2', [devApp.id, i.idempotencyKey])).rows[0]
    // Charged once: a request that lost the race to the same idempotency key is a repeat, not a new payout.
    if (rows[0]) await meter(ctx, devApp.id, 'klyro_payout')
    return (res.status(rows[0] ? 201 : 200), { payout: publicPayout(row), deposit: payoutDeposit(kp, row), replayed: !rows[0] })
  }

  /**
   * Refunds a paid request to whoever paid it: a Klyro payout to the payer's wallet, funded by the app
   * like any payout. Up to what was paid, in parts if wanted. Klyro's fee isn't returned.
   */
  async postPaymentRequestsRefunds(id: string, devApp: DevApp, body: Reader, res: Response) {
    const ctx = this.ctx
    const n = stellarNet(ctx)
    const { depositAccount } = await import('./stellar/deposits')
    const kp = depositAccount(ctx)
    if (!n || !kp) throw unavailable('Refunds are not set up on this deployment yet.', 'payouts_unavailable')
    const i = body(z.object({ amount: amountField.optional(), idempotencyKey: z.string().trim().min(8).max(100), metadata: z.record(z.string(), z.unknown()).optional() }))
    const { payoutDeposit, publicPayout, PAYOUT_HOURS } = await import('./stellar/klyro-payouts')
    const prior = (await ctx.db.query('select * from klyro_payouts where app_id = $1 and idempotency_key = $2', [devApp.id, i.idempotencyKey])).rows[0]
    if (prior) {
      if (prior.request_id !== id) throw bad('That idempotencyKey was used for something else.', 'idempotency_conflict')
      return { refund: publicPayout(prior), deposit: payoutDeposit(kp, prior), replayed: true }
    }
    const p = (await ctx.db.query('select * from payment_requests where id = $1 and app_id = $2', [id, devApp.id])).rows[0]
    if (!p) throw notFound('No such payment request for this app.')
    if (!p.paid_tx || !p.paid_by || !['paid', 'refunded'].includes(p.status)) throw bad('Only a paid request can be refunded.', 'not_paid')
    // What's left to refund: paid, less refunds delivered or still waiting for their deposit.
    const open = (await ctx.db.query(`select coalesce(sum(amount::numeric), 0)::text as s from klyro_payouts where request_id = $1 and status in ('awaiting_deposit', 'delivering', 'delivered')`, [id])).rows[0].s as string
    const left = toUnits(p.paid_amount ?? p.amount) - toUnits(open)
    const amount = i.amount ?? (left > 0n ? fromUnits(left) : '0')
    if (toUnits(amount) <= 0n || toUnits(amount) > left) throw bad(`At most ${fromUnits(left > 0n ? left : 0n)} ${p.asset} can still be refunded on this request.`, 'refund_too_large')
    if (i.metadata && JSON.stringify(i.metadata).length > 2000) throw bad('metadata is limited to 2,000 characters.')
    const { rows } = await ctx.db.query(
      `insert into klyro_payouts (id, app_id, network, to_address, asset, amount, idempotency_key, metadata, request_id, expires_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() + make_interval(hours => $10)) returning *`,
      [`rfd_${randomToken(9)}`, devApp.id, n.name, p.paid_by, p.asset, amount, i.idempotencyKey, i.metadata === undefined ? null : JSON.stringify(i.metadata), id, PAYOUT_HOURS],
    )
    await meter(ctx, devApp.id, 'refund')
    res.status(201)
    return { refund: publicPayout(rows[0]), deposit: payoutDeposit(kp, rows[0]), replayed: false }
  }

  async getPaymentRequestsRefunds(id: string, devApp: DevApp) {
    const ctx = this.ctx
    const { publicPayout } = await import('./stellar/klyro-payouts')
    const { rows } = await ctx.db.query('select * from klyro_payouts where request_id = $1 and app_id = $2 order by created_at', [id, devApp.id])
    await meter(ctx, devApp.id, 'read')
    return { items: rows.map(publicPayout) }
  }

  /** A user's cash-out this app opened with cashOut(): its status, without the bank account's name or number. */
  async getCashoutsById(id: string, devApp: DevApp) {
    const ctx = this.ctx
    const { viaAppCashout } = await import('./stellar/cashout')
    const o = (await ctx.db.query('select * from cashout_orders where id = $1 and via_app_id = $2', [id, devApp.id])).rows[0]
    if (!o) throw notFound('No cash-out opened by this app with that id.')
    await meter(ctx, devApp.id, 'read')
    return { cashout: viaAppCashout(o) }
  }

  async getKlyroPayoutsById(id: string, devApp: DevApp) {
    const ctx = this.ctx
    const { publicPayout, payoutDeposit } = await import('./stellar/klyro-payouts')
    const { depositAccount } = await import('./stellar/deposits')
    const o = (await ctx.db.query('select * from klyro_payouts where id = $1 and app_id = $2', [id, devApp.id])).rows[0]
    if (!o) throw notFound('No such payout.')
    await meter(ctx, devApp.id, 'read')
    const kp = depositAccount(ctx)
    return { payout: publicPayout(o), deposit: o.status === 'awaiting_deposit' && kp ? payoutDeposit(kp, o) : null }
  }

  async getKlyroPayouts(devApp: DevApp, query: Reader) {
    const ctx = this.ctx
    const q = query(pageField(50))
    const { publicPayout } = await import('./stellar/klyro-payouts')
    const { rows, before } = await pageOf(ctx, 'klyro_payouts', devApp.id, q)
    await meter(ctx, devApp.id, 'read')
    return { items: rows.map(publicPayout), before }
  }

  /**
   * Is this address (or username) a Klyro wallet, and can it receive USDC and XLM? Klyro wallets are
   * contract accounts: they hold any Stellar token through its contract, with no trustline. For other
   * G addresses Klyro asks the network (an account must exist, and hold a USDC trustline for USDC).
   */
  async getAccountsByAddress(address: string, devApp: DevApp) {
    const ctx = this.ctx
    const n = stellarNet(ctx)
    if (!n) throw unavailable('Stellar is not enabled on this deployment.')
    const { findKlyroWallet } = await import('./stellar/klyro-payouts')
    const who = address.trim()
    const base = /^M[A-Z2-7]{68}$/.test(who) ? baseAccount(who) : who
    await meter(ctx, devApp.id, 'read')
    const w = await findKlyroWallet(ctx, n.name, base)
    if (w) return { address: w.address, isKlyro: true, username: w.username, canReceive: { USDC: true, XLM: true } }
    if (/^G[A-Z2-7]{55}$/.test(base)) {
      const { HORIZON } = await import('./stellar/cashout')
      const r = await ctx.fetch(`${HORIZON[n.name]}/accounts/${base}`, { signal: AbortSignal.timeout(10_000) }).catch(() => null)
      if (r?.status === 404) return { address: base, isKlyro: false, username: null, canReceive: { USDC: false, XLM: false }, note: 'This account does not exist on Stellar yet. A payment of at least 1 XLM (create_account) would create it.' }
      if (!r?.ok) throw unavailable('Could not reach the Stellar network to check this account. Try again.')
      const acct = (await r.json()) as { balances?: { asset_type: string; asset_code?: string; asset_issuer?: string; is_authorized?: boolean }[] }
      const usdc = (acct.balances ?? []).some((b) => b.asset_code === 'USDC' && b.asset_issuer === n.usdcIssuer && b.is_authorized !== false)
      return { address: base, isKlyro: false, username: null, canReceive: { USDC: usdc, XLM: true } }
    }
    if (/^C[A-Z2-7]{55}$/.test(base)) return { address: base, isKlyro: false, username: null, canReceive: { USDC: null, XLM: null }, note: 'A contract that is not a Klyro wallet. Token contracts can pay it, but Klyro cannot tell whether it can use the funds.' }
    throw notFound('No Klyro wallet with that username, and it is not a Stellar address.')
  }

  async getNairaPayoutsById(id: string, devApp: DevApp) {
    const ctx = this.ctx
    const app = devApp
    const { rows } = await ctx.db.query('select * from cashout_orders where id = $1 and app_id = $2', [id, app.id])
    if (!rows[0]) throw notFound('No such payout for this app.')
    const { appPayout, cashoutOff, refresh } = await import('./stellar/cashout')
    const o = cashoutOff(ctx) ? rows[0] : await refresh(ctx, rows[0]).catch(() => rows[0])
    await meter(ctx, app.id, 'read')
    return { payout: appPayout(o) }
  }

  async getNairaPayouts(devApp: DevApp, query: Reader) {
    const ctx = this.ctx
    const q = query(pageField(50))
    const { rows, before } = await pageOf(ctx, 'cashout_orders', devApp.id, q)
    const { appPayout } = await import('./stellar/cashout')
    return { items: rows.map(appPayout), before }
  }

  /** Checks a message an account signed for this app in the popup. */
  async postVerifyMessage(devApp: DevApp, body: Reader) {
    const ctx = this.ctx
    const app = devApp
    const n = stellarNet(ctx)
    if (!n) throw new ApiError(503, 'not_configured', 'Stellar is not enabled.')
    const i = body(z.object({ address: stellarAddress, message: z.string().min(1).max(2000), publicKey: z.string().min(40).max(100), assertion: z.object({ credentialId: z.string().max(1024), authenticatorData: b64Field, clientDataJSON: b64Field, signature: b64Field }) }))
    await meter(ctx, app.id, 'verify')
    const key = uncompressed(decodeB64(i.publicKey))
    const v = verifyAssertion(
      { credentialId: i.assertion.credentialId, authenticatorData: decodeB64(i.assertion.authenticatorData), clientDataJSON: decodeB64(i.assertion.clientDataJSON), signature: decodeB64(i.assertion.signature) },
      { publicKey: key, challenge: messageChallenge(app.id, i.message), origins: ctx.cfg.webauthnOrigins, rpId: ctx.cfg.WEBAUTHN_RP_ID, storedSignCount: 0 },
    )
    if (!v.ok) return ({ valid: false, reason: v.reason })
    const s = await readAccount(n, i.address)
    const onAccount = s.passkeys.includes(Buffer.from(key).toString('base64'))
    return { valid: onAccount, reason: onAccount ? undefined : 'That passkey is not on this account.' }
  }

  getMessageChallenge(query: Reader) {

    const q = query(z.object({ app: z.string().max(40), message: z.string().min(1).max(2000) }))
    return { challenge: b64url(messageChallenge(q.app, q.message)) }
  }
}

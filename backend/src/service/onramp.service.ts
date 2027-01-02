/** Buying USDC with naira: identity check and orders. The order lifecycle is in stellar/onramp.ts. */
import { Injectable } from '@nestjs/common'
import { InjectCtx } from '../configuration/ctx'
import type { Reader } from '../decorators/params.decorator'
import { z } from 'zod'
import type { Ctx } from '../configuration/context'
import { ApiError, notFound, unavailable } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import { stellarNet } from './stellar/net'
import { customerRef, onrampOff, onrampRateShown, openOrder, publicOrder, refresh, verifyPerson } from './stellar/onramp'
import { event } from './stellar/events'
import { hash } from './stellar/kyc'
import { banks, verifyBank } from './stellar/cashout'
import { namesMatch } from './stellar/names'
import { screenPerson } from './aml/screen'

/** True when someone born on `ymd` (YYYY-MM-DD) is 18 or older today. */
const isAdult = (ymd: string) => {
  const d = new Date()
  const adultMax = `${d.getFullYear() - 18}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return !Number.isNaN(Date.parse(ymd)) && ymd >= '1900-01-01' && ymd <= adultMax
}

/** Helpers shared by this service's routes. */
const helpers = (ctx: Ctx) => {
  const record = (address: string, title: string, detail: unknown) => event(ctx, { address, kind: 'onramp', title, detail })

  const on = () => {
    const why = onrampOff(ctx)
    if (why) throw unavailable(why, 'onramp_off')
  }
  return { record, on }
}

@Injectable()
export class OnrampService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  async getOnrampOptions() {
    const ctx = this.ctx
    const why = onrampOff(ctx)
    if (why) return ({ enabled: false, reason: why, rate: null, feeBps: ctx.cfg.STELLAR_ONRAMP_FEE_BPS, minNgn: ctx.cfg.LINQ_ONRAMP_MIN_NGN, maxNgn: ctx.cfg.LINQ_ONRAMP_MAX_NGN })
    const rate = await onrampRateShown(ctx).catch(() => null)
    // What the naira partner adds to the transfer, so the whole amount is shown before an order is opened.
    return { enabled: true, rate, partnerFee: { ngn: ctx.cfg.LINQ_ONRAMP_FEE_NGN, bps: ctx.cfg.LINQ_ONRAMP_FEE_BPS }, feeBps: ctx.cfg.STELLAR_ONRAMP_FEE_BPS, minNgn: ctx.cfg.LINQ_ONRAMP_MIN_NGN, maxNgn: ctx.cfg.LINQ_ONRAMP_MAX_NGN }
  }

  async getAccountsByAddressOnrampCustomer(wallet: string) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query('select first_name, last_name, email, phone, verified_at, bank_name, account_last4, bank_account_name, name_match from linq_customers where address = $1', [wallet])
    const x = rows[0]
    return {
      customer: x
        ? { firstName: x.first_name, lastName: x.last_name, email: x.email, phone: x.phone, verified: !!x.verified_at, bankName: x.bank_name, accountLast4: x.account_last4, bankAccountName: x.bank_account_name, nameMatches: x.name_match !== false }
        : null,
    }
  }

  async postAccountsByAddressOnrampCustomer(wallet: string, body: Reader) {
    const ctx = this.ctx
    const { record, on } = helpers(ctx)
    const address = wallet
    on()
    await rateLimit(ctx.redis, `onramp:kyc:${address}`, 5, 3600)
    const i = body(z.object({
        firstName: z.string().trim().min(1).max(60),
        lastName: z.string().trim().min(1).max(60),
        email: z.string().trim().email().max(120),
        // 0801 234 5678, +234 801 234 5678 and 2348012345678 all become 08012345678.
        phone: z.string().transform((v) => { const d = v.replace(/\D/g, ''); return d.startsWith('234') && d.length === 13 ? `0${d.slice(3)}` : d }).pipe(z.string().regex(/^0[789][01]\d{8}$/, 'Use a Nigerian mobile number, e.g. 08012345678.')),
        nin: z.string().regex(/^\d{11}$/, 'A NIN is 11 digits.'),
        // Checked here (18 or older) and not stored.
        birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter your date of birth.').refine((v) => isAdult(v), 'You must be 18 or older.'),
        // An account in the buyer's own name: its holder's name is checked against the name given.
        bankCode: z.string().regex(/^\d{3,6}$/, 'Choose a bank from the list.'),
        accountNumber: z.string().regex(/^\d{10}$/, 'Account numbers are 10 digits.'),
      }),
    )
    // One NIN verifies one Klyro account: refuse before Linq sees it if another account holds it.
    const ninHash = hash(ctx, 'nin', i.nin)
    const taken = (await ctx.db.query('select 1 from kyc where nin_hash = $1 and address <> $2', [ninHash, address])).rowCount
    if (taken) throw new ApiError(409, 'kyc_in_use', 'That NIN already verifies another Klyro account.')
    const bank = (await banks(ctx)).find((b) => b.code === i.bankCode)
    if (!bank) throw new ApiError(400, 'bad_request', 'Choose a bank from the list.')
    const bankAccountName = await verifyBank(ctx, i.bankCode, i.accountNumber)
    // A name that differs from the bank's does not block the purchase: it flags the customer for review.
    const match = namesMatch(`${i.firstName} ${i.lastName}`, bankAccountName)
    // Keep the customer Linq already knows: a wallet moved from an older address carries that address's ref.
    const ref = (await ctx.db.query('select customer_ref from linq_customers where address = $1', [address])).rows[0]?.customer_ref ?? customerRef(address)
    await ctx.db.query(
      `insert into linq_customers (address, customer_ref, first_name, last_name, email, phone, bank_name, account_last4, bank_account_name, name_match, flagged_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, case when $10 then null else now() end)
       on conflict (address) do update set first_name = $3, last_name = $4, email = $5, phone = $6, bank_name = $7, account_last4 = $8, bank_account_name = $9,
         name_match = $10, flagged_at = case when $10 then null else coalesce(linq_customers.flagged_at, now()) end, updated_at = now()`,
      [address, ref, i.firstName, i.lastName, i.email, i.phone, bank.name, i.accountNumber.slice(-4), bankAccountName, match],
    )
    await screenPerson(ctx, { address, ninHash, names: [`${i.firstName} ${i.lastName}`, bankAccountName], birthYear: Number(i.birthDate.slice(0, 4)) })
    // Verified before in a Connect app: the wallet takes over the same Linq customer.
    const linqRef = await verifyPerson(ctx, ref, i, i.nin)
    if (linqRef !== ref && (await ctx.db.query('select 1 from linq_customers where customer_ref = $1 and address <> $2', [linqRef, address])).rowCount) throw new ApiError(409, 'kyc_in_use', 'That NIN already verifies another Klyro account.')
    await ctx.db.query('update linq_customers set customer_ref = $2, verified_at = now(), updated_at = now() where address = $1', [address, linqRef])
    // Remember the NIN's hash so it cannot verify another wallet.
    try {
      await ctx.db.query(
        `insert into kyc (address, first_name, last_name, nin_hash, nin_last4, nin_at) values ($1, $2, $3, $4, $5, now())
         on conflict (address) do update set first_name = coalesce(kyc.first_name, excluded.first_name), last_name = coalesce(kyc.last_name, excluded.last_name),
           nin_hash = coalesce(kyc.nin_hash, excluded.nin_hash), nin_last4 = coalesce(kyc.nin_last4, excluded.nin_last4), nin_at = coalesce(kyc.nin_at, now()), updated_at = now()`,
        [address, i.firstName, i.lastName, ninHash, i.nin.slice(-4)],
      )
    } catch (e) {
      // Another account took this NIN between the check and now: Linq already verified this one.
      if ((e as { code?: string }).code !== '23505') throw e
    }
    await record(address, match ? 'NIN verified with Linq' : 'NIN verified with Linq; name differs from the bank, flagged for review', {})
    return { verified: true, nameMatches: match, bankAccountName }
  }

  async postAccountsByAddressOnramp(wallet: string, body: Reader) {
    const ctx = this.ctx
    const { record, on } = helpers(ctx)
    const address = wallet
    on()
    const n = stellarNet(ctx)!
    await rateLimit(ctx.redis, `onramp:q:${address}`, 10, 3600)
    const i = body(z.object({ amountNgn: z.number().min(ctx.cfg.LINQ_ONRAMP_MIN_NGN).max(ctx.cfg.LINQ_ONRAMP_MAX_NGN) }))
    const cust = (await ctx.db.query('select customer_ref, verified_at from linq_customers where address = $1', [address])).rows[0]
    if (!cust?.verified_at) throw new ApiError(400, 'customer_not_verified', 'Verify your NIN before buying with naira.')
    void n
    const row = await openOrder(ctx, { linqRef: cust.customer_ref, amountNgn: i.amountNgn, deliverTo: address })
    await record(address, `Buying ${row.deliver_usdc} USDC with ₦${row.amount_ngn}`, { orderId: row.id })
    return { order: publicOrder(row) }
  }

  async getAccountsByAddressOnramp(wallet: string) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query('select * from onramp_orders where address = $1 and app_id is null order by created_at desc limit 50', [wallet])
    return { items: rows.map(publicOrder) }
  }

  async getAccountsByAddressOnrampById(id: string, wallet: string) {
    const ctx = this.ctx
    const { rows } = await ctx.db.query('select * from onramp_orders where id = $1 and address = $2 and app_id is null', [id, wallet])
    if (!rows[0]) throw notFound()
    const o = onrampOff(ctx) ? rows[0] : await refresh(ctx, rows[0]).catch(() => rows[0])
    return { order: publicOrder(o) }
  }
}

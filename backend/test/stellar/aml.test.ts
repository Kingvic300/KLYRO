/** Sanctions checks, compliance alerts only some staff may read, and the record kept after an account closes. */
import { Keypair } from '@stellar/stellar-sdk'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../../src/app'
import type { Ctx } from '../../src/configuration/context'
import { tx } from '../../src/data/db'
import { mails } from '../../src/service/email/messages'
import { createStaffSession } from '../../src/service/admin/admin'
import { PERMISSIONS, ROLES, allowed } from '../../src/service/admin/roles'
import { AmlService } from '../../src/service/aml.service'
import { eraseOldRecords, keepIdentity } from '../../src/service/aml/closed'
import { listed, parseUn, paste, refreshLists } from '../../src/service/aml/lists'
import { monitorTick, sanctionsTick } from '../../src/service/aml/monitor'
import { compare, findHits, words, type Listed } from '../../src/service/aml/names'
import { screenPayout } from '../../src/service/aml/screen'
import { OnrampService } from '../../src/service/onramp.service'
import { quotePayout } from '../../src/service/stellar/cashout'
import { openOrder } from '../../src/service/stellar/onramp'
import { closeCtx, testCtx } from '../helpers'

const UN = `<CONSOLIDATED_LIST><INDIVIDUALS>
  <INDIVIDUAL><DATAID>1</DATAID><FIRST_NAME>ZORAN</FIRST_NAME><SECOND_NAME>QUILLFEATHER</SECOND_NAME><THIRD_NAME>BRAMBLE</THIRD_NAME>
    <INDIVIDUAL_ALIAS><QUALITY>Good</QUALITY><ALIAS_NAME>Zoran O&apos;Quill; Zed Bramble</ALIAS_NAME></INDIVIDUAL_ALIAS>
    <INDIVIDUAL_ALIAS><QUALITY>Low</QUALITY><ALIAS_NAME>Silent Heron</ALIAS_NAME></INDIVIDUAL_ALIAS>
    <INDIVIDUAL_ALIAS><QUALITY /><ALIAS_NAME /></INDIVIDUAL_ALIAS>
    <INDIVIDUAL_DATE_OF_BIRTH><TYPE_OF_DATE>EXACT</TYPE_OF_DATE><DATE>1970-02-03</DATE></INDIVIDUAL_DATE_OF_BIRTH></INDIVIDUAL>
  <INDIVIDUAL><DATAID>2</DATAID><FIRST_NAME>MOHAMED</FIRST_NAME><SECOND_NAME>YUSUF</SECOND_NAME></INDIVIDUAL>
  </INDIVIDUALS><ENTITIES><ENTITY><DATAID>3</DATAID><FIRST_NAME>GREYMARSH RELIEF &amp; TRADING CO.</FIRST_NAME><ENTITY_ALIAS><QUALITY>a.k.a.</QUALITY><ALIAS_NAME>GRT</ALIAS_NAME></ENTITY_ALIAS></ENTITY></ENTITIES></CONSOLIDATED_LIST>`
const un = () => parseUn(UN).map((e): Listed => ({ ...e, list: 'un' }))

describe('names', () => {
  it('reads the UN file: names, every alias, weak ones and birth years', () => {
    const [a, b, c] = un()
    expect(a).toMatchObject({ ref: '1', kind: 'person', name: 'ZORAN QUILLFEATHER BRAMBLE', born: [1970] })
    expect(a!.names).toEqual([{ name: 'ZORAN QUILLFEATHER BRAMBLE' }, { name: "Zoran O'Quill", low: false }, { name: 'Zed Bramble', low: false }, { name: 'Silent Heron', low: true }])
    expect(b!.born).toEqual([])
    expect(c).toMatchObject({ kind: 'entity', name: 'GREYMARSH RELIEF & TRADING CO.' })
  })
  it('sees through order, spelling, titles and accents', () => {
    expect(words('Alhaji Abd al-Rahman MOHAMMED')).toEqual(['abdulrahman', 'muhammad'])
    for (const n of ['Bramble Zoran Quillfeather', 'Mr Zoran Quilfeather Bramble', 'Zörán Quillfeather Bramble', 'GREYMARSH RELIEF AND TRADING LTD']) expect(findHits(un(), n)[0]?.strong, n).toBe(true)
  })
  it('does not refuse people over a common name, a weak alias or a different birth year', () => {
    expect(compare(words('Mohammed Yusuf'), words('Muhammad Yousef'))).toBe('weak')
    expect(findHits(un(), 'Silent Heron')).toMatchObject([{ strong: false }])
    expect(findHits(un(), 'Zoran Quillfeather Bramble', 1999)).toMatchObject([{ strong: false, bornDiffers: true }])
    expect(findHits(un(), 'Zoran Quillfeather Bramble', 1971)).toMatchObject([{ strong: true }])
    expect(findHits(un(), 'Ada Obi')).toEqual([])
  })
})

describe('with a database', () => {
  const ME = 'CAMLTESTWALLET1'
  const net = { un: UN as string | null, ng: true, holder: 'ADA OBI', linq: [] as string[] }
  let ctx: Ctx
  const fake = (async (url: string) => {
    const u = new URL(String(url))
    if (u.host === 'un.test') return net.un ? new Response(net.un) : new Response('down', { status: 503 })
    if (u.host === 'ng.test') {
      if (!net.ng) throw new Error('timed out')
      if (u.pathname.endsWith('/register')) return Response.json({ pages: 1, rows: [{ key: 'k1' }] })
      return Response.json({ records: [{ id: 9, source: 'NG-NIGSAC', entryType: 'Individual', displayName: 'TARQUIN VELLACOTT', names: [{ fullNameRaw: 'TARQUIN VELLACOTT' }, { fullNameRaw: 'T. Nightjar Vellacott' }] }, { id: 10, source: 'UN', displayName: 'Somebody Else' }] })
    }
    net.linq.push(u.pathname)
    if (u.pathname === '/banks.json') return Response.json({ data: [{ name: 'GTBank', bank_code: '000013' }] })
    if (u.pathname === '/b2b/verifybank') return Response.json({ accountName: net.holder })
    if (u.pathname === '/b2b/rate') return Response.json({ rate: 1500 })
    if (u.pathname === '/b2b/customers') return Response.json({ customerRef: 'x', verified: false })
    if (u.pathname === '/b2b/customers/kyc') return Response.json({ verified: true })
    return Response.json({}, { status: 500 })
  }) as typeof fetch
  const clean = async () => {
    await ctx.db.query(`delete from linq_identities where linq_ref in (select customer_ref from linq_customers where address like 'CAMLTEST%')`)
    for (const t of ['cashout_orders', 'onramp_orders', 'linq_customers', 'kyc', 'stellar_events', 'closed_accounts', 'stellar_emails']) await ctx.db.query(`delete from ${t} where address like 'CAMLTEST%'`)
    await ctx.db.query('delete from aml_alerts; delete from sanctions_entries; delete from sanctions_lists')
    await ctx.db.query(`delete from staff_emails where email like '%@aml.test'`)
    for (const f of await ctx.redis.keys('*CAMLTEST*')) await ctx.redis.del(f)
  }
  const payout = (over: Record<string, unknown> = {}) => quotePayout(ctx, { bankCode: '000013', accountNumber: '0123456789', amountNgn: 5000, owner: ME, ...over })
  const alerts = async () => (await ctx.db.query('select * from aml_alerts order by created_at')).rows
  const order = (n: number, o: { side?: 'in'; ngn: number; usdc?: number; address?: string; key?: string }) =>
    o.side === 'in'
      ? ctx.db.query(`insert into onramp_orders (id, address, network, customer_ref, linq_order_id, amount_usdc, fee_usdc, deliver_usdc, amount_ngn, rate, pay_bank, pay_account, pay_account_name, expires_at, status) values ($1,$2,'mainnet','c',$1,$3,'0',$3,$4,'1500','b','1','n',now(),'delivered')`, [`amlon${n}`, o.address ?? ME, String(o.usdc ?? 1), String(o.ngn)])
      : ctx.db.query(`insert into cashout_orders (id, address, network, amount_ngn, amount_usdc, rate, bank_code, bank_name, account_last4, account_name, pay_to, deadline, status, account_key) values ($1,$2,'mainnet',$3,$4,'1500','1','GTBank','6789','ADA OBI','G',now(),'success',$5)`, [`amlco${n}`, o.address ?? ME, String(o.ngn), String(o.usdc ?? 1), o.key ?? null])

  beforeAll(async () => {
    ctx = await testCtx(
      { STELLAR_NETWORK: 'mainnet', STELLAR_FACTORY_ID: 'CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ', STELLAR_PAYMASTER_SECRET: Keypair.random().secret(), LINQ_ENABLED: '1', LINQ_API_KEY: 'k', LINQ_API_URL: 'http://linq.test', LINQ_BANKS_URL: 'http://linq.test/banks.json', SANCTIONS_SCREENING: '1', SANCTIONS_UN_URL: 'http://un.test/list.xml', SANCTIONS_NG_URL: 'http://ng.test/api/v1', STAFF_EMAILS: 'boss@aml.test' },
      { fetch: fake },
    )
  })
  beforeEach(async () => {
    await clean()
    Object.assign(net, { un: UN, ng: true, holder: 'ADA OBI', linq: [] })
  })
  afterAll(async () => {
    await clean()
    await closeCtx(ctx)
  })

  it('loads both lists, and keeps the old one when a download is broken', async () => {
    expect(await refreshLists(ctx)).toEqual(['un', 'ng'])
    expect((await listed(ctx)).map((e) => e.name).sort()).toEqual(['GREYMARSH RELIEF & TRADING CO.', 'MOHAMED YUSUF', 'TARQUIN VELLACOTT', 'ZORAN QUILLFEATHER BRAMBLE'])
    expect(await refreshLists(ctx)).toEqual([]) // not due yet
    net.un = '<CONSOLIDATED_LIST></CONSOLIDATED_LIST>'
    net.ng = false
    expect(await refreshLists(ctx, true)).toEqual([])
    expect(await listed(ctx)).toHaveLength(4)
  })

  it('takes no naira order before the UN list has loaded', async () => {
    net.un = null
    await refreshLists(ctx)
    await expect(payout()).rejects.toMatchObject({ status: 503 })
  })

  it('refuses a payout to a listed name without saying why, until staff clear that account', async () => {
    await refreshLists(ctx)
    net.holder = 'QUILLFEATHER ZORAN BRAMBLE'
    const e = await payout().catch((x) => x)
    expect(e).toMatchObject({ status: 403, code: 'order_refused' })
    expect(e.message).not.toMatch(/sanction|list|match|review/i)
    expect((await ctx.db.query('select 1 from cashout_orders where address = $1', [ME])).rowCount).toBe(0)
    await payout().catch(() => {})
    const [a, ...more] = await alerts()
    expect(more).toEqual([]) // the same match is one alert
    expect(a).toMatchObject({ kind: 'sanctions_payee', blocks: true, status: 'open', address: ME })
    expect(JSON.stringify(a)).not.toContain('0123456789')
    await new AmlService(ctx).decide(a!.id, { status: 'cleared', note: 'Different person, born in Enugu.' }, 'boss@aml.test')
    expect(await payout()).toMatchObject({ account_name: net.holder, account_key: expect.stringMatching(/^[0-9a-f]{64}$/) })
    // Another account in that name is another person.
    await expect(payout({ accountNumber: '9999999999' })).rejects.toMatchObject({ code: 'order_refused' })
  })

  it('lets a partly matching name through, and tells staff', async () => {
    await refreshLists(ctx)
    net.holder = 'MOHAMMED YUSUF'
    expect(await payout()).toMatchObject({ account_name: 'MOHAMMED YUSUF' })
    expect(await alerts()).toMatchObject([{ blocks: false, status: 'open' }])
  })

  it('checks a person before their NIN goes anywhere, then refuses their purchases and cash-outs', async () => {
    await refreshLists(ctx)
    net.holder = 'VELLACOTT TARQUIN'
    const body = { firstName: 'Tarquin', lastName: 'Vellacott', email: 'tv@example.com', phone: '08012345678', nin: '71000000077', birthDate: '1990-01-01', bankCode: '000013', accountNumber: '0123456789' }
    const verify = () => new OnrampService(ctx).postAccountsByAddressOnrampCustomer(ME, ((s: any) => s.parse(body)) as never)
    await expect(verify()).rejects.toMatchObject({ code: 'order_refused' })
    expect(net.linq.filter((p) => p.startsWith('/b2b/customers'))).toEqual([])
    net.holder = 'ADA OBI'
    await expect(payout()).rejects.toMatchObject({ code: 'order_refused' })
    const ref = (await ctx.db.query('select customer_ref from linq_customers where address = $1', [ME])).rows[0].customer_ref
    await expect(openOrder(ctx, { linqRef: ref, amountNgn: 5000, deliverTo: ME })).rejects.toMatchObject({ code: 'order_refused' })
  })

  it('checks verified people again when a list changes', async () => {
    await ctx.db.query(`insert into linq_customers (address, customer_ref, first_name, last_name, email, phone, verified_at) values ($1,'aml_ref','Tarquin','Vellacott','t@example.com','08012345678',now())`, [ME])
    await sanctionsTick(ctx)
    expect(await alerts()).toMatchObject([{ kind: 'sanctions_customer', blocks: true, address: ME }])
  })

  it('takes Nigeria’s list from staff when its site is down', async () => {
    net.ng = false
    await refreshLists(ctx)
    await expect(paste(ctx, 'NG1 TARQUIN', 'boss@aml.test')).rejects.toMatchObject({ status: 400 })
    expect(await paste(ctx, 'NG1 | TARQUIN VELLACOTT | Nightjar Vellacott\nNG2 | Hollow Pine Group | | entity', 'boss@aml.test')).toBe(2)
    net.holder = 'NIGHTJAR VELLACOTT'
    await expect(screenPayout(ctx, { address: ME, bankCode: '1', accountNumber: '1', accountName: net.holder })).rejects.toMatchObject({ code: 'order_refused' })
  })

  it('opens one alert for each unusual pattern, and none for ordinary use', async () => {
    await refreshLists(ctx)
    await order(1, { ngn: 20_000, usdc: 13 })
    await monitorTick(ctx)
    expect(await alerts()).toEqual([])
    for (let i = 2; i < 5; i++) await order(i, { ngn: 490_000, usdc: 340 })
    await order(5, { side: 'in', ngn: 4_000_000, address: 'CAMLTESTWALLET2' })
    await order(6, { ngn: 3_500_000, address: 'CAMLTESTWALLET2', key: 'shared', usdc: 5 })
    await order(7, { ngn: 1000, address: 'CAMLTESTWALLET3', key: 'shared' })
    await order(8, { ngn: 1000, address: 'CAMLTESTWALLET4', key: 'shared' })
    await monitorTick(ctx)
    await monitorTick(ctx)
    const all = await alerts()
    expect(all.map((a) => [a.kind, a.address]).sort()).toEqual([['in_and_out', 'CAMLTESTWALLET2'], ['large_total', 'CAMLTESTWALLET2'], ['shared_account', null], ['split', ME], ['unidentified', ME]])
    expect(all.every((a) => !a.blocks && a.told_at)).toBe(true) // it watches; it never stops anyone
    const shared = await new AmlService(ctx).get(all.find((a) => a.kind === 'shared_account')!.id, 'boss@aml.test')
    expect(shared.cashouts).toHaveLength(3)
    const split = await new AmlService(ctx).get(all.find((a) => a.kind === 'split')!.id, 'boss@aml.test')
    expect(split.draft).toContain('NGN 490000')
  })

  it('says a list is missing only after trying to load it, and does not call that a suspicious payment', async () => {
    await ctx.db.query('delete from sanctions_lists')
    await monitorTick(ctx) // the first minute after a start: nothing has been tried
    expect(await alerts()).toEqual([])
    net.ng = false
    await refreshLists(ctx)
    await monitorTick(ctx)
    expect((await alerts()).map((a) => [a.kind, a.detail.list])).toEqual([['list_old', 'ng']])
    await ctx.db.query(`update sanctions_lists set loaded_at = now() - interval '4 days' where list = 'un'`)
    await monitorTick(ctx)
    expect((await alerts()).map((a) => a.detail.list).sort()).toEqual(['ng', 'un'])

    const text = (people: number, lists: number) => JSON.stringify(mails.amlForStaff('https://a.test', 'https://b.test', people, lists))
    expect(text(0, 1)).toContain('1 sanctions list did not update')
    expect(text(0, 1)).not.toMatch(/NFIU|suspicious|24 hours/)
    expect(text(2, 0)).toMatch(/2 compliance alerts[^]*24 hours/)
    expect(text(2, 0)).not.toContain('sanctions list')
    expect(text(1, 1)).toMatch(/24 hours[^]*Also, 1 sanctions list did not update/)
  })

  it('is closed to staff without the role, whatever the address looks like', async () => {
    for (const r of ROLES) expect(allowed(r, 'GET', '/v1/admin/aml/alerts')).toBe(['owner', 'compliance'].includes(r))
    expect(PERMISSIONS.compliance).not.toContain('money')
    await ctx.db.query(`insert into staff_emails (email, role) values ('see@aml.test','analyst'), ('law@aml.test','compliance')`)
    const signIn = async (email: string) => ({ authorization: `Bearer ${await createStaffSession(ctx, email)}` })
    const app = await createApp(ctx)
    const get = async (path: string, email: string) => (await app.request(path, { headers: await signIn(email) })).status
    expect(await get('/v1/admin/overview', 'see@aml.test')).toBe(200)
    for (const p of ['/v1/admin/aml/alerts', '/v1/admin/AML/alerts', '/v1/admin/aml/alerts/']) expect(await get(p, 'see@aml.test'), p).toBe(403)
    expect(await get('/v1/admin/aml/alerts', 'law@aml.test')).toBe(200)
    expect((await app.request('/v1/admin/aml/alerts')).status).toBe(401)
  })

  it('keeps the reasoning out of the audit log every role can read, and needs a reference to mark as reported', async () => {
    await refreshLists(ctx)
    net.holder = 'ZORAN QUILLFEATHER BRAMBLE'
    await payout().catch(() => {})
    const id = (await alerts())[0]!.id as string
    const svc = new AmlService(ctx)
    await expect(svc.decide(id, { status: 'reported', note: 'Filed with the NFIU today.' }, 'law@aml.test')).rejects.toMatchObject({ status: 400 })
    await svc.decide(id, { status: 'reported', note: 'Filed with the NFIU today.', reference: 'STR-1' }, 'law@aml.test')
    await expect(payout()).rejects.toMatchObject({ code: 'order_refused' }) // reported is not cleared
    const log = (await ctx.db.query('select * from audit_log where target = $1', [id])).rows
    expect(log.length).toBe(1)
    expect(JSON.stringify(log)).not.toMatch(/Filed|STR-1|QUILL/)
    await expect(ctx.db.query('delete from aml_notes where subject = $1', [id])).rejects.toThrow(/append-only/)
  })

  it('keeps a sealed identity record for five years after closing, then erases it', async () => {
    const close = (a: string) => tx(ctx.db, (c) => keepIdentity(ctx, c, a))
    expect(await close('CAMLTESTNOBODY')).toBe(false) // never used naira: nothing is kept
    await ctx.db.query(`insert into linq_customers (address, customer_ref, first_name, last_name, email, phone, verified_at) values ($1,'aml_ref','Ada','Obi','ada@example.com','08012345678',now())`, [ME])
    await ctx.db.query(`insert into kyc (address, first_name, last_name, nin_hash, nin_last4, nin_at) values ($1,'Ada','Obi','amlhash','0077',now())`, [ME])
    expect(await close(ME)).toBe(true)
    const row = (await ctx.db.query('select *, delete_after - closed_at as span from closed_accounts where address = $1', [ME])).rows[0]
    expect(row.record).not.toMatch(/Ada|08012345678/)
    expect(new Date(row.delete_after).getUTCFullYear() - new Date(row.closed_at).getUTCFullYear()).toBe(5)
    const opened = await new AmlService(ctx).openClosed(row.id, 'Asked for by a court order.', 'law@aml.test')
    expect(opened.record).toMatchObject({ customer: { first_name: 'Ada', phone: '08012345678' }, nin: { nin_last4: '0077' } })
    expect(JSON.stringify(opened)).not.toContain('amlhash')
    await eraseOldRecords(ctx)
    expect((await ctx.db.query('select 1 from closed_accounts where id = $1', [row.id])).rowCount).toBe(1)
    await ctx.db.query(`update closed_accounts set delete_after = now() - interval '1 day' where id = $1`, [row.id])
    await eraseOldRecords(ctx)
    expect((await ctx.db.query('select 1 from closed_accounts where id = $1', [row.id])).rowCount).toBe(0)
  })

  it('does nothing when switched off', async () => {
    const off = await testCtx({}, { fetch: fake })
    await expect(screenPayout(off, { address: ME, bankCode: '1', accountNumber: '1', accountName: 'ZORAN QUILLFEATHER BRAMBLE' })).resolves.toBeUndefined()
    expect(await monitorTick(off)).toBeNull()
    await closeCtx(off)
  })
})

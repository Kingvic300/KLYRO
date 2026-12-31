/** A made-up Klyro server for looking at the app in a browser: `npx tsx preview/server.ts`, then `npm run preview`. No real money or people. */
import { createServer } from 'node:http'
import { ACCOUNT, build, USDC_ISSUER, VALID_UNTIL } from './prepare.ts'

const BOB = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
const KLYRO = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString()
const nonce = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'
const sent = (id: string, h: number, to: string, amount: string, asset = 'USDC', kind = 'transfer', title = `Sent ${amount} ${asset}`) => ({ id, kind, title, detail: { action: { type: 'transfer', asset, to, amount } }, tx: id.padEnd(64, '0'), status: 'confirmed', at: ago(h), explorer: 'https://stellar.expert' })
const banks = [['100004', 'OPay Digital Services (OPay)'], ['50211', 'Kuda Bank'], ['999991', 'PalmPay'], ['044', 'Access Bank'], ['058', 'Guaranty Trust Bank'], ['057', 'Zenith Bank'], ['50515', 'Moniepoint MFB'], ['033', 'United Bank For Africa'], ['214', 'First City Monument Bank'], ['232', 'Sterling Bank']].map(([code, name]) => ({ code, name }))
let locked = false
let buy: any = null
const bills: any[] = [{ id: 'b0', category: 'electricity', product: 'Ikeja Electric Prepaid', customerId: '45071234567', amountNgn: 5000, amountUsdc: '3.27', status: 'delivered', token: '1234-5678-9012-3456', error: null, createdAt: ago(30) }]
let last: any = null

async function route(method: string, path: string, q: URLSearchParams, b: any): Promise<unknown> {
  const p = path.replace(`/v1/stellar/accounts/${ACCOUNT}`, '/me')
  switch (`${method} ${p}`) {
    case 'GET /v1/stellar/config': return { enabled: true, network: 'testnet', paymaster: KLYRO, usdcIssuer: USDC_ISSUER }
    case 'POST /v1/stellar/accounts': return { address: ACCOUNT }
    case 'POST /v1/stellar/auth/discover': case 'POST /v1/stellar/auth/challenge': return { id: 'c', nonce }
    case 'POST /v1/stellar/auth/discover/verify': case 'POST /v1/stellar/auth/verify': return { token: 't', address: ACCOUNT, publicKey: 'pk', credentialId: 'CQkJCQkJCQkJCQkJCQkJCQ', label: 'My Klyro account' }
    case 'GET /me/state': return { address: ACCOUNT, exists: true, limits: { USDC: { perTx: '500', daily: '2000', spentToday: '25' } }, lock: locked ? { at: 1, byGuardian: false } : null, balances: { USDC: '248.6051234', XLM: '412.5' } }
    case 'GET /me/timeline': return { items: [sent('t1', 2, BOB, '25'), sent('t2', 27, BOB, '12.5', 'XLM'), sent('t3', 50, KLYRO, '19.7', 'USDC', 'cashout', 'Cashed out ₦30,000 to OPay'), sent('t4', 52, KLYRO, '1.31', 'USDC', 'bill', 'MTN Airtime delivered: ₦2,000'), { ...sent('t5', 80, BOB, '4'), status: 'failed' }] }
    case 'GET /me/incoming': return { items: [{ asset: 'USDC', from: BOB, amount: '120.0000000', at: ago(5), tx: 'in1' }, { asset: 'USDC', from: KLYRO, amount: '32.4', at: ago(28), tx: 'in2', why: 'bought' }] }
    case 'GET /me/sends': return { items: [] }
    case 'GET /me/deposit': return { address: KLYRO, memo: '4817203951', muxed: `M${KLYRO.slice(1)}AAAAAAAAAAAAA` }
    case 'GET /v1/me/accounts': return { accounts: [{ chain: 'evm', network: 'base', address: '0x1' }, { chain: 'bitcoin', network: 'mainnet', address: 'bc1' }] }
    case 'GET /v1/sui/config': return { enabled: false }
    case 'GET /v1/market/balances': return { holdings: q.get('chain') === 'evm' ? [{ symbol: 'USDC', amount: 40 }, { symbol: 'ETH', amount: 0.021 }] : [{ symbol: 'BTC', amount: 0.0008 }] }
    case 'GET /v1/market/prices': return { stellar: { usd: 0.41 }, 'usd-coin': { usd: 1 }, ethereum: { usd: 3900 }, bitcoin: { usd: 98000 } }
    case 'GET /v1/market/ngn': return { rate: 1528.4 }
    case 'GET /v1/stellar/usernames': return { name: 'victor' }
    case 'GET /v1/stellar/usernames/ada': return { name: 'ada', address: BOB }
    case 'GET /v1/stellar/swap/quote': return { fee: '0.02', feeBps: 20, amountOut: String(Number(q.get('amount')) * 2.41), minOut: (Number(q.get('amount')) * 2.38).toFixed(4), price: 2.41, deadline: 1_900_000_000 }
    case 'GET /v1/stellar/cashout/options': return { enabled: true, banks, rate: 1521, feeBps: 50, feeMinUsdc: 0.02 }
    case 'POST /me/cashout/verify-bank': return { accountName: 'ADA OKAFOR' }
    case 'POST /me/cashout': {
      const usdc = ((b.amountNgn / 1521) * 1.005).toFixed(2)
      return { order: { id: 'co1' }, requestId: 'r1', action: { type: 'transfer', asset: 'USDC', to: KLYRO, amount: usdc } }
    }
    case 'GET /me/cashout': return { items: [{ id: 'c0', amountNgn: '30000', amountUsdc: '19.7', bank: { name: 'OPay Digital Services (OPay)', accountLast4: '6789', accountName: 'ADA OKAFOR' }, status: 'success', error: null, deadline: ago(0), createdAt: ago(50) }] }
    case 'GET /v1/stellar/onramp/options': return { enabled: true, rate: 1541, partnerFee: { ngn: 80, bps: 100 }, feeBps: 20, minNgn: 1000, maxNgn: 5_000_000 }
    case 'GET /me/onramp/customer': return { customer: { verified: true } }
    case 'POST /me/onramp': return (buy = { id: 'o1', feeUsdc: '0.0259', deliverUsdc: '12.95', amountNgn: String(b.amountNgn * 1.01 + 80), payTo: { bank: 'Sterling Bank', accountNumber: '8012345678', accountName: 'KLYRO / LINQ' }, expiresAt: new Date(Date.now() + 1800_000).toISOString(), status: 'awaiting_payment', error: null, createdAt: new Date().toISOString() }), { order: buy }
    case 'GET /me/onramp': return { items: buy ? [buy] : [] }
    case 'GET /me/onramp/o1': return { order: buy }
    case 'GET /v1/stellar/bills/catalog': {
      const c = q.get('category')
      const item = (id: string, name: string, provider: string, amountNgn: number | null, customer: string) => ({ id, category: c, name, provider, amountNgn, customer })
      return { provider: 'linq', ngnPerUsd: 1521, items: c === 'airtime' ? ['MTN', 'Airtel', 'Glo', '9mobile'].map((x) => item(x, `${x} Airtime`, x, null, 'phone')) : c === 'data' ? [item('d1', '1GB, 7 days', 'MTN', 500, 'phone'), item('d2', '3GB, 30 days', 'MTN', 1500, 'phone'), item('d3', '2GB, 30 days', 'Airtel', 1200, 'phone')] : c === 'electricity' ? [item('e1', 'Ikeja Electric Prepaid', 'Ikeja Electric', null, 'meter')] : [] }
    }
    case 'POST /v1/stellar/bills/verify': return { name: 'ADA OKAFOR' }
    case 'POST /me/bills': return { orderId: 'b1', requestId: 'r2', to: KLYRO, amountUsdc: ((b.amountNgn ?? 500) / 1521 + 0.005).toFixed(2) }
    case 'GET /me/bills': return { items: bills }
    case 'GET /v1/stellar/handoff/x1/info': return { status: 'pending', device: 'Chrome on Windows' }
    case 'POST /me/handoff/x1/approve': return { device: 'Chrome on Windows' }
    case 'POST /v1/stellar/prepare': {
      const a = b.action
      last = a
      const fee = { asset: 'USDC', amount: '0.0100' }
      if (a.type === 'transfer') return { id: 'p1', blocked: false, preview: { kind: 'transfer', title: `Send ${a.amount} ${a.asset}`, summary: 'The payment goes out as soon as you approve.', effects: [{ asset: a.asset, delta: `-${a.amount}`, counterparty: a.to }], cashout: b.requestId === 'r1' ? { amountNgn: '20000', bankName: 'Kuda Bank', accountLast4: '6789', accountName: 'ADA OKAFOR' } : null, risks: a.asset === 'XLM' ? [{ level: 'warn', code: 'new', title: 'First payment to this address', explain: 'You have never paid this address. Check it with the person first.' }] : [], fee }, ...(await build({ move: a, fee: { ...fee, to: KLYRO } })) }
      if (a.type === 'lock' || a.type === 'unlock') return { id: 'p1', blocked: false, preview: { kind: a.type, title: a.type === 'lock' ? 'Lock your account' : 'Unlock your account', summary: 'No money moves.', effects: [], risks: [], fee: null }, ...(await build({ self: a.type })) }
      return { id: null, payload: null, blocked: true, preview: { kind: 'swap', title: 'Swap', summary: '', effects: [], risks: [{ level: 'block', code: 'preview', title: 'Not in the preview', explain: 'The preview server does not build swaps.' }], fee: null } }
    }
    case 'POST /v1/stellar/submit':
      if (last?.type === 'lock' || last?.type === 'unlock') locked = last.type === 'lock'
      return { hash: 'f'.repeat(64), explorer: 'https://stellar.expert' }
  }
  if (method === 'POST') return { ok: true, order: { status: 'processing' } }
  throw Object.assign(new Error('Klyro can’t find that.'), { status: 404 })
}

createServer(async (req, res) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'content-type': 'application/json' }
  if (req.method === 'OPTIONS') return res.writeHead(204, cors).end()
  let body = ''
  for await (const c of req) body += c
  const u = new URL(req.url!, 'http://x')
  try {
    const out = await route(req.method!, u.pathname, u.searchParams, body ? JSON.parse(body) : {})
    res.writeHead(200, cors).end(JSON.stringify(out))
  } catch (e) {
    if (!(e as any).status) console.error(req.method, u.pathname, e)
    res.writeHead((e as any).status ?? 500, cors).end(JSON.stringify({ error: (e as Error).message, code: 'not_found' }))
  }
}).listen(8799, () => console.log(`preview server on http://localhost:8799, valid until ${VALID_UNTIL}`))

import { describe, expect, it } from 'vitest'
import { cardFor, cardHtml, esc, payCard } from '../src/service/og'

const none = { name: async (n: string) => (n.replace('@', '') === 'victor' ? 'victor' : null), pay: async () => null, receipt: async () => null }
const G = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'

describe('link preview cards', () => {
  it('a payment request shows the amount, the note and who asks', async () => {
    const { card, url } = await cardFor('/pay/abc123', new URLSearchParams(), { ...none, pay: async () => ({ amount: '25', asset: 'USDC', memo: 'Lunch', status: 'open', to: G }) })
    expect(card.title).toBe('Pay 25 USDC on Klyro')
    expect(card.description).toContain('Lunch')
    expect(card.description).toContain('GBRPY…OX2H')
    expect(card.image).toBe('pay')
    expect(url).toBe('/pay/abc123')
  })

  it('a name link shows who is paid; a request keeps its own card', async () => {
    for (const p of ['/pay/victor', '/pay/@victor']) expect(await cardFor(p, new URLSearchParams(), none)).toMatchObject({ card: { title: 'Pay victor@klyro' }, url: p })
    expect((await cardFor('/pay/nobodyhere', new URLSearchParams(), none)).card.description).toBe('This payment request could not be found.')
  })

  it('a closed or unknown request says so and never offers to pay', () => {
    expect(payCard({ amount: '5', asset: 'USDC', memo: null, status: 'paid', to: G }).title).toBe('Paid: 5 USDC on Klyro')
    expect(payCard({ amount: '5', asset: 'USDC', memo: null, status: 'expired', to: G }).description).toBe('This request is expired.')
    expect(payCard(null).description).toBe('This payment request could not be found.')
  })

  it('a claim link names no amount and no key', async () => {
    const { card } = await cardFor('/claim', new URLSearchParams(), none)
    expect(card.image).toBe('claim')
    expect(JSON.stringify(card)).not.toMatch(/USDC|XLM|\d/)
  })

  it('receipts use the stored title, and a bad hash falls back to the default card', async () => {
    const hash = 'a'.repeat(64)
    const r = await cardFor(`/receipt/${hash}`, new URLSearchParams(), { ...none, receipt: async () => 'Sent 5 USDC to @ada' })
    expect(r.card.title).toBe('Sent 5 USDC to @ada')
    expect((await cardFor('/receipt/nope', new URLSearchParams(), none)).card.image).toBe('default')
  })

  it('invites and pay-me links show a name only when it is a plain username or address', async () => {
    expect((await cardFor('/app', new URLSearchParams('ref=ada'), none)).card.title).toBe('ada invited you to Klyro')
    expect((await cardFor('/app', new URLSearchParams('ref=<script>'), none)).card.title).toBe('Join me on Klyro')
    expect((await cardFor('/app/pay', new URLSearchParams('to=@ada'), none)).card.title).toBe('Pay @ada on Klyro')
    expect((await cardFor('/app/pay', new URLSearchParams(`to=${G}`), none)).card.title).toContain('GBRPY…OX2H')
  })

  it('anything else gets the default card', async () => {
    expect((await cardFor('/', new URLSearchParams(), none)).card.image).toBe('default')
    expect((await cardFor('/app/settings', new URLSearchParams(), none)).card.image).toBe('default')
  })

  it('escapes everything it prints', () => {
    expect(esc(`<a href="x">'&`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;')
    const html = cardHtml({ title: '"><script>alert(1)</script>', description: 'd', image: 'pay' }, 'https://app.test/', 'https://app.test/pay/x')
    expect(html).not.toContain('<script>')
    expect(html).toContain('og:image" content="https://app.test/og/pay.png"')
    expect(html).toContain('twitter:card" content="summary_large_image"')
  })
})

describe('the preview page, served', () => {
  it('returns a card for a real payment request, and the default one for nothing', async () => {
    const { createApp } = await import('../src/app')
    const { closeCtx, testCtx } = await import('./helpers')
    const ctx = await testCtx()
    try {
      await ctx.redis.flushdb()
      const app = createApp(ctx)
      await ctx.db.query(`insert into payment_requests (id, network, to_address, asset, amount, memo, expires_at) values ('og_test_1', 'testnet', $1, 'USDC', '12.5', 'Dinner <b>', now() + interval '1 hour')`, [G])
      const r = await app.request('/v1/og?p=/pay/og_test_1')
      expect(r.status).toBe(200)
      expect(r.headers.get('content-type')).toContain('text/html')
      const html = await r.text()
      expect(html).toContain('og:title" content="Pay 12.5 USDC on Klyro"')
      expect(html).toContain('Dinner &lt;b&gt;')
      expect(html).not.toContain('Dinner <b>')
      expect(html).toMatch(/og:image" content="[^"]+\/og\/pay\.png"/)
      const none = await (await app.request('/v1/og?p=/nothing')).text()
      expect(none).toContain('Klyro: get paid in any coin, spend it in naira')
    } finally {
      await ctx.db.query(`delete from payment_requests where id = 'og_test_1'`)
      await closeCtx(ctx)
    }
  })
})

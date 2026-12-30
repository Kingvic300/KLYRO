/**
 * Coins on Home: they appear on a computer only when the list beside them leaves room, can be thrown, and come to rest. Stand-in API.
 *
 *   VITE_KLYRO_API=http://klyro.test KLYRO_WEB_PORT=5199 npm run dev -w frontend     (another terminal)
 *   npx tsx frontend/e2e/coin-toss.e2e.ts [folder for screenshots]
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const WEB = process.env.WEB ?? 'http://localhost:5199'
const CHROME = process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) ?? 'chromium'
const SHOTS = process.argv[2] ?? '/tmp/klyro-coin-shots'
mkdirSync(SHOTS, { recursive: true })
const WALLET = 'CAP37H4DZN2RE4DYCKXWRJ4XTD5OVAAP2H6YV7RDLSVWHJIQD4DUSQ5Q'
function answer(path: string): unknown {
  if (path === '/v1/stellar/config') return { enabled: true, network: 'mainnet', tokens: [] }
  if (path === `/v1/stellar/accounts/${WALLET}/state`)
    return { address: WALLET, exists: true, passkeys: [], devices: [], limits: {}, allowlistOn: false, allowlist: [], lock: null, recoveryConfig: null, recovery: null, pendingUpgrade: null, balances: { USDC: '2', XLM: '30', SUI: '0.8', ETH: '0.001', MON: '200', BTC: '0.001', USDT: '4', STRK: '9', BNB: '0.01' }, wasmHash: null }
  if (path.endsWith('/timeline') || path.endsWith('/incoming')) return { items: [] }
  if (path === '/v1/market/ngn') return { rate: 1393, source: 'test' }
  if (path === '/v1/market/gainers') return { data: ['STRK', 'ZEC', 'TRAC'].map((s) => ({ id: s, symbol: s, name: s, image: null, price: '1', change24h: 12 })) }
  return null
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true })
try {
  for (const [w, h, motion] of [[1536, 960, 'no-preference'], [1536, 960, 'reduce'], [390, 844, 'no-preference']] as const) {
    const ctx = await browser.newContext({ baseURL: WEB, viewport: { width: w, height: h }, reducedMotion: motion, serviceWorkers: 'block' })
    await ctx.route('http://klyro.test/**', (r) => {
      const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
      if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers })
      const json = answer(new URL(r.request().url()).pathname)
      return r.fulfill({ status: json ? 200 : 404, headers, json: json ?? { error: 'not in this test' } })
    })
    await ctx.addInitScript((wallet) => {
      sessionStorage.setItem('klyro.session', '1')
      localStorage.setItem('klyro.theme', 'dark')
      localStorage.setItem('klyro.tour.done', '1')
      localStorage.setItem(`klyro.wrappedHidden.${new Date().getFullYear()}`, '1')
      localStorage.setItem('klyro.stellarToken', JSON.stringify({ token: 't', exp: Date.now() + 3_600_000, address: wallet }))
      localStorage.setItem('klyro.v1', JSON.stringify({ account: { passkey: { kind: 'webauthn', credentialId: 'AAAA', publicKey: 'AAAA', publicKeySpki: '', rpId: 'localhost', label: 'Ada', createdAt: 1, signCount: 0 }, address: '11111111111111111111111111111111', bump: 255, vault: '11111111111111111111111111111111', createdAt: 1 }, stellar: { address: wallet, createdAt: 1 }, locked: false, unlockedAt: Date.now() }))
    }, WALLET)
    const page = await ctx.newPage()
    page.on('pageerror', (e) => console.log('[pageerror]', e.message))
    await page.goto('/app')
    await page.getByRole('button', { name: /Show \d+ more/ }).click({ timeout: 30_000 })
    const coins = page.locator('span.cursor-grab')
    await page.waitForTimeout(500)
    if (w < 1024) {
      assert.equal(await coins.count(), 0, 'none on a phone')
      console.log(`✔ ${w}px: none`)
      await ctx.close()
      continue
    }
    assert.equal(await coins.count(), 9)
    const places = () => coins.evaluateAll((all) => all.map((e) => (e as HTMLElement).style.transform).join('|'))
    const rest = async () => {
      for (let i = 0; i < 40; i++) {
        const a = await places()
        await page.waitForTimeout(400)
        if (a === (await places())) return a
      }
      throw new Error('the coins never came to rest')
    }
    const before = await rest()
    await page.screenshot({ path: join(SHOTS, `coins-${motion}.png`) })
    const b = (await coins.nth(2).boundingBox())!
    await page.mouse.move(b.x + 30, b.y + 30)
    await page.mouse.down()
    await page.mouse.move(b.x + 120, b.y - 60, { steps: 5 })
    await page.mouse.up()
    assert.notEqual(await rest(), before, 'a thrown coin moved')
    // Each coin's middle and turn, on screen.
    const see = () => coins.evaluateAll((all) => all.map((e) => {
      const [m, r] = [new DOMMatrix((e as HTMLElement).style.transform), e.parentElement!.getBoundingClientRect()]
      return { x: r.x + m.e + 30, y: r.y + m.f + 30, a: Math.atan2(m.b, m.a) }
    }))
    const leftOf = (c: { x: number }[]) => c.map((_, i) => i).sort((p, q) => c[p].x - c[q].x)
    // In hand: the point picked up stays under the mouse, and one big jump still pushes the coins in the way.
    const start = await see()
    const [mine, next] = leftOf(start)
    const spot = { x: start[mine].x + 10, y: start[mine].y - 8 }
    const reach = start[next].x - start[mine].x + 90
    await page.mouse.move(spot.x, spot.y)
    // The furthest the next coin gets while this goes on: in a full row it can hop and land where it was.
    await coins.nth(next).evaluate((e) => {
      const m0 = new DOMMatrix((e as HTMLElement).style.transform)
      const seen = { far: 0, look() {
        const m = new DOMMatrix((e as HTMLElement).style.transform)
        seen.far = Math.max(seen.far, Math.hypot(m.e - m0.e, m.f - m0.f))
        requestAnimationFrame(seen.look)
      } }
      Object.assign(window, { seen })
      seen.look()
    })
    await page.mouse.down()
    // Flat along the floor, so the next coin is in the way wherever it settled.
    await page.mouse.move(spot.x + reach, spot.y)
    await page.waitForTimeout(100)
    await page.mouse.move(spot.x + reach, spot.y - 100)
    await page.waitForTimeout(1500)
    const now = await see()
    const [t, dx, dy] = [now[mine].a - start[mine].a, 10, -8]
    const held = { x: now[mine].x + dx * Math.cos(t) - dy * Math.sin(t), y: now[mine].y + dx * Math.sin(t) + dy * Math.cos(t) }
    assert.ok(Math.hypot(held.x - spot.x - reach, held.y - spot.y + 100) < 1.5, `held where it was picked up, off by ${Math.hypot(held.x - spot.x - reach, held.y - spot.y + 100).toFixed(1)}`)
    assert.ok(now[mine].y > spot.y - 100, 'it hangs below the hand')
    assert.ok((await page.evaluate(() => (window as unknown as { seen: { far: number } }).seen.far)) > 5, 'a fast drag does not pass through a coin')
    await page.mouse.up()
    await rest()
    // Held by its middle and thrown at 45 degrees, it leaves at 45 degrees, however hard.
    const s2 = await see()
    const last = leftOf(s2)[0]
    await page.mouse.move(s2[last].x, s2[last].y)
    // Filmed in the page, frame by frame from the moment it is let go: asking from here would be too late on a busy machine.
    await coins.nth(last).evaluate((e) => {
      const film = { moves: [] as number[], up: 0, frames: [] as number[][] }
      Object.assign(window, { film })
      e.addEventListener('pointermove', (m) => film.moves.push(m.timeStamp))
      e.addEventListener('pointerup', (u) => {
        film.up = u.timeStamp
        const next = { shoot() {
          const m = new DOMMatrix((e as HTMLElement).style.transform)
          film.frames.push([m.e, m.f, performance.now()])
          if (film.frames.length < 4) requestAnimationFrame(next.shoot)
        } }
        requestAnimationFrame(() => requestAnimationFrame(next.shoot))
      }, { once: true })
    })
    await page.mouse.down()
    for (let i = 1; i <= 5; i++) {
      await page.mouse.move(s2[last].x + i * 20, s2[last].y - i * 20)
    }
    await page.mouse.up()
    await page.waitForFunction(() => (window as unknown as { film: { frames: number[][] } }).film.frames.length === 4)
    const film = await page.evaluate(() => (window as unknown as { film: { moves: number[]; up: number; frames: number[][] } }).film)
    const [f0, f1] = [film.frames[0], film.frames[1]]
    // What gravity (2200) has added since it was let go is taken off: the question is how it left the hand.
    const secs = (f1[2] - f0[2]) / 1000
    const fallen = 2200 * ((f0[2] + f1[2]) / 2 - film.up) / 1000
    const angle = (Math.atan2((f0[1] - f1[1]) / secs + fallen, (f1[0] - f0[0]) / secs) * 180) / Math.PI
    // A machine too busy to let go within 80 ms of the last move held it still: then it should fall, not fly.
    const paused = film.up - film.moves[film.moves.length - 1] > 80
    if (paused) console.log('  (held still before letting go: throw not measured)')
    else
      assert.ok(angle > 30 && angle < 52, `thrown at 45 degrees, left at ${angle.toFixed(0)}: ${JSON.stringify(film)}`)
    await rest()
    // The empty mouse: slow does nothing, a swing knocks, and nothing of the sort with reduced motion.
    const s3 = await see()
    const c = s3[leftOf(s3)[4]]
    const calm = await places()
    await page.mouse.move(c.x, c.y - 120)
    await page.waitForTimeout(100)
    for (let y = -120; y <= 0; y += 4) {
      await page.mouse.move(c.x, c.y + y)
      await page.waitForTimeout(8)
    }
    assert.equal(await places(), calm, 'reaching for a coin does not move it')
    await page.mouse.move(c.x - 70, c.y - 120)
    await page.waitForTimeout(100)
    await page.mouse.move(c.x - 69, c.y - 118)
    await page.mouse.move(c.x + 20, c.y + 10)
    await page.waitForTimeout(120)
    assert.equal((await places()) !== calm, motion === 'no-preference', 'a swing knocks it')
    await rest()
    // Nothing overlaps, and nothing is outside.
    const end = await see()
    const box = (await coins.first().locator('..').boundingBox())!
    for (const [i, p] of end.entries()) {
      assert.ok(p.x >= box.x + 29 && p.x <= box.x + box.width - 29 && p.y <= box.y + box.height - 29, 'inside')
      for (const q of end.slice(i + 1)) assert.ok(Math.hypot(p.x - q.x, p.y - q.y) > 58, 'no overlap')
    }
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0)
    console.log(`✔ ${w}px ${motion}: thrown, and at rest again`)
    await ctx.close()
  }
} finally {
  await browser.close()
}

/**
 * Draws the link preview pictures in public/og. Say what people do with their money, not how sign-in works, and keep the
 * words in step with backend/src/service/og.ts.
 *
 *   node frontend/scripts/og-images.mjs
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const here = dirname(fileURLToPath(import.meta.url))
const out = join(here, '../public/og')
const CARDS = {
  default: ['Get paid in any coin. Spend it in naira.', 'Manage digital money, send payments, and move between crypto and traditional finance.'],
  invite: ['Join me on Klyro', 'Get paid in any coin and spend it in naira. Send money, pay bills and cash out to a Nigerian bank.'],
  pay: ['You have a payment request', 'Open the link, check the amount and pay.'],
  claim: ['You were sent money', 'Open the link to claim it.'],
  receipt: ['A Klyro payment receipt', 'See who paid, how much and when.'],
  recover: ['Help a friend get back into Klyro', 'A guardian request. Open the link to review it.'],
}
const font = (name) => {
  const dir = join(here, `../../node_modules/@fontsource-variable/${name}/files`)
  return readFileSync(join(dir, readdirSync(dir).find((f) => /-latin-wght-normal\.woff2$/.test(f)))).toString('base64')
}
const logo = readFileSync(join(here, '../public/logo/logo-icon.svg'), 'utf8')
const page = (title, text) => `<!doctype html><meta charset="utf-8"><style>
@font-face{font-family:Sora;font-weight:100 800;src:url(data:font/woff2;base64,${font('sora')})}
@font-face{font-family:Body;font-weight:200 800;src:url(data:font/woff2;base64,${font('atkinson-hyperlegible-next')})}
*{margin:0;box-sizing:border-box}
body{width:1200px;height:630px;background:#f4f2ee;color:#141416;border-left:19px solid #ff5b2e;padding:62px 72px 56px 65px;display:flex;flex-direction:column}
header{display:flex;align-items:center;gap:22px;font:700 46px Sora;letter-spacing:-.03em}
header svg{width:88px;height:88px}
h1{margin-top:44px;font:700 78px/1.06 Sora;letter-spacing:-.045em;max-width:980px;text-wrap:balance}
p{margin-top:24px;font:400 34px/1.32 Body;color:#625d57;max-width:920px;text-wrap:balance}
footer{margin-top:auto;font:600 26px Body;color:#625d57}
</style><header>${logo}Klyro</header><h1>${title.replace('. ', '.<br>')}</h1><p>${text}</p><footer>klyro.usestakesync.xyz</footer>`

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? ['/usr/bin/chromium', '/usr/bin/google-chrome'].find(existsSync) })
try {
  const p = await browser.newPage({ viewport: { width: 1200, height: 630 } })
  for (const [name, [title, text]] of Object.entries(CARDS)) {
    await p.setContent(page(title, text))
    await p.evaluate(() => document.fonts.ready)
    if (await p.evaluate(() => document.documentElement.scrollHeight > 630 || document.querySelector('p').getBoundingClientRect().bottom > document.querySelector('footer').getBoundingClientRect().top)) throw new Error(`${name}: the words do not fit`)
    await p.screenshot({ path: join(out, `${name}.png`) })
  }
} finally {
  await browser.close()
}

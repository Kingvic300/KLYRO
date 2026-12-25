/**
 * Why no page uses `once: true` on a GSAP ScrollTrigger: such a trigger removes itself while GSAP is going through its list.
 * When scenes are made on a page already scrolled past them and the page scrolls up a little, GSAP reads past the end of
 * the list and throws. This runs that moment on the installed GSAP both ways, and checks no source file uses `once` again.
 *
 *   npx tsx frontend/e2e/scrolled-open.e2e.ts
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const gsapDir = join(dirname(createRequire(import.meta.url).resolve('gsap/package.json')), 'dist')
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/chromium', headless: true })

async function run(once: boolean) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  await page.setContent(`<div style="height:8000px">${'<p style="height:200px">scene</p>'.repeat(8)}</div>`)
  await page.addScriptTag({ path: join(gsapDir, 'gsap.min.js') })
  await page.addScriptTag({ path: join(gsapDir, 'ScrollTrigger.min.js') })
  const r = await page.evaluate(async (once) => {
    const { gsap, ScrollTrigger } = window as unknown as { gsap: any; ScrollTrigger: any }
    gsap.registerPlugin(ScrollTrigger)
    ScrollTrigger.create({ start: 0, end: 1 })
    scrollTo(0, 6000)
    await new Promise((done) => setTimeout(done, 300))
    const scenes = [...document.querySelectorAll('p')].map((p) => gsap.timeline({ scrollTrigger: { trigger: p, start: 'top 72%', ...(once ? { once } : {}) } }).from(p, { opacity: 0, duration: 0.1 }))
    scrollTo(0, 4000)
    let error: string | null = null
    try {
      ScrollTrigger.update()
    } catch (e) {
      error = (e as Error).message
    }
    await new Promise((done) => setTimeout(done, 600))
    // Scrolling away and back must not play them again.
    const played = scenes.filter((t) => t.progress() === 1).length
    scrollTo(0, 0)
    await new Promise((done) => setTimeout(done, 150))
    scrollTo(0, 4000)
    await new Promise((done) => setTimeout(done, 30))
    return { error, played, still: scenes.filter((t) => t.progress() === 1).length }
  }, once)
  await page.close()
  return r
}

try {
  const [bad, good] = [await run(true), await run(false)]
  console.log('once: true  ', bad, '\nwithout once', good)
  assert.match(bad.error ?? '', /reading 'end'/, 'GSAP no longer fails this way: `once` is safe again')
  assert.deepEqual(good, { error: null, played: 8, still: 8 })
} finally {
  await browser.close()
}
const src = join(dirname(fileURLToPath(import.meta.url)), '../src')
for (const f of readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx')))
  assert.doesNotMatch(readFileSync(join(src, f), 'utf8'), /(scrollTrigger: \{|ScrollTrigger\.create\(\{)[^}]*once: true/, `${f} uses once: true`)
console.log('ok')

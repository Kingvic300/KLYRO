/**
 * After the build: writes the public pages for readers that don't run scripts, such as AI assistants and search engines.
 * Each page is rendered from its own component (src/prerender.tsx), then written twice:
 *   dist/page-html/<name>.html  the app's HTML with that page's title and words in it (what a browser also gets)
 *   dist/page-text/<name>.txt   the same words as Markdown (what an AI assistant gets at the same address)
 * nginx.conf picks between them. A page that fails to render, or renders almost nothing, fails the build.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SITE = 'https://klyro.usestakesync.xyz'
const API = 'https://api.klyro.usestakesync.xyz'

/** What a page shows only after it has asked the API, which a rendered copy cannot hold. */
const LIVE = {
  '/transparency': `The live figures, as JSON: ${API}/v1/stellar/transparency`,
  '/proof': `The live figures, as JSON: ${API}/v1/stellar/transparency`,
}

/* A browser's globals, as far as the pages read them while they render. Nothing is stored, fetched or drawn. */
const nothing = () => {}
const store = { getItem: () => null, setItem: nothing, removeItem: nothing, key: () => null, length: 0 }
const element = () => ({ style: {}, dataset: {}, classList: { add: nothing, remove: nothing, toggle: nothing }, setAttribute: nothing, appendChild: nothing, append: nothing, addEventListener: nothing, querySelector: () => null, querySelectorAll: () => [], getContext: () => null })
const browser = {
  localStorage: store, sessionStorage: store, addEventListener: nothing, removeEventListener: nothing, innerWidth: 1280, innerHeight: 800,
  matchMedia: () => ({ matches: false, addEventListener: nothing, removeEventListener: nothing, addListener: nothing }),
  location: new URL(SITE), requestAnimationFrame: () => 0, cancelAnimationFrame: nothing,
  document: { ...element(), documentElement: element(), body: element(), head: element(), createElement: element, createElementNS: element, cookie: '', referrer: '', hidden: false },
}
for (const [k, value] of Object.entries(browser)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true })

/* ---------------------------------------------------------------- the page's markup, down to its words */

const VOID = new Set(['img', 'br', 'hr', 'input', 'meta', 'link', 'source', 'wbr', 'col', 'area', 'track', 'embed'])
/** Pictures, controls and the site's own frame: no words of the page in them. */
const SKIP = new Set(['svg', 'style', 'script', 'nav', 'footer', 'input', 'select', 'textarea', 'canvas', 'video', 'iframe'])
const BLOCK = new Set(['div', 'section', 'article', 'main', 'aside', 'figure', 'figcaption', 'form', 'fieldset', 'details', 'summary', 'dl', 'dt', 'dd', 'label', 'button', 'p', 'blockquote'])

function parse(html) {
  const root = { tag: 'root', attrs: '', kids: [] }
  const stack = [root]
  for (const m of html.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|[^>"])*)>|([^<]+)/g)) {
    const top = stack.at(-1)
    if (m[4] !== undefined) top.kids.push(m[4])
    else if (m[1]) {
      if (stack.length > 1) stack.pop()
    } else {
      const node = { tag: m[2].toLowerCase(), attrs: m[3], kids: [] }
      top.kids.push(node)
      if (!VOID.has(node.tag) && !m[3].endsWith('/')) stack.push(node)
    }
  }
  return root
}
const attr = (n, name) => new RegExp(`\\b${name}="([^"]*)"`).exec(n.attrs)?.[1] ?? ''
const holds = (n, tag) => n.kids.some((k) => typeof k !== 'string' && (k.tag === tag || holds(k, tag)))
/** A header with the menu in it is the site's frame; one with a heading is the page's own opening. */
const skipped = (n) => SKIP.has(n.tag) || (n.tag === 'header' && !holds(n, 'h1')) || /\baria-hidden="true"/.test(n.attrs) || /\bhidden=""/.test(n.attrs)
const isBlock = (n) => BLOCK.has(n.tag) || (n.tag === 'span' && /\b(block|flex|grid)\b/.test(attr(n, 'class')))
const plain = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
const words = (n) => (typeof n === 'string' ? n : skipped(n) ? '' : n.kids.map(words).join(''))
const line = (s) => s.replace(/\s+/g, ' ').trim()
const abs = (href) => (href.startsWith('/') ? SITE + href : href)

/** Neighbours with nothing between them ("TitleBody") get a space; the single letters of an animated heading do not. */
const joined = (kids, f) =>
  kids.reduce((out, k) => {
    const t = f(k)
    const gap = out && t && typeof k !== 'string' && /[\w.!?)`*]$/.test(out) && /^[\w[(`*$₦]/.test(t) && line(words(k)).length > 1
    return out + (gap ? ' ' : '') + t
  }, '')

/** `html`: plain tags for a page without scripts. Otherwise Markdown. */
function write(n, html) {
  if (typeof n === 'string') return html ? n : plain(n)
  if (skipped(n)) return ''
  const inside = () => joined(n.kids, (k) => write(k, html))
  const tag = (t, body = inside(), extra = '') => (body.trim() ? `<${t}${extra}>${body.trim()}</${t}>` : '')
  const text = () => line(joined(n.kids, (k) => write(k, html)))
  switch (n.tag) {
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6':
      return html ? tag(n.tag, text()) + '\n' : text() ? `\n\n${'#'.repeat(Number(n.tag[1]))} ${text()}\n\n` : ''
    case 'pre':
      return html ? `<pre>${n.kids.map(words).join('')}</pre>\n` : `\n\n\`\`\`\n${plain(n.kids.map(words).join('')).trim()}\n\`\`\`\n\n`
    case 'code': return html ? tag('code') : text() ? `\`${text()}\`` : ''
    case 'b': case 'strong': return html ? tag('b') : text() ? `**${text()}**` : ''
    case 'br': return html ? '<br>' : '\n'
    case 'img': return ''
    case 'a': {
      const href = attr(n, 'href')
      if (!text()) return ''
      if (!href || href.startsWith('#')) return inside()
      return html ? tag('a', text(), ` href="${href}"`) : `[${text().replace(/\*\*|^#+ /g, '')}](${plain(abs(href))})`
    }
    case 'ul': case 'ol': return html ? tag(n.tag) + '\n' : `\n\n${inside()}\n\n`
    case 'li': return html ? tag('li') : text() ? `\n- ${text().replace(/^#+ /, '').replace(/ #+ /g, ': ')}` : ''
    case 'table': return html ? tag('table') + '\n' : `\n\n${inside().trim()}\n\n`
    case 'thead': case 'tbody': case 'th': case 'td': case 'tr': {
      if (html) return n.tag === 'th' || n.tag === 'td' ? `<${n.tag}>${text()}</${n.tag}>` : tag(n.tag)
      if (n.tag === 'th' || n.tag === 'td') return `${text().replace(/\|/g, '\\|')} | `
      if (n.tag !== 'tr') return inside()
      const cells = n.kids.filter((k) => k.tag === 'th' || k.tag === 'td').length
      return `| ${n.kids.map((k) => write(k, html)).join('').trim()}\n${n.kids.some((k) => k.tag === 'th') ? `|${' --- |'.repeat(cells)}\n` : ''}`
    }
  }
  if (!isBlock(n)) return inside()
  if (!html) return `\n\n${inside()}\n\n`
  // A block of only words is a paragraph; one that holds blocks passes them through.
  const body = inside()
  return /<(p|h\d|ul|ol|table|pre)[ >]/.test(body) ? `\n${body}\n` : tag('p', body) + '\n'
}
const tidy = (s) => s.split('```').map((x, i) => (i % 2 ? x : x.replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n'))).join('```').trim()

/* ---------------------------------------------------------------- writing them */

const { PAGES, renderPage } = await import(pathToFileURL(path.join(dir, 'node_modules/.prerender/prerender.js')).href)
const index = readFileSync(path.join(dir, 'dist/index.html'), 'utf8')
const find = (n, tag) => (typeof n === 'string' || skipped(n) ? null : n.tag === tag ? n : n.kids.reduce((hit, k) => hit ?? find(k, tag), null))
const nameOf = (p) => (p === '/' ? 'home' : p.slice(1).replace(/\//g, '-'))
const pages = Object.keys(PAGES).map((p) => {
  const tree = parse(renderPage(p))
  const title = line(plain(words(find(tree, 'h1') ?? '')))
  const about = line(plain(words(find(tree, 'p') ?? '')))
  const md = tidy(write(tree, false))
  if (!title || md.length < 150) throw new Error(`prerender: ${p} rendered almost nothing (${md.length} characters, title "${title}")`)
  return { p, title, about, md, html: tidy(write(tree, true)) }
})
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
/** "Security: Only you can move it", since a headline alone does not say which page it is. */
const label = (x) => {
  const name = x.p === '/' ? 'Home' : line(x.p.slice(1).replace(/[/-]/g, ' ')).replace(/^./, (c) => c.toUpperCase())
  return x.title.toLowerCase().startsWith(name.toLowerCase()) ? x.title : `${name}: ${x.title.replace(/\.$/, '')}`
}
const others = [['/docs', 'Developer docs'], ...pages.map((x) => [x.p, label(x)])]
const moreMd = `## Other pages\n\n${others.map(([p, t]) => `- [${t}](${SITE}${p})`).join('\n')}\n- [The full developer API in one file](${SITE}/llms.txt)`
const moreHtml = `<h2>Other pages</h2><ul>${others.map(([p, t]) => `<li><a href="${p}">${esc(t)}</a></li>`).join('')}<li><a href="/llms.txt">The full developer API in one file</a></li></ul>`

for (const d of ['page-html', 'page-text']) mkdirSync(path.join(dir, 'dist', d), { recursive: true })
for (const x of pages) {
  const live = LIVE[x.p]
  writeFileSync(path.join(dir, `dist/page-text/${nameOf(x.p)}.txt`), `${[x.md, live, moreMd, `Source: ${SITE}${x.p}`].filter(Boolean).join('\n\n')}\n`)
  const title = x.p === '/' ? null : `${x.title.replace(/\.$/, '')} | Klyro`
  const swaps = [
    [/<title>([^<]*)<\/title>/, (_, was) => `<title>${title ? esc(title) : was}</title>\n    <link rel="canonical" href="${SITE}${x.p}" />\n    <link rel="alternate" type="text/markdown" href="/page-text/${nameOf(x.p)}.txt" title="This page as plain text" />`],
    [/<noscript>[\s\S]*<\/noscript>/, () => `<noscript>\n${x.html}\n${live ? `<p>${esc(live)}</p>\n` : ''}${moreHtml}\n</noscript>`],
    ...(title
      ? [
          [/(<meta name="description" content=")[^"]*/, (_, a) => a + esc(x.about)],
          [/(<meta property="og:title" content=")[^"]*/, (_, a) => a + esc(title)],
          [/(<meta property="og:description" content=")[^"]*/, (_, a) => a + esc(x.about)],
          [/(<meta property="og:url" content=")[^"]*/, (_, a) => a + SITE + x.p],
          [/(<meta name="twitter:title" content=")[^"]*/, (_, a) => a + esc(title)],
          [/(<meta name="twitter:description" content=")[^"]*/, (_, a) => a + esc(x.about)],
        ]
      : []),
  ]
  let page = index
  for (const [from, to] of swaps) {
    if (!from.test(page)) throw new Error(`prerender: ${from} is not in index.html`)
    page = page.replace(from, to)
  }
  writeFileSync(path.join(dir, `dist/page-html/${nameOf(x.p)}.html`), page)
}
// Behind sign-in there is nothing to read, so an assistant is told that and where to look instead.
writeFileSync(
  path.join(dir, 'dist/page-text/app.txt'),
  `# Klyro app\n\nThis page is part of the Klyro app and shows a person's own money, so it needs them to sign in with their passkey in a browser. There is nothing here to read without an account.\n\n${moreMd}\n`,
)
console.log(`prerender: ${pages.length} pages written as text and HTML`)
process.exit(0)

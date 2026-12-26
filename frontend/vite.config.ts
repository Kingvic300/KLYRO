import { readFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, type Plugin } from 'vite'
import { CHANGELOG, POLICY } from './src/lib/changelog.ts'
import { DOCS, docHtml, docMarkdown, docPath, docText } from './src/lib/docs.ts'

/** Writes /changelog.txt, the changelog for readers that don't run scripts, such as AI assistants. */
function changelogText(): Plugin {
  const text = [
    '# Klyro changelog',
    'Newest first. "app" is the wallet, "connect" is the developer API.',
    POLICY.map((p) => `- ${p}`).join('\n'),
    ...CHANGELOG.map((e) => `## ${e.date}\n\n${e.items.map((i) => `- [${i.area ?? 'connect'}, ${i.kind}] ${i.title}: ${i.body}`).join('\n')}`),
  ].join('\n\n')
  return {
    name: 'changelog-text',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'changelog.txt', source: `${text}\n` })
    },
  }
}

/**
 * Writes each developer docs page as plain text. Not under /developers: a folder with a page's name makes the web
 * server redirect the page to a dead address.
 */
function docsText(): Plugin {
  return {
    name: 'docs-text',
    apply: 'build',
    generateBundle() {
      for (const d of DOCS) this.emitFile({ type: 'asset', fileName: docText(d).slice(1), source: docMarkdown(d) })
      // The API reference and every docs page in one file, for AI assistants.
      const reference = readFileSync(new URL('./public/llms.txt', import.meta.url), 'utf8')
      this.emitFile({ type: 'asset', fileName: 'llms-full.txt', source: [reference.trimEnd(), '# Developer docs, page by page', ...DOCS.map(docMarkdown)].join('\n\n---\n\n') })
    },
  }
}

/**
 * Writes the app's HTML once more for each docs page (/docs-html/*.html, served by nginx at the page's own address), with
 * that page's title, description and text in it. AI assistants and crawlers that don't run scripts read the docs from it.
 */
function docsHtml(): Plugin {
  const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
  return {
    name: 'docs-html',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const index = bundle['index.html']
      if (index?.type !== 'asset') throw new Error('docs-html: there is no index.html to start from')
      const html = String(index.source)
      for (const d of DOCS) {
        const url = `https://klyro.usestakesync.xyz${docPath(d)}`
        const swaps: [RegExp, string][] = [
          [/<title>[^<]*<\/title>/, `<title>${attr(d.title)} | Klyro docs</title>\n    <link rel="canonical" href="${url}" />\n    <link rel="alternate" type="text/markdown" href="${docText(d)}" title="This page as plain text" />`],
          [/(<meta name="description" content=")[^"]*/, `$1${attr(d.intro)}`],
          [/(<meta (?:property="og:title"|name="twitter:title") content=")[^"]*/g, `$1${attr(d.title)} | Klyro docs`],
          [/(<meta (?:property="og:description"|name="twitter:description") content=")[^"]*/g, `$1${attr(d.intro)}`],
          [/(<meta property="og:url" content=")[^"]*/, `$1${url}`],
          [/<noscript>[\s\S]*<\/noscript>/, `<noscript>\n${docHtml(d)}\n</noscript>`],
        ]
        const page = swaps.reduce((out, [find, put]) => {
          if (out.search(find) < 0) throw new Error(`docs-html: ${find} is not in index.html`)
          return out.replace(find, (...m) => put.replace('$1', typeof m[1] === 'string' ? m[1] : ''))
        }, html)
        this.emitFile({ type: 'asset', fileName: `docs-html/${d.slug || 'get-started'}.html`, source: page })
      }
    },
  }
}

export default defineConfig(({ isSsrBuild }) => ({
  // The second build (src/prerender.tsx) only renders the public pages' text: it writes no files of its own.
  plugins: [react(), tailwindcss(), ...(isSsrBuild ? [] : [changelogText(), docsText(), docsHtml()])],
  ...(isSsrBuild ? { publicDir: false as const, ssr: { noExternal: true as const } } : {}),
  server: {
    port: Number(process.env.KLYRO_WEB_PORT ?? 5180),
    proxy: { '/api': { target: process.env.KLYRO_API_TARGET ?? 'http://127.0.0.1:8787', rewrite: (p) => p.replace(/^\/api/, '') } },
  },
}))

import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, type Plugin } from 'vite'
import { CHANGELOG, POLICY } from './src/lib/changelog.ts'
import { DOCS, docMarkdown, docText } from './src/lib/docs.ts'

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
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), changelogText(), docsText()],
  server: {
    port: Number(process.env.KLYRO_WEB_PORT ?? 5180),
    proxy: { '/api': { target: process.env.KLYRO_API_TARGET ?? 'http://127.0.0.1:8787', rewrite: (p) => p.replace(/^\/api/, '') } },
  },
})

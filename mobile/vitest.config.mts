import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url))
export default defineConfig({
  plugins: [
    {
      // Shared files sit outside this package: their libraries come from here.
      name: 'libraries-from-here',
      enforce: 'pre',
      resolveId(id, from) {
        if (/^@(noble|scure|stellar)\//.test(id) && from && !from.startsWith(at('.'))) return this.resolve(id, at('./package.json'), { skipSelf: true })
      },
    },
  ],
  resolve: {
    alias: [
      { find: '@klyro/sdk/login', replacement: at('../sdk/src/login.ts') },
      { find: '@klyro/sdk/verify/stellar', replacement: at('../sdk/src/verify-stellar.ts') },
      { find: /^@klyro\/web\//, replacement: at('../frontend/src/lib/') },
      { find: /^@\//, replacement: at('./src/') },
    ],
  },
  test: { include: ['test/**/*.test.ts'], environment: 'node' },
})

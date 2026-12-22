import { defineConfig } from 'vitest/config'

/** Stellar tests: no Solana validator. Unit tests run offline; e2e.test.ts uses Stellar testnet. */
export default defineConfig({
  test: {
    include: ['test/stellar/**/*.test.ts'],
    globalSetup: ['test/stellar/setup.ts'],
    fileParallelism: false,
    testTimeout: 180_000,
    hookTimeout: 180_000,
    env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' },
  },
})

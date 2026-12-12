/**
 * Keeps the assistant's memory in step with the code: every chain the server can run
 * (chains/adapters.ts) must be explained in service/assistant/memory.ts. Fees, limits and on/off
 * switches are read live (service/assistant/facts.ts), so only the words need updating here.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MEMORY } from '../../src/service/assistant/memory'

const NAMES: Record<string, string> = { evm: 'EVM' }

describe('assistant memory', () => {
  it('names every chain in chains/adapters.ts', () => {
    const src = readFileSync(join(__dirname, '../../src/chains/adapters.ts'), 'utf8')
    const chains = [...new Set([...src.matchAll(/chain: '([a-z]+)'/g)].map((m) => m[1]))]
    expect(chains.length).toBeGreaterThan(0)
    for (const c of chains) expect(MEMORY.toLowerCase(), `add "${c}" to service/assistant/memory.ts`).toContain((NAMES[c] ?? c).toLowerCase())
  })
  it('never claims what Klyro does not have', () => {
    expect(MEMORY).not.toMatch(/\bMCP\b/)
    expect(MEMORY).not.toMatch(/\baudited by\b/i)
  })
})

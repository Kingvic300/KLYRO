/** A coin's description from CoinGecko ends on a whole sentence, never mid-word. */
import { describe, expect, it } from 'vitest'
const { text } = await import('../../src/market-data/providers/coingecko.provider')

describe('coin description', () => {
  it('keeps short text whole, without tags or entities', () => {
    expect(text('<p>Fast &amp; cheap.</p>')).toBe('Fast & cheap.')
  })
  it('cuts long text at the last full sentence', () => {
    const long = 'One sentence here. '.repeat(100) + 'Developers can immediately tap into the ecosystem'
    const out = text(long, 120)
    expect(out.endsWith('.')).toBe(true)
    expect(out.length).toBeLessThanOrEqual(120)
  })
  it('falls back to a whole word with an ellipsis', () => {
    expect(text('a'.repeat(30) + ' ' + 'b'.repeat(30) + ' ' + 'c'.repeat(80), 100)).toBe(`${'a'.repeat(30)} ${'b'.repeat(30)}…`)
  })
})

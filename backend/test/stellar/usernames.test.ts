/** Username rules (offline). */
import { describe, expect, it } from 'vitest'
import { normalizeUsername } from '../../src/service/stellar/usernames'

describe('usernames', () => {
  it('lowercases and strips a leading @', () => {
    expect(normalizeUsername('@Tolu_A')).toEqual({ ok: true, name: 'tolu_a' })
    expect(normalizeUsername('  ada99 ')).toEqual({ ok: true, name: 'ada99' })
  })
  it('refuses bad lengths, characters and underscores', () => {
    for (const bad of ['ab', 'a'.repeat(21), 'tolu.a', 'tolu-a', 'tö lu', '_tolu', 'tolu_', 'to__lu', '']) expect(normalizeUsername(bad).ok).toBe(false)
  })
  it('refuses names that pose as Klyro or a role', () => {
    for (const r of ['klyro', 'KlyroSupport', 'support', 'admin', 'official']) expect(normalizeUsername(r).ok).toBe(false)
  })
})

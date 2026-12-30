/** Wallets that make themselves at sign-in (frontend/src/lib/autoWallets.ts, autoAsk.ts): only after two sign-ins agree, never over one that is there. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const at: { btc: string | null; sol: string | null; gno: string | null; solOn: boolean } = { btc: null, sol: null, gno: null, solOn: true }
const calls: string[] = []
vi.mock('../../../frontend/src/lib/stellar', () => ({
  btc: { get: async () => ({ enabled: true, address: at.btc }), register: async (_: string, a: string) => (calls.push('btc'), (at.btc = a), { enabled: true, address: a }) },
  sol: { get: async () => ({ enabled: at.solOn, address: at.sol }), register: async (_: string, a: string) => (calls.push('sol'), (at.sol = a), { enabled: true, address: a }) },
  gnoWallet: { get: async () => ({ address: at.gno }), register: async (_: string, a: string) => (calls.push('gno'), (at.gno = a), { address: a }) },
}))
vi.mock('../../../frontend/src/lib/gnoLite', () => ({ gnoStoreKey: (w: string) => `klyro.gno.${w}`, keepGnoAddress: () => {} }))
vi.mock('../../../frontend/src/lib/solanaWallet', () => ({ rememberOwnSolana: () => {} }))
const kept = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) })
vi.stubGlobal('PublicKeyCredential', class {})
const phone = { credentials: {}, userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile', maxTouchPoints: 5 }
vi.stubGlobal('navigator', phone)
// By name, so the server's typecheck does not follow them into the app's own settings (import.meta.env).
const LIB = new URL('../../../frontend/src/lib', import.meta.url).pathname
type Secrets = { btc: Uint8Array; gno: Uint8Array }
const { makeWallets, addressesFrom, noteNew }: { makeWallets: (w: string, c: string, s: Secrets) => Promise<void>; addressesFrom: (s: Secrets) => { btc: string; sol: string; gno: string }; noteNew: (c: string, s: Secrets) => void } = await import(`${LIB}/autoWallets.ts`)
const { alsoMakeWallets }: { alsoMakeWallets: (w: string | null, f: (ask?: unknown) => Promise<{ wallet: string; credentialId: string }>) => Promise<void> } = await import(`${LIB}/autoAsk.ts`)

const secrets = (n = 1) => ({ btc: new Uint8Array(32).fill(n), gno: new Uint8Array(32).fill(n + 100) })
beforeEach(() => {
  Object.assign(at, { btc: null, sol: null, gno: null, solOn: true })
  calls.length = 0
  kept.clear()
  vi.stubGlobal('navigator', phone)
})

describe('making them', () => {
  it('waits for a second sign-in that gives the same addresses, then makes all three and stops asking', async () => {
    await makeWallets('C1', 'p1', secrets())
    expect(calls).toEqual([])
    await makeWallets('C1', 'p1', secrets())
    expect(at).toMatchObject(addressesFrom(secrets()))
    expect(kept.get('klyro.auto.done.C1')).toBe('1')
  })
  it('makes them at the first sign-in when signup already gave the same addresses', async () => {
    noteNew('p1', secrets())
    expect(calls).toEqual([])
    await makeWallets('C1', 'p1', secrets())
    expect(calls.sort()).toEqual(['btc', 'gno', 'sol'])
  })
  it('makes nothing for a passkey whose secret changes', async () => {
    for (const n of [1, 2, 3]) await makeWallets('C1', 'p1', secrets(n))
    expect(calls).toEqual([])
  })
  it('does not take one passkey for another', async () => {
    await makeWallets('C1', 'p1', secrets())
    await makeWallets('C1', 'p2', secrets(2))
    expect(calls).toEqual([])
  })
  it('gives a wallet that has this Bitcoin address its Solana one at the first sign-in', async () => {
    at.btc = addressesFrom(secrets()).btc
    await makeWallets('C1', 'p1', secrets())
    expect(calls).toEqual(['sol'])
  })
  it('leaves addresses made by another passkey alone, and makes no Solana one from the wrong key', async () => {
    Object.assign(at, { btc: 'bc1other', gno: 'g1other' })
    await makeWallets('C1', 'p1', secrets())
    await makeWallets('C1', 'p1', secrets())
    expect(calls).toEqual([])
  })
  it('keeps asking while Solana is off, so it is made once it is on', async () => {
    at.solOn = false
    await makeWallets('C1', 'p1', secrets())
    await makeWallets('C1', 'p1', secrets())
    expect(calls.sort()).toEqual(['btc', 'gno'])
    expect(kept.has('klyro.auto.done.C1')).toBe(false)
  })
  it('stores addresses only and wipes the secrets', async () => {
    const s = secrets()
    await makeWallets('C1', 'p1', s)
    expect([...s.btc, ...s.gno].every((b) => b === 0)).toBe(true)
    expect(JSON.parse(kept.get('klyro.auto.seen.p1')!)).toEqual(addressesFrom(secrets()))
  })
})

describe('asking', () => {
  const asked = async (wallet: string | null = 'C1') => {
    let ask: unknown
    await alsoMakeWallets(wallet, async (a) => ((ask = a), { wallet: 'C1', credentialId: 'p1' }))
    return !!ask
  }
  it('asks on a phone, not on a computer, and not once all are made', async () => {
    expect(await asked()).toBe(true)
    kept.set('klyro.auto.done.C1', '1')
    expect(await asked()).toBe(false)
    kept.clear()
    vi.stubGlobal('navigator', { credentials: {}, userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', maxTouchPoints: 0 })
    expect(await asked()).toBe(false)
  })
  it('signs in plainly after a prompt that failed', async () => {
    await expect(alsoMakeWallets('C1', async () => { throw new Error('no') })).rejects.toThrow('no')
    expect(await asked()).toBe(false)
    expect(await asked()).toBe(true)
  })
})

/** The last guard before a fingerprint: this phone refuses to sign anything but what was asked for. */
import { Keypair } from '@stellar/stellar-sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fromB64url } from '@klyro/web/bytes'

const get = vi.hoisted(() => vi.fn())
vi.mock('react-native-passkey', () => ({ Passkey: { get, create: vi.fn(), isSupported: () => true } }))
vi.mock('expo-crypto', () => ({ getRandomValues: (b: Uint8Array) => b, randomUUID: () => 'id' }))
vi.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0 }))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))
const calls = vi.hoisted(() => ({ submit: vi.fn(), config: vi.fn() }))
vi.mock('@/lib/klyro', () => ({ klyro: calls }))

import { publicKeyOf } from '@/lib/attestation'
import { Cancelled } from '@/lib/passkey'
import { checkPrepared, signPrepared } from '@/lib/sign'
import type { Prepared, StellarAction } from '@/lib/types'
import { ATTESTATION, POINT } from '../preview/fake'
import { ACCOUNT, build, USDC_ISSUER } from '../preview/prepare'

const bob = Keypair.random().publicKey()
const mallory = Keypair.random().publicKey()
const klyroFees = Keypair.random().publicKey()
const cfg = { enabled: true, network: 'testnet' as const, paymaster: klyroFees, usdcIssuer: USDC_ISSUER }
const send: StellarAction = { type: 'transfer', asset: 'USDC', to: bob, amount: '25' }
const who = { address: ACCOUNT, publicKey: 'pk', credentialId: 'cred' }
const ready = async (o: Parameters<typeof build>[0]): Promise<Prepared> => ({ id: 'p1', blocked: false, preview: {} as never, ...(await build(o)) })

beforeEach(() => {
  vi.clearAllMocks()
  calls.config.mockResolvedValue(cfg)
  get.mockResolvedValue({ id: 'cred', rawId: 'cred', response: { authenticatorData: 'AA==', clientDataJSON: 'a+/b', signature: 'cc' } })
})
describe('signing', () => {
  it('takes the payment that was asked for, with Klyro’s fee', async () => {
    const r = checkPrepared(await ready({ move: { asset: 'USDC', to: bob, amount: '25' }, fee: { asset: 'USDC', to: klyroFees, amount: '0.01' } }), ACCOUNT, send, cfg)
    expect(r.outflows).toContainEqual({ asset: 'USDC', to: bob, amount: '25' })
    expect(r.fees).toEqual([{ asset: 'USDC', to: klyroFees, amount: '0.01' }])
  })
  it.each([
    ['another person', { move: { asset: 'USDC', to: mallory, amount: '25' } }],
    ['another amount', { move: { asset: 'USDC', to: bob, amount: '26' } }],
    ['another coin', { move: { asset: 'XLM', to: bob, amount: '25' } }],
    ['a fee to a stranger', { move: { asset: 'USDC', to: bob, amount: '25' }, fee: { asset: 'USDC', to: mallory, amount: '0.01' } }],
    ['something else entirely', { self: 'unlock' }],
  ])('refuses %s, without asking for a fingerprint', async (_n, o) => {
    await expect(signPrepared(await ready(o), who, send)).rejects.toMatchObject({ code: 'payload_mismatch' })
    expect(get).not.toHaveBeenCalled()
  })
  it('on mainnet, refuses a fee address the server names', async () => {
    const p = await ready({ move: { asset: 'USDC', to: bob, amount: '25' }, fee: { asset: 'USDC', to: klyroFees, amount: '0.01' } })
    expect(() => checkPrepared(p, ACCOUNT, send, { ...cfg, network: 'mainnet' })).toThrow()
  })
  it('refuses a blocked payment, and one it can’t check', async () => {
    const p = await ready({ move: { asset: 'USDC', to: bob, amount: '25' } })
    await expect(signPrepared({ ...p, blocked: true }, who, send)).rejects.toMatchObject({ code: 'blocked' })
    await expect(signPrepared({ ...p, entry: null }, who, send)).rejects.toMatchObject({ code: 'unverifiable' })
  })
  it('signs the exact payload with this account’s passkey, and sends only when told', async () => {
    const p = await ready({ move: { asset: 'USDC', to: bob, amount: '25' } })
    const go = await signPrepared(p, who, send)
    const asked = get.mock.calls[0]![0]
    expect(btoa(String.fromCharCode(...fromB64url(asked.challenge)))).toBe(p.payload)
    expect(asked).toMatchObject({ rpId: 'klyro.usestakesync.xyz', userVerification: 'required', allowCredentials: [{ id: 'cred' }] })
    expect(calls.submit).not.toHaveBeenCalled()
    await go()
    // iPhones and Androids give different base64: the server takes one.
    expect(calls.submit).toHaveBeenCalledWith('p1', 'pk', { credentialId: 'cred', authenticatorData: 'AA', clientDataJSON: 'a-_b', signature: 'cc' })
  })
  it('tells a closed prompt from a failure', async () => {
    get.mockRejectedValue({ error: 'UserCancelled', message: 'x' })
    await expect(signPrepared(await ready({ move: { asset: 'USDC', to: bob, amount: '25' } }), who, send)).rejects.toBeInstanceOf(Cancelled)
  })
})
it('reads the public key a phone made', () => {
  const k = publicKeyOf(ATTESTATION)
  expect([...k]).toEqual([2 + (POINT[63]! & 1), ...POINT.slice(0, 32)])
})

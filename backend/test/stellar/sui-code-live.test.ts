/**
 * The recovery code on Sui, against Sui's real devnet with software passkeys: named on a wallet's address, then used after every
 * device is lost, to give the same address to a new one. Slow and needs the internet, so only with SUI_LIVE=1.
 */
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519'
import { requestSuiFromFaucetV2, getFaucetHost } from '@mysten/sui/faucet'
import { checkSuiTransfer, suiMultisig } from '@klyro/sdk/verify/sui'
import type { Ctx } from '../../src/configuration/context'
import { createApp } from '../../src/app'
import { aliasesOf } from '../../src/gateway/sui-alias'
import { balances, suiNet } from '../../src/gateway/sui'
import { vaultMessage } from '../../src/service/recovery-code.service'
import { sha256 } from '../../src/utils/encoding'
import { evmOwnerOf, newCode, readCode, signSuiWithCode, suiOwnerOf, vaultId } from '../../../frontend/src/lib/recoveryKey'
import { ORIGIN, VirtualPasskey, closeCtx, testCtx } from '../helpers'

const chain = vi.hoisted(() => ({ passkeys: [] as string[] }))
const state = () => ({ exists: true, passkeys: chain.passkeys, recoveryConfig: null, recovery: null })
vi.mock('../../src/service/stellar/state', async (orig) => ({ ...(await orig<object>()), walletKeys: async () => state(), readKeys: async () => state(), readAccount: async () => state() }))
vi.mock('../../src/service/stellar/net', async (orig) => ({ ...(await orig<object>()), stellarNet: () => ({ name: 'testnet' }) }))
vi.mock('../../src/service/stellar/locks', async (orig) => ({ ...(await orig<object>()), assertNotLocked: async () => {} }))

const LIVE = process.env.SUI_LIVE === '1'
const W = StrKey.encodeContract(Keypair.random().rawPublicKey())
const [lost, found] = [new VirtualPasskey(), new VirtualPasskey()]
import { uncompressed } from '../../src/service/stellar/core'
const full = (k: VirtualPasskey) => Buffer.from(uncompressed(k.publicKey)).toString('base64')
const home = suiMultisig([lost.publicKey]).address
const next = suiMultisig([found.publicKey]).address
const secret = readCode(newCode())!
const code = suiOwnerOf(secret)
const sponsor = new Ed25519Keypair()

describe.runIf(LIVE)('a recovery code on Sui devnet', () => {
  let ctx: Ctx
  let app: ReturnType<typeof createApp>
  const post = async (path: string, body: unknown, method = 'POST') => {
    const r = await app.request(path, { method, headers: { origin: ORIGIN, 'x-test-ip': '10.7.0.1', 'content-type': 'application/json', authorization: 'Bearer suicode' }, body: JSON.stringify(body) })
    const j = (await r.json()) as any
    if (r.status >= 300) throw new Error(`${path} ${r.status} ${JSON.stringify(j)}`)
    return j
  }
  const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'))
  const digest = (b64url: string) => new Uint8Array(Buffer.from(b64url, 'base64url'))
  const byPasskey = (p: any, k: VirtualPasskey) => post('/v1/sui/submit', { id: p.id, publicKey: full(k), assertion: k.assert(digest(p.challenge)) })
  /** What the phone checks before it signs. */
  const agreed = (p: any, alias: { signer: string | null; code?: string | null }) =>
    checkSuiTransfer({ txBytes: bytes(p.txBytes), challenge: digest(p.challenge), sender: home, to: p.fee.to, asset: p.asset, amount: BigInt(p.fee.units), network: 'devnet', alias })

  beforeAll(async () => {
    ctx = await testCtx({ SUI_KEEP_ADDRESS: '1', SUI_NETWORK: 'devnet', SUI_SPONSOR_SECRET: sponsor.getSecretKey() })
    app = createApp(ctx)
    await ctx.redis.set('st:tok:' + createHash('sha256').update('suicode').digest('hex'), W, 'EX', 600)
    chain.passkeys = [full(lost)]
    for (const recipient of [sponsor.toSuiAddress(), home]) await requestSuiFromFaucetV2({ host: getFaucetHost('devnet'), recipient })
    for (let i = 0; i < 30 && Number((await balances(suiNet(ctx)!, home)).SUI) === 0; i++) await new Promise((r) => setTimeout(r, 1000))
  }, 60_000)
  afterAll(async () => {
    if (!ctx) return
    for (const t of ['recovery_vaults', 'sui_code_owners', 'sui_homes', 'sui_accounts']) await ctx.db.query(`delete from ${t} where wallet = $1`, [W])
    await ctx.db.query('delete from stellar_events where address = $1', [W])
    await app.close()
    await closeCtx(ctx)
  })

  it('opens the same address on a new device after every device is lost', async () => {
    const n = suiNet(ctx)!
    const v = { id: vaultId(secret), evmOwner: evmOwnerOf(secret), ciphertext: 'c'.repeat(80), btc: false, gno: false, suiOwner: code }
    const at = Date.now()
    await post(`/v1/stellar/accounts/${W}/recovery-code`, { ...v, at, publicKey: full(lost), assertion: lost.assert(sha256(vaultMessage('save', W, at, v))) }, 'PUT')

    // Two approvals name the code on the address.
    const one = await post(`/v1/stellar/accounts/${W}/sui/recovery`, { publicKey: full(lost), owner: code })
    await agreed(one, { signer: null })
    await byPasskey(one, lost)
    const two = await post(`/v1/stellar/accounts/${W}/sui/recovery`, { publicKey: full(lost), owner: code })
    await agreed(two, { signer: home, code })
    await byPasskey(two, lost)
    expect(await aliasesOf(n, home)).toEqual([home, code])
    expect((await post(`/v1/stellar/accounts/${W}/sui/recovery`, { publicKey: full(lost), owner: code })).done).toBe(true)

    // The owner still sends as before.
    const to = new Ed25519Keypair().toSuiAddress()
    await byPasskey(await post('/v1/sui/prepare', { publicKey: full(lost), wallet: W, to, asset: 'SUI', amount: '0.1' }), lost)
    expect(Number((await balances(n, to)).SUI)).toBe(0.1)

    // Every device lost; the account on Stellar was recovered to a new one.
    chain.passkeys = [full(found)]
    const open = await post('/v1/recovery-code/open', { id: v.id })
    expect(open.sui).toMatchObject([{ address: home, inSync: false }])
    const back = await post('/v1/recovery-code/sui/prepare', { id: v.id, address: home })
    await agreed(back, { signer: next, code })
    const other = readCode(newCode())!
    await expect(post('/v1/recovery-code/sui/submit', { id: back.id, signature: signSuiWithCode(other, digest(back.challenge)) })).rejects.toThrow(/401/)
    const again = await post('/v1/recovery-code/sui/prepare', { id: v.id, address: home })
    await post('/v1/recovery-code/sui/submit', { id: again.id, signature: signSuiWithCode(secret, digest(again.challenge)) })
    expect(await aliasesOf(n, home)).toEqual([next, code])

    // Same address, new device; the lost one is refused by Sui itself.
    const send = await post('/v1/sui/prepare', { publicKey: full(found), wallet: W, to, asset: 'SUI', amount: '0.1' })
    expect(send.sender).toBe(home)
    await byPasskey(send, found)
    expect(Number((await balances(n, to)).SUI)).toBe(0.2)

    // Or the code moves the money out.
    const out = await post('/v1/recovery-code/sui/prepare', { id: v.id, address: home, to, asset: 'SUI' })
    await checkSuiTransfer({ txBytes: bytes(out.txBytes), challenge: digest(out.challenge), sender: home, to, asset: 'SUI', amount: BigInt(Math.round(Number(out.amount) * 1e9)), network: 'devnet', fee: { to: out.fee.to, amount: BigInt(out.fee.units) } })
    await post('/v1/recovery-code/sui/submit', { id: out.id, signature: signSuiWithCode(secret, digest(out.challenge)) })
    expect(Number((await balances(n, home)).SUI)).toBe(0)
  }, 120_000)
})

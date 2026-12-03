/**
 * Sui end to end (devnet: its faucet accepts automated requests; testnet's no longer does): a passkey's native Sui address sends SUI with gas paid by Klyro's
 * sponsor, through the API (dry run -> passkey -> sponsor co-sign -> execute).
 *   SUI_E2E=1 npx vitest run -c vitest.stellar.config.ts test/stellar/sui.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519'
import { getFaucetHost, requestSuiFromFaucetV2 } from '@mysten/sui/faucet'
import { loadConfig } from '../../src/configuration/config'
import { buildCtx } from '../../src/configuration/bootstrap'
import { createApp } from '../../src/app'
import type { Ctx } from '../../src/configuration/context'
import { b64, decodeB64 } from '../../src/utils/encoding'
import { balances, suiAddress, suiNet } from '../../src/gateway/sui'
import { VirtualPasskey } from '../virtual-passkey'

const run = process.env.SUI_E2E === '1'

describe.skipIf(!run)('Sui on devnet', () => {
  let ctx: Ctx
  let app: ReturnType<typeof createApp>
  const pk = new VirtualPasskey()
  const sponsor = Ed25519Keypair.generate()
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-test-ip': '10.0.0.9' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: r.status, json: (await r.json()) as Record<string, any> }
  }

  beforeAll(async () => {
    const cfg = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6391/13', WORKERS: '0', PAYMASTER_SIGNER: 'none', GUARDIAN_SIGNER: 'none', SUI_SPONSOR_SECRET: sponsor.getSecretKey(), SUI_NETWORK: 'devnet', DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://localhost/klyro_test' } as NodeJS.ProcessEnv)
    ctx = await buildCtx(cfg, { email: null })
    app = createApp(ctx)
    const host = getFaucetHost('devnet')
    await requestSuiFromFaucetV2({ host, recipient: sponsor.toSuiAddress() })
    await requestSuiFromFaucetV2({ host, recipient: suiAddress(pk.publicKey) })
    for (let i = 0; i < 30; i++) {
      const b = await balances(suiNet(ctx)!, suiAddress(pk.publicKey))
      if (Number(b.SUI) > 0) break
      await new Promise((r) => setTimeout(r, 2000))
    }
  })
  afterAll(async () => {
    await Promise.allSettled([ctx?.db.end(), ctx?.redis.quit()])
  })

  it('sends SUI from a passkey address, gas paid by Klyro', async () => {
    const pub = b64(pk.publicKey)
    const acct = await call('GET', `/v1/sui/account?publicKey=${encodeURIComponent(pub)}`)
    expect(acct.json.address).toBe(suiAddress(pk.publicKey))
    const before = Number(acct.json.balances.SUI)
    expect(before).toBeGreaterThan(0)
    const to = Ed25519Keypair.generate().toSuiAddress()

    const p = await call('POST', '/v1/sui/prepare', { publicKey: pub, to, asset: 'SUI', amount: '0.1' })
    expect(p.json.blocked).toBe(false)
    expect(p.json.preview.effects).toEqual([{ asset: 'SUI', delta: '-0.1' }]) // from the dry run: no gas taken from the user
    const s = await call('POST', '/v1/sui/submit', { id: p.json.id, publicKey: pub, assertion: pk.assert(decodeB64(p.json.challenge)) })
    expect(s.status).toBe(200)
    expect(s.json.digest).toMatch(/^[1-9A-HJ-NP-Za-km-z]{43,44}$/)
    const after = await balances(suiNet(ctx)!, acct.json.address)
    expect(Number(after.SUI)).toBeCloseTo(before - 0.1, 6) // exactly 0.1 less: Klyro paid the gas
    expect(Number((await balances(suiNet(ctx)!, to)).SUI)).toBeCloseTo(0.1, 9)

    const over = await call('POST', '/v1/sui/prepare', { publicKey: pub, to, asset: 'SUI', amount: '100000' })
    expect(over.json.preview.risks.map((r: { code: string }) => r.code)).toContain('balance')
    // Another key's signature is refused before anything is sent.
    const p2 = await call('POST', '/v1/sui/prepare', { publicKey: pub, to, asset: 'SUI', amount: '0.01' })
    const forged = await call('POST', '/v1/sui/submit', { id: p2.json.id, publicKey: pub, assertion: new VirtualPasskey().assert(decodeB64(p2.json.challenge)) })
    expect(forged.status).toBe(401)
  })
})

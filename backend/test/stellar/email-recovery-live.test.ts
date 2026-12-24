/**
 * Email recovery on Stellar testnet, against the real account contract: a wallet adds the email guardian with its
 * passkey, an emailed code approves a new device, and (RECOVERY_WAIT=1, about 11 minutes) the new device takes over.
 *
 *   STELLAR_E2E=1 TEST_DATABASE_URL=... npx vitest run -c vitest.stellar.config.ts test/stellar/email-recovery-live.test.ts
 */
import { expect, it } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'
import { MemoryProvider } from '../../src/gateway/email'
import { createAccount, passkeySignature, paymasterInvoke, prepare, submit, uncompressed } from '../../src/service/stellar/core'
import { build } from '../../src/service/stellar/actions'
import { findAndSend, verifyEmailRecovery } from '../../src/service/stellar/email-recovery'
import { stellarNet } from '../../src/service/stellar/net'
import { readAccount } from '../../src/service/stellar/state'
import { normalizeSignature } from '../../src/service/auth/webauthn'
import { b64, decodeB64 } from '../../src/utils/encoding'
import { closeCtx, RP_ID, testCtx, VirtualPasskey } from '../helpers'

it.skipIf(process.env.STELLAR_E2E !== '1')('an emailed code moves a wallet to a new device', async () => {
  const paymaster = Keypair.random()
  const guardian = Keypair.random()
  // Friendbot is often unreachable; only this funding step is tried again.
  const fund = async (k: Keypair) => {
    for (let i = 0; i < 20; i++) {
      if (await fetch(`https://friendbot.stellar.org/?addr=${k.publicKey()}`).then((r) => r.ok, () => false)) return
      await new Promise((r) => setTimeout(r, 5000))
    }
    throw new Error('Friendbot did not fund the test account')
  }
  await Promise.all([fund(paymaster), fund(guardian)])
  const mail = new MemoryProvider()
  const ctx = await testCtx({ EMAIL_PROVIDER: 'console', STELLAR_NETWORK: 'testnet', STELLAR_FACTORY_ID: 'CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ', STELLAR_PAYMASTER_SECRET: paymaster.secret(), STELLAR_EMAIL_GUARDIAN_SECRET: guardian.secret() }, { email: mail })
  const n = stellarNet(ctx)!
  const lost = new VirtualPasskey()
  const fresh = new VirtualPasskey()
  let wallet = ''
  try {
    wallet = (await createAccount(n, uncompressed(lost.publicKey), RP_ID)).address
    const c = build(n, wallet, { type: 'set_recovery', guardians: [guardian.publicKey()], threshold: 1, timelockSecs: 600 })
    const p = await prepare(n, wallet, c.contract, c.fn, c.args)
    const a = lost.assert(p.payload)
    await submit(n, p, passkeySignature(uncompressed(lost.publicKey), decodeB64(a.authenticatorData), decodeB64(a.clientDataJSON), normalizeSignature(decodeB64(a.signature))!))
    await ctx.db.query('insert into email_guardians (wallet, email) values ($1, $2)', [wallet, `live-${wallet}@example.com`])

    await findAndSend(ctx, 'live-request', { email: `live-${wallet}@example.com`, publicKey: b64(fresh.publicKey), credentialId: fresh.credentialId })
    const code = /(\d{6})/.exec(mail.sent.at(-1)!.text)![1]!
    expect(await verifyEmailRecovery(ctx, 'live-ip', { id: 'live-request', code })).toEqual({ wallet })
    const st = await readAccount(n, wallet)
    expect(st.recovery).toMatchObject({ newKey: b64(uncompressed(fresh.publicKey)), approvals: [guardian.publicKey()] })
    expect(st.recovery!.executableAt).toBeGreaterThan(Date.now() / 1000 + 500)
    // Asked again: nothing is sent twice.
    expect(await verifyEmailRecovery(ctx, 'live-ip', { id: 'live-request', code })).toEqual({ wallet })
    await expect(paymasterInvoke(n, wallet, 'execute_recovery', [])).rejects.toThrow()

    if (process.env.RECOVERY_WAIT === '1') {
      await new Promise((r) => setTimeout(r, 625_000))
      await paymasterInvoke(n, wallet, 'execute_recovery', [])
      expect((await readAccount(n, wallet)).passkeys).toEqual([b64(uncompressed(fresh.publicKey))])
    }
  } finally {
    await ctx.db.query('delete from email_guardians where wallet = $1', [wallet])
    await ctx.db.query('delete from email_codes where stellar_address = $1', [wallet])
    await ctx.redis.del('rcm:req:live-request', 'rcm:ok:live-request')
    await closeCtx(ctx)
  }
}, 900_000)

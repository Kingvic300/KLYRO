import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Klyro, memoryStorage, deriveAccount, associatedTokenAddress, USDC, isAddress } from '../dist/index.js'
import { verifyApproval } from '../dist/server.js'
import { createBrowserKey, signWithPasskey } from '../dist/passkey.js'
import { fromB64, toB64 } from '../dist/bytes.js'

const klyro = () => new Klyro({ cluster: 'devnet', storage: memoryStorage(), rpId: 'localhost' })

test('derives a stable smart account and vault', () => {
  const key = new Uint8Array(33).fill(7); key[0] = 2
  const a = deriveAccount(key), b = deriveAccount(key)
  assert.deepEqual(a, b)
  assert.ok(isAddress(a.address) && isAddress(a.vault))
  assert.notEqual(a.address, a.vault)
})

test('associated token address is a valid off-curve address', () => {
  const ata = associatedTokenAddress('11111111111111111111111111111111', USDC.devnet.mint)
  assert.ok(isAddress(ata))
})

test('PIN wallet: prepare, explain, risk checks', async () => {
  const k = klyro()
  const w = await k.connect({ method: 'pin', pin: '2580', create: true, label: 'Test' })
  assert.equal(w.signerKind, 'browser')
  const ok = w.prepare.transfer({ to: 'Fw1ETanDZafof7xEULsnq9UY6o71Tpds89tNwPkWLb1v', amount: 20 })
  const e = ok.explain()
  assert.equal(e.title, 'Send 20 USDC')
  assert.equal(e.blocked, false)
  assert.equal(e.instructions[0].name, 'verify')
  assert.equal(e.instructions[1].data.inner, 'spl_token::transfer_checked')
  // browser keys are capped at 100 USDC per transfer
  assert.equal(w.prepare.transfer({ to: 'Fw1ETanDZafof7xEULsnq9UY6o71Tpds89tNwPkWLb1v', amount: 150 }).blocked, true)
  assert.equal(w.prepare.transfer({ to: '11111111111111111111111111111111', amount: 1 }).blocked, true)
  assert.equal(w.prepare.transfer({ to: 'nope', amount: 1 }).blocked, true)
})

test('sign with a PIN key, then the server verifies the approval', async () => {
  const signer = await createBrowserKey('Server test', '2580')
  const message = new TextEncoder().encode('{"domain":"klyro:execute:v1","nonce":"n1"}')
  const a = await signWithPasskey(signer, message, '2580')
  const approval = {
    message: toB64(message),
    credentialId: a.credentialId,
    publicKey: signer.publicKey,
    authenticatorData: toB64(a.authenticatorData),
    clientDataJSON: toB64(a.clientDataJSON),
    signature: toB64(a.signatureRaw),
  }
  const good = await verifyApproval(approval, { origins: ['https://localhost'], rpId: 'localhost' })
  assert.equal(good.ok, true, JSON.stringify(good.checks))

  const tampered = { ...approval, message: toB64(new TextEncoder().encode('{"domain":"klyro:execute:v1","nonce":"n2"}')) }
  const bad = await verifyApproval(tampered, { origins: ['https://localhost'], rpId: 'localhost' })
  assert.equal(bad.ok, false)
  assert.equal(bad.checks.find((c) => c.id === 'challenge').ok, false)

  const wrongOrigin = await verifyApproval(approval, { origins: ['https://evil.example'], rpId: 'localhost' })
  assert.equal(wrongOrigin.ok, false)
})

test('wrong PIN is refused', async () => {
  const signer = await createBrowserKey('Pin test', '2580')
  await assert.rejects(() => signWithPasskey(signer, new Uint8Array([1]), '9999'), /Wrong PIN/)
})

test('backup and restore round-trip', async () => {
  const k = klyro()
  const w = await k.connect({ method: 'pin', pin: '2580', create: true })
  const r = await klyro().restore(w.backup(), '2580')
  assert.equal(r.address, w.address)
})

import { verifyWebhook } from '../dist/connect-server.js'
import { createHmac } from 'node:crypto'
test('verifyWebhook accepts a fresh signature and refuses tampering, old timestamps and wrong secrets', () => {
  const body = JSON.stringify({ event: 'payment.confirmed', data: { requestId: 'abc' } })
  const t = Math.floor(Date.now() / 1000)
  const sig = createHmac('sha256', 'whsec_x').update(`${t}.${body}`).digest('hex')
  assert.equal(verifyWebhook(body, `t=${t},v1=${sig}`, 'whsec_x'), true)
  assert.equal(verifyWebhook(body + ' ', `t=${t},v1=${sig}`, 'whsec_x'), false)
  assert.equal(verifyWebhook(body, `t=${t},v1=${sig}`, 'whsec_y'), false)
  const old = t - 3600
  assert.equal(verifyWebhook(body, `t=${old},v1=${createHmac('sha256', 'whsec_x').update(`${old}.${body}`).digest('hex')}`, 'whsec_x'), false)
  assert.equal(verifyWebhook(body, null, 'whsec_x'), false)
})

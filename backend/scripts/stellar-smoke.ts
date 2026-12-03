/**
 * Klyro on Stellar, end to end against a real network (testnet by default):
 * passkey account via the factory, passkey-signed transfer, an on-chain limit refusal,
 * and a session key that pays without the passkey. The paymaster pays every fee.
 *
 *   STELLAR_FACTORY_ID=C... npx tsx scripts/stellar-smoke.ts
 *
 * The paymaster secret comes from STELLAR_PAYMASTER_SECRET, or from the Stellar CLI identity
 * named by STELLAR_PAYMASTER_IDENTITY (default klyro-testnet). It is never printed.
 * The passkey is the test suite's VirtualPasskey (a real P-256 key, not a browser authenticator).
 */
import { execFileSync } from 'node:child_process'
import { ed25519 } from '@noble/curves/ed25519.js'
import { Address, Keypair, Networks, StrKey, nativeToScVal } from '@stellar/stellar-sdk'
import { VirtualPasskey } from '../test/virtual-passkey'
import { normalizeSignature } from '../src/service/auth/webauthn'
import { decodeB64 } from '../src/utils/encoding'
import { balance, batchCalls, createAccount, nativeSac, passkeySignature, paymasterTransfer, prepare, sessionSignature, submit, type StellarNet } from '../src/service/stellar/core'

const secret = process.env.STELLAR_PAYMASTER_SECRET ?? execFileSync('stellar', ['keys', 'show', process.env.STELLAR_PAYMASTER_IDENTITY ?? 'klyro-testnet'], { encoding: 'utf8' }).trim()
const net: StellarNet = {
  rpcUrl: process.env.STELLAR_RPC_URL ?? 'https://soroban-testnet.stellar.org',
  passphrase: process.env.STELLAR_PASSPHRASE ?? Networks.TESTNET,
  factoryId: process.env.STELLAR_FACTORY_ID ?? 'CBIXE5WOXU3KLGXKUOCBL7DVB6IIS6FABDTYDCYQDFJC4JVXO4QZ3KMZ',
  paymaster: Keypair.fromSecret(secret),
}
const XLM = nativeSac(net.passphrase)
const stroops = (xlm: number) => BigInt(Math.round(xlm * 1e7))
const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' })
const addr = (a: string) => new Address(a).toScVal()
const step = (name: string, data: unknown) => console.log(`✔ ${name}`, JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)))
const fees: Record<string, string> = {}

async function withPasskey(pk: VirtualPasskey, account: string, contract: string, fn: string, args: Parameters<typeof prepare>[4]) {
  const p = await prepare(net, account, contract, fn, args)
  const a = pk.assert(p.payload)
  const sig = passkeySignature(pk.publicKey, decodeB64(a.authenticatorData), decodeB64(a.clientDataJSON), normalizeSignature(decodeB64(a.signature))!)
  return submit(net, p, sig)
}

const pk = new VirtualPasskey()
const created = await createAccount(net, pk.publicKey, 'localhost')
const account = created.address
fees.createAccount = created.feeCharged
step('passkey account created by the factory', { account, tx: created.hash, feeStroops: created.feeCharged })

const funded = await paymasterTransfer(net, XLM, account, stroops(10))
step('account funded with 10 XLM', { balance: await balance(net, XLM, account), tx: funded.hash })

const to = net.paymaster.publicKey()
const sent = await withPasskey(pk, account, XLM, 'transfer', [addr(account), addr(to), i128(stroops(1))])
fees.passkeyTransfer = sent.feeCharged
step('1 XLM sent, signed only by the passkey', { balance: await balance(net, XLM, account), tx: sent.hash, feeStroops: sent.feeCharged })

const limited = await withPasskey(pk, account, account, 'set_limit', [addr(XLM), i128(stroops(2)), i128(stroops(3))])
fees.setLimit = limited.feeCharged
const over = await withPasskey(pk, account, XLM, 'transfer', [addr(account), addr(to), i128(stroops(2.5))]).then(
  () => 'accepted (WRONG)',
  (e: Error) => `refused on-chain: ${e.message.slice(0, 90)}`,
)
step('limit of 2 XLM per transfer set by the passkey; 2.5 XLM refused on-chain', { result: over, balance: await balance(net, XLM, account) })

const app = ed25519.utils.randomSecretKey()
const appPub = ed25519.getPublicKey(app)
const ledgerNow = Math.floor(Date.now() / 1000)
const sess = await withPasskey(pk, account, account, 'create_session', [nativeToScVal(appPub, { type: 'bytes' }), addr(XLM), i128(stroops(1.5)), nativeToScVal(BigInt(ledgerNow + 3600), { type: 'u64' }), nativeToScVal(null)])
fees.createSession = sess.feeCharged
const bySession = async (xlm: number) => {
  const p = await prepare(net, account, XLM, 'transfer', [addr(account), addr(to), i128(stroops(xlm))])
  return submit(net, p, sessionSignature(appPub, ed25519.sign(p.payload, app)))
}
const s1 = await bySession(1)
fees.sessionTransfer = s1.feeCharged
const s2 = await bySession(1).then(
  () => 'accepted (WRONG)',
  (e: Error) => `refused on-chain: ${e.message.slice(0, 90)}`,
)
step('session key paid 1 XLM without the passkey; a second 1 XLM (over its 1.5 XLM limit) refused', { sessionKey: StrKey.encodeEd25519PublicKey(Buffer.from(appPub)), tx: s1.hash, second: s2, balance: await balance(net, XLM, account) })

const refused = (p: Promise<unknown>) => p.then(() => 'accepted (WRONG)', (e: Error) => `refused on-chain: ${e.message.slice(0, 70)}`)
const other = net.factoryId // an existing address that is not on the allowlist
await withPasskey(pk, account, account, 'allow', [addr(to)])
await withPasskey(pk, account, account, 'set_allowlist', [nativeToScVal(true)])
const toStranger = await refused(withPasskey(pk, account, XLM, 'transfer', [addr(account), addr(other), i128(stroops(0.1))]))
const toFriend = await withPasskey(pk, account, XLM, 'transfer', [addr(account), addr(to), i128(stroops(0.1))])
step('allowlist on: a transfer to an approved address goes through, to anyone else is refused', { stranger: toStranger, friend: toFriend.hash })

await withPasskey(pk, account, account, 'lock', [])
const lockedPasskey = await refused(withPasskey(pk, account, XLM, 'transfer', [addr(account), addr(to), i128(stroops(0.1))]))
const lockedSession = await refused(bySession(0.1))
await withPasskey(pk, account, account, 'unlock', [])
step('emergency lock refuses the passkey and the session key; the owner unlocks', { passkey: lockedPasskey, session: lockedSession })

await withPasskey(pk, account, account, 'set_allowlist', [nativeToScVal(false)])
const batch = await withPasskey(pk, account, account, 'execute', [batchCalls([
  { contract: XLM, func: 'transfer', args: [addr(account), addr(to), i128(stroops(0.2))] },
  { contract: XLM, func: 'transfer', args: [addr(account), addr(other), i128(stroops(0.3))] },
])])
fees.batch = batch.feeCharged
step('one passkey signature sent two transfers in a batch', { tx: batch.hash, balance: await balance(net, XLM, account) })

console.log('\nfees charged (stroops):', JSON.stringify(fees))

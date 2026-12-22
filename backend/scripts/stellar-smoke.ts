/**
 * Proves Klyro's account contract against the real Stellar testnet, with nothing to set up:
 *
 *   npm run prove -w backend
 *
 * It makes a throwaway fee payer (funded by Stellar's friendbot) and a new passkey account, then shows what the
 * contract allows and what it refuses, with a link for every transaction. It exits 1 if anything that must be
 * refused goes through, or is refused for another reason. The three parts run at once, each on its own account: about a minute.
 *
 * Refusals: the contract runs in simulation first and answers with its own error code, so a refused payment is
 * never sent and has no transaction to link to.
 *
 * The passkey is the test suite's VirtualPasskey: a real P-256 key and WebAuthn message, not a browser's.
 * Optional: STELLAR_FACTORY_ID, STELLAR_RPC_URL, STELLAR_PASSPHRASE, and a fee payer of your own in
 * STELLAR_PAYMASTER_SECRET or as a Stellar CLI identity named by STELLAR_PAYMASTER_IDENTITY. No secret is printed.
 */
import { execFile, execFileSync } from 'node:child_process'
import { ed25519 } from '@noble/curves/ed25519.js'
import { Address, Keypair, Networks, nativeToScVal } from '@stellar/stellar-sdk'
import { VirtualPasskey } from '../test/virtual-passkey'
import { normalizeSignature } from '../src/service/auth/webauthn'
import { decodeB64 } from '../src/utils/encoding'
import { batchCalls, createAccount, nativeSac, passkeySignature, paymasterTransfer, prepare, read, sessionSignature, submit, type StellarNet } from '../src/service/stellar/core'

/** The current contract source (contracts/stellar), on testnet since 2026-12-22. */
const FACTORY = 'CBQ4SR526PUSYCHQFKDPDEGNUSEVJA7O6OGY3LJ2RPOYDBJEBC6XB4MM'

const PARTS = ['limits', 'lock', 'upgrade'] as const
const part = process.argv[2]
if (!part) {
  console.log(`Klyro account contract on Stellar testnet\nfactory https://stellar.expert/explorer/testnet/contract/${process.env.STELLAR_FACTORY_ID ?? FACTORY}\n`)
  // A fee payer of your own has one sequence number, so its parts run one after another.
  const shared = process.env.STELLAR_PAYMASTER_SECRET || process.env.STELLAR_PAYMASTER_IDENTITY
  const run = (name: string) =>
    new Promise<boolean>((done) => execFile(process.execPath, [...process.execArgv, process.argv[1]!, name], (err, out, errOut) => (console.log(out + (err ? errOut : '')), done(!err))))
  const ok: boolean[] = []
  if (shared) for (const p of PARTS) ok.push(await run(p))
  else ok.push(...(await Promise.all(PARTS.map(run))))
  console.log(ok.every(Boolean) ? 'Every check passed.' : 'Some checks FAILED.')
  process.exit(ok.every(Boolean) ? 0 : 1)
}

async function feePayer() {
  if (process.env.STELLAR_PAYMASTER_SECRET) return Keypair.fromSecret(process.env.STELLAR_PAYMASTER_SECRET)
  const identity = process.env.STELLAR_PAYMASTER_IDENTITY
  if (identity) return Keypair.fromSecret(execFileSync('stellar', ['keys', 'show', identity], { encoding: 'utf8' }).trim())
  const k = Keypair.random()
  for (let i = 0; i < 4; i++) {
    const r = await fetch(`https://friendbot.stellar.org?addr=${k.publicKey()}`, { signal: AbortSignal.timeout(30_000) }).catch(() => null)
    if (r?.ok) return k
    await new Promise((x) => setTimeout(x, 2000 * (i + 1)))
  }
  throw new Error("Stellar's friendbot did not fund a test account. Try again in a minute.")
}

const net: StellarNet = {
  rpcUrl: process.env.STELLAR_RPC_URL ?? 'https://soroban-testnet.stellar.org',
  passphrase: process.env.STELLAR_PASSPHRASE ?? Networks.TESTNET,
  factoryId: process.env.STELLAR_FACTORY_ID ?? FACTORY,
  paymaster: await feePayer(),
}
const XLM = nativeSac(net.passphrase)
const stroops = (xlm: number) => BigInt(Math.round(xlm * 1e7))
const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' })
const addr = (a: string) => new Address(a).toScVal()
const link = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`
const step = (name: string, tx?: { hash: string }) => console.log(`✔ ${name}${tx ? `\n    ${link(tx.hash)}` : ''}`)
let wrong = 0

/** The contract must refuse this with exactly this error (contracts/stellar/account/src/lib.rs, `enum Error`). */
async function mustRefuse(name: string, error: string, code: number, p: Promise<unknown>) {
  const message = await p.then(() => null, (e: Error) => e.message)
  if (message?.includes(`Error(Contract, #${code})`)) return console.log(`✔ refused: ${name} (${error}, #${code})`)
  wrong++
  console.log(`✘ ${name}: expected ${error} (#${code}), ${message === null ? 'but it went through' : `got ${message.slice(0, 200)}`}`)
}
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
step(`the factory made a passkey account, ${account}`, created)
step('it was given 10 test XLM', await paymasterTransfer(net, XLM, account, stroops(10)))

const to = net.paymaster.publicKey()
const other = net.factoryId // an existing address that is never put on the allowlist
const pay = (xlm: number, dest = to) => withPasskey(pk, account, XLM, 'transfer', [addr(account), addr(dest), i128(stroops(xlm))])
const own = (fn: string, args: Parameters<typeof prepare>[4] = []) => withPasskey(pk, account, account, fn, args)

/** A session key allowed to send 1.5 XLM in total within an hour, and a way to pay with it. */
async function openSession() {
  const app = ed25519.utils.randomSecretKey()
  const appPub = ed25519.getPublicKey(app)
  const expires = Math.floor(Date.now() / 1000) + 3600
  const sess = await own('create_session', [nativeToScVal(appPub, { type: 'bytes' }), addr(XLM), i128(stroops(1.5)), nativeToScVal(BigInt(expires), { type: 'u64' }), nativeToScVal(null)])
  const bySession = async (xlm: number) => {
    const p = await prepare(net, account, XLM, 'transfer', [addr(account), addr(to), i128(stroops(xlm))])
    return submit(net, p, sessionSignature(appPub, ed25519.sign(p.payload, app)))
  }
  return { bySession, sess }
}

if (part === 'limits') {
  const sent = await pay(1)
  fees.passkeyTransfer = sent.feeCharged
  step('1 XLM sent, signed only by the passkey; the network fee came from the fee payer, not the account', sent)

  console.log('\nLimits')
  const limited = await own('set_limit', [addr(XLM), i128(stroops(2)), i128(stroops(3))])
  fees.setLimit = limited.feeCharged
  step('the passkey set a limit: 2 XLM a transfer, 3 XLM a day', limited)
  await mustRefuse('2.5 XLM in one transfer', 'PerTxLimit', 13, pay(2.5))

  console.log('\nA session key that can pay without the passkey')
  const { bySession, sess } = await openSession()
  fees.createSession = sess.feeCharged
  step('allowed 1.5 XLM in total, for an hour', sess)
  const s1 = await bySession(1)
  fees.sessionTransfer = s1.feeCharged
  step('it paid 1 XLM', s1)
  await mustRefuse('a second 1 XLM, over its 1.5', 'SessionLimit', 11, bySession(1))

  console.log('\nSeveral payments, one approval')
  const batch = await own('execute', [batchCalls([
    { contract: XLM, func: 'transfer', args: [addr(account), addr(to), i128(stroops(0.2))] },
    { contract: XLM, func: 'transfer', args: [addr(account), addr(other), i128(stroops(0.3))] },
  ])])
  fees.batch = batch.feeCharged
  step('two transfers under one passkey signature', batch)
}

if (part === 'lock') {
  console.log('\nAllowlist')
  await own('allow', [addr(to)])
  step('one address approved, allowlist on', await own('set_allowlist', [nativeToScVal(true)]))
  await mustRefuse('paying anyone else', 'NotAllowlisted', 29, pay(0.1, other))
  step('paying the approved address', await pay(0.1))

  console.log('\nEmergency lock')
  const { bySession } = await openSession()
  step('locked', await own('lock'))
  await mustRefuse('the passkey paying while locked', 'Locked', 28, pay(0.1))
  await mustRefuse('the session key paying while locked', 'Locked', 28, bySession(0.1))
  step('unlocked by the owner', await own('unlock'))
}

if (part === 'upgrade') {
  console.log('\nCode upgrades wait 24 hours (added 15 December 2026)')
  const code = nativeToScVal(Buffer.from((await read(net, net.factoryId, 'account_wasm', [])) as Uint8Array), { type: 'bytes' })
  await mustRefuse('an upgrade nobody announced', 'NoPendingUpgrade', 34, own('upgrade', [code]))
  step('an upgrade announced', await own('propose_upgrade', [code]))
  await mustRefuse('running it before the 24 hours', 'UpgradeNotReady', 35, own('upgrade', [code]))
  step('cancelled', await own('cancel_upgrade'))
}

console.log('\nNetwork fees, in stroops (0.0000001 XLM):', JSON.stringify(fees))
if (wrong) console.log(`${wrong} check(s) FAILED`)
process.exit(wrong ? 1 : 0)

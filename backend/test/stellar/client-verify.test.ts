/**
 * The client-side payload check (@klyro/sdk/verify/stellar) against what this backend really builds:
 * the invocation from `build` / `buildWithFees`, and the payload from stellar-sdk's `authorizeEntry`
 * (the same call core.ts `prepare` uses). A compromised server is simulated by building something
 * other than what the client asked for.
 */
import { describe, expect, it } from 'vitest'
import { Address, Asset, Keypair, Networks, StrKey, authorizeEntry, xdr } from '@stellar/stellar-sdk'
import { PayloadMismatch, checkStellarPayload, type StellarIntent } from '@klyro/sdk/verify/stellar'
import { loginChallenge } from '@klyro/sdk/login'
import { build, buildWithFees, type FeeTransfer } from '../../src/service/stellar/actions'
import type { StellarDeployment } from '../../src/service/stellar/net'
import { VirtualPasskey } from '../virtual-passkey'

const passphrase = Networks.TESTNET
const usdcIssuer = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
const n = {
  name: 'testnet',
  passphrase,
  xlmSac: Asset.native().contractId(passphrase),
  usdcIssuer,
  usdcSac: new Asset('USDC', usdcIssuer).contractId(passphrase),
  swapRouter: 'CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD',
} as unknown as StellarDeployment

const account = StrKey.encodeContract(Buffer.alloc(32, 7))
const bob = Keypair.random().publicKey()
const mallory = Keypair.random().publicKey()
const klyro = Keypair.random().publicKey()
const VALID_UNTIL = 123_456

const fnOf = (contract: string, fn: string, args: xdr.ScVal[]) =>
  xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: fn, args }))

/** What simulation hands back for the account, and the payload `authorizeEntry` computes for it. */
async function prepared(b: { contract: string; fn: string; args: xdr.ScVal[] }, sub: xdr.SorobanAuthorizedInvocation[] = []) {
  const entry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({ address: new Address(account).toScAddress(), nonce: 42n, signatureExpirationLedger: 0, signature: xdr.ScVal.scvVoid() }),
    ),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({ function: fnOf(b.contract, b.fn, b.args), subInvocations: sub }),
  })
  let payload: Uint8Array | null = null
  await authorizeEntry(entry, async (_pre, p) => ((payload = p), { signatureScVal: xdr.ScVal.scvVoid() }), VALID_UNTIL, passphrase)
  return { entry: entry.toXDR('base64'), payload: payload! }
}

const check = (p: { entry: string; payload: Uint8Array }, action: StellarIntent, feeCollector: string | null = klyro) =>
  checkStellarPayload({ ...p, account, action, network: 'testnet', feeCollector, validUntil: VALID_UNTIL })

async function refused(p: Promise<{ entry: string; payload: Uint8Array }>, action: StellarIntent, feeCollector: string | null = klyro, reason?: RegExp) {
  const ready = await p
  expect(() => check(ready, action, feeCollector)).toThrow(PayloadMismatch)
  if (reason) expect(() => check(ready, action, feeCollector)).toThrow(reason)
}

describe('client-side payload check (T-1)', () => {
  const send: StellarIntent = { type: 'transfer', asset: 'USDC', to: bob, amount: '25' }

  it('accepts the payment that was asked for', async () => {
    const r = check(await prepared(build(n, account, send as never)), send)
    expect(r.outflows).toEqual([{ asset: 'USDC', to: bob, amount: '25' }])
    expect(r.fees).toEqual([])
  })

  it('accepts a payment carrying a USDC fee to Klyro, and reports the fee', async () => {
    const fees: FeeTransfer[] = [{ asset: 'USDC', to: klyro, amount: '0.0012' }]
    const r = check(await prepared(buildWithFees(n, account, send as never, fees)), send)
    expect(r.fees).toEqual([{ asset: 'USDC', to: klyro, amount: '0.0012' }])
  })

  it('refuses a payload that is not the transaction', async () => {
    const p = await prepared(build(n, account, send as never))
    const payload = new Uint8Array(p.payload)
    payload[0] ^= 1
    expect(() => check({ ...p, payload }, send)).toThrow(/payload does not match/)
  })

  it('refuses a sign-in challenge that is really a payment', async () => {
    const p = await prepared(build(n, account, send as never))
    // A compromised server returns the payment's payload as a sign-in "nonce": the client signs
    // sha256(KLYRO_LOGIN_V1 || nonce), never the payload itself.
    expect(Buffer.from(loginChallenge(p.payload)).equals(Buffer.from(p.payload))).toBe(false)
  })

  it('refuses a changed recipient, amount or asset', async () => {
    await refused(prepared(build(n, account, { ...send, to: mallory } as never)), send, klyro, /did not choose/)
    await refused(prepared(build(n, account, { ...send, to: mallory } as never)), send, null, /did not choose/)
    await refused(prepared(build(n, account, { ...send, amount: '2500' } as never)), send)
    await refused(prepared(build(n, account, { ...send, asset: 'XLM' } as never)), send)
  })

  it('refuses a fee to an address other than Klyro, and a fee above the cap', async () => {
    await refused(prepared(buildWithFees(n, account, send as never, [{ asset: 'USDC', to: mallory, amount: '0.01' }])), send)
    await refused(prepared(buildWithFees(n, account, send as never, [{ asset: 'USDC', to: klyro, amount: '5' }])), send)
  })

  it('refuses settings smuggled in place of a payment', async () => {
    const key = new VirtualPasskey()
    const add = { type: 'add_passkey', publicKey: Buffer.from(key.publicKey).toString('base64'), label: 'x' } as const
    await refused(prepared(build(n, account, add as never)), send)
    await refused(prepared(build(n, account, { type: 'upgrade', wasmHash: 'ab'.repeat(32) } as never)), send)
    await refused(prepared(build(n, account, { type: 'set_allowlist', on: false } as never)), send)
  })

  it('checks every argument of a settings change', async () => {
    const mine = new VirtualPasskey()
    const theirs = new VirtualPasskey()
    const add: StellarIntent = { type: 'add_passkey', publicKey: Buffer.from(mine.publicKey).toString('base64'), label: 'Laptop' }
    check(await prepared(build(n, account, add as never)), add)
    await refused(prepared(build(n, account, { ...add, publicKey: Buffer.from(theirs.publicKey).toString('base64') } as never)), add)

    const rec: StellarIntent = { type: 'set_recovery', guardians: [bob], threshold: 1, timelockSecs: 86_400 }
    check(await prepared(build(n, account, rec as never)), rec)
    await refused(prepared(build(n, account, { ...rec, guardians: [mallory] } as never)), rec)
    await refused(prepared(build(n, account, { ...rec, timelockSecs: 60 } as never)), rec)

    const session: StellarIntent = { type: 'create_session', sessionKey: Keypair.random().publicKey(), asset: 'USDC', limit: '50', expiresAt: 2_000_000_000, recipient: bob }
    check(await prepared(build(n, account, session as never)), session)
    await refused(prepared(build(n, account, { ...session, limit: '5000' } as never)), session)
    await refused(prepared(build(n, account, { ...session, recipient: null } as never)), session)

    const limit: StellarIntent = { type: 'set_limit', asset: 'USDC', perTx: '100', daily: '500' }
    check(await prepared(build(n, account, limit as never)), limit)
    await refused(prepared(build(n, account, { ...limit, daily: '50000' } as never)), limit)
  })

  it('accepts a batch as asked and refuses an added transfer', async () => {
    const batch: StellarIntent = { type: 'batch', transfers: [{ asset: 'USDC', to: bob, amount: '1' }, { asset: 'XLM', to: klyro, amount: '2' }] }
    check(await prepared(build(n, account, batch as never)), batch)
    await refused(prepared(build(n, account, { type: 'batch', transfers: [...batch.transfers, { asset: 'USDC', to: mallory, amount: '1' }] } as never)), batch)
  })

  it('accepts a swap with its fee, and refuses a changed minimum or pair', async () => {
    const swap: StellarIntent = { type: 'swap', from: 'USDC', to: 'XLM', amount: '10', minOut: '70', deadline: 1_900_000_000 }
    const fee = 20_000n // 0.002 USDC
    const b = buildWithFees(n, account, swap as never, [{ asset: 'USDC', to: klyro, amount: '0.002' }], fee)
    // The router pulls the input from the account: a sub-invocation the account authorizes.
    const pull = (token: string, units: bigint) => new xdr.SorobanAuthorizedInvocation({ function: fnOf(token, 'transfer', [new Address(account).toScVal(), new Address(mallory).toScVal(), xdr.ScVal.scvI128(new xdr.Int128Parts({ hi: 0n, lo: units }))]), subInvocations: [] })
    const r = check(await prepared(b, [pull(n.usdcSac, 99_980_000n)]), swap)
    expect(r.fees).toEqual([{ asset: 'USDC', to: klyro, amount: '0.002' }])
    check(await prepared(build(n, account, swap as never), [pull(n.usdcSac, 100_000_000n)]), swap)
    await refused(prepared(build(n, account, { ...swap, minOut: '1' } as never), [pull(n.usdcSac, 100_000_000n)]), swap, klyro, /minimum/)
    await refused(prepared(build(n, account, { ...swap, to: 'USDC', from: 'XLM' } as never), [pull(n.xlmSac, 100_000_000n)]), swap, klyro, /pair/)
    await refused(prepared(build(n, account, swap as never), [pull(n.usdcSac, 100_000_000n), pull(n.usdcSac, 50_000_000n)]), swap, klyro, /did not choose/)
  })

  it('lets a payment go to Klyro instead (a new account Klyro creates), never to anyone else', async () => {
    const xlm: StellarIntent = { type: 'transfer', asset: 'XLM', to: bob, amount: '5' }
    const r = check(await prepared(build(n, account, { ...xlm, to: klyro } as never)), xlm)
    expect(r.fees).toEqual([{ asset: 'XLM', to: klyro, amount: '5' }])
    await refused(prepared(build(n, account, { ...xlm, to: klyro } as never)), xlm, null)
  })

  it('refuses an entry signed by another account', async () => {
    const p = await prepared(build(n, account, send as never))
    expect(() => checkStellarPayload({ ...p, account: StrKey.encodeContract(Buffer.alloc(32, 9)), action: send, network: 'testnet', feeCollector: klyro, validUntil: VALID_UNTIL })).toThrow(/another account/)
  })

  it('refuses a payload computed for the other network', async () => {
    const p = await prepared(build(n, account, send as never))
    expect(() => checkStellarPayload({ ...p, account, action: send, network: 'mainnet', feeCollector: klyro, validUntil: VALID_UNTIL })).toThrow(PayloadMismatch)
  })
})

/**
 * Klyro on Stellar (Soroban). The paymaster (a classic G account) is the source of every
 * transaction and pays its fees; the user's Klyro smart account (a C contract address) only
 * signs Soroban authorization entries with its passkey. So users never hold XLM for fees.
 *
 * Flow for any action that needs the account's authorization:
 *   prepare()  simulate with the paymaster as source -> the account's auth entry + the 32-byte
 *              payload (sha256 of the HashIdPreimage) that the passkey signs as its challenge
 *   submit()   attach the WebAuthn signature to the entry, re-simulate (so __check_auth's reads
 *              are in the footprint), sign as the paymaster, send, wait
 */
import { p256 } from '@noble/curves/nist.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { Account, Address, Asset, Contract, Keypair, Operation, SorobanDataBuilder, StrKey, TransactionBuilder, authorizeEntry, nativeToScVal, rpc, scValToNative, xdr } from '@stellar/stellar-sdk'

export interface StellarNet {
  rpcUrl: string
  passphrase: string
  factoryId: string
  paymaster: Keypair
  /** Stellar Asset Contract of USDC (or any token the app moves). */
  usdcSac?: string
}

export const server = (n: StellarNet) => new rpc.Server(n.rpcUrl, { allowHttp: n.rpcUrl.startsWith('http://') })

/**
 * The paymaster's account, as the transaction source. Public RPCs sit behind load balancers
 * whose nodes can lag, briefly answering "Account not found" for an account that exists;
 * retry that a few times before giving up.
 */
export async function paymasterAccount(n: StellarNet, s = server(n)) {
  for (let i = 0; ; i++) {
    // The raw entry first: stellar-sdk 17 fails to decode account entries that carry liabilities (after any
    // DEX trade) and reports them as "not found", which would cost a second round trip on every payment.
    const raw = await rawAccount(n).catch(() => null)
    if (raw) return raw
    try {
      return await s.getAccount(n.paymaster.publicKey())
    } catch (e) {
      if (i >= 7 || !/Account not found|timeout|ECONNRESET|fetch failed/i.test((e as Error).message)) throw e
      await new Promise((r) => setTimeout(r, 500 * (i + 1))) // up to about 14 s in all
    }
  }
}

/**
 * The paymaster as the source of a call that is only simulated. Simulation never checks the sequence
 * number, so this skips the round trip that reads it. Never use it for a transaction that is sent.
 */
const simulationSource = (n: StellarNet) => new Account(n.paymaster.publicKey(), '0')

/** Looks for a sent transaction twice a second (the SDK's default is once), for up to 40 s. A ledger closes about every 5 s. */
const POLL = { attempts: 80, sleepStrategy: () => 500 }

/** Uncompressed SEC1 P-256 key (65 bytes), as the contract stores passkeys. */
export const uncompressed = (key: Uint8Array) => (key.length === 65 ? key : p256.Point.fromHex(Buffer.from(key).toString('hex')).toBytes(false))
export const rpIdHash = (rpId: string) => sha256(new TextEncoder().encode(rpId))

/** The RPC is up but has too much waiting (JSON-RPC -32004, "preflight queue full; retry later"). */
const busy = (e: unknown) => (e as { code?: number } | null)?.code === -32004 || /queue full|retry later/i.test(String((e as Error | null)?.message ?? ''))

/** Simulates a transaction, trying again while the RPC is busy. Safe to repeat: a simulation changes nothing on chain. */
export async function simulate(s: Pick<rpc.Server, 'simulateTransaction'>, tx: Parameters<rpc.Server['simulateTransaction']>[0], waitMs = 700) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await s.simulateTransaction(tx)
    } catch (e) {
      if (!busy(e) || attempt === 4) throw e
      await new Promise((r) => setTimeout(r, waitMs * 2 ** attempt))
    }
  }
}

/**
 * Why a smart account refused to authorize a call, as ` Error(Contract, #28)`, or ''. The network's own error only says
 * "Auth, InvalidAction"; the account's code is in the simulation's diagnostic events, and only this one names it
 * without mixing it up with a token contract's codes.
 */
export function refusalCode(sim: { events?: unknown[] }) {
  for (const e of (sim.events ?? []) as { event?: { body?: { v0?: { data?: xdr.ScVal } } } }[]) {
    const data = e.event?.body?.v0?.data
    if (!data) continue
    let v: unknown
    try {
      v = scValToNative(data)
    } catch {
      continue
    }
    if (!Array.isArray(v) || v[0] !== 'failed account authentication with error') continue
    const err = v[2] as { type?: string; code?: number } | undefined
    if (err?.type === 'contract' && typeof err.code === 'number') return ` Error(Contract, #${err.code})`
  }
  return ''
}

const bytes = (b: Uint8Array) => xdr.ScVal.scvBytes(new Uint8Array(b))
const sym = (s: string) => xdr.ScVal.scvSymbol(s)

export interface Sent {
  hash: string
  ledger: number
  feeCharged: string
  returnValue: unknown
}

/**
 * The inclusion fee (stroops) to bid. A bid at the 100-stroop minimum is accepted as PENDING but never
 * included once the network is busier than that, and the transaction silently expires. The network
 * charges the ledger's clearing fee, not the bid, so bid high: the recent maximum, at least 1 000
 * stroops, doubling on each retry, capped at 100 000 (0.01 XLM).
 */
export async function inclusionFee(s: rpc.Server, attempt = 0) {
  const stats = await s.getFeeStats().catch(() => null)
  const max = Number(stats?.sorobanInclusionFee.max ?? 0) || 0
  return String(Math.min(Math.max(1_000, max) * 2 ** attempt, 100_000))
}

/**
 * Waits for a sent transaction. If the RPC still has no record of it after its time bound has passed,
 * it can never be included: returns EXPIRED, so the caller may safely build and send a new one.
 */
async function settle(s: rpc.Server, hash: string, maxTime: number) {
  for (;;) {
    const done = await s.pollTransaction(hash, POLL)
    if (done.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) return done
    if (!maxTime || Date.now() / 1000 > maxTime + 10) {
      const last = await s.getTransaction(hash)
      return last.status === rpc.Api.GetTransactionStatus.NOT_FOUND ? ({ status: 'EXPIRED' } as const) : last
    }
  }
}

/**
 * Every paymaster transaction in this process goes through one queue: they share the
 * paymaster's sequence number, so sending two at once would make one fail with txBAD_SEQ.
 * (Several server instances need a channel account each, or a shared lock.)
 */
let queue: Promise<unknown> = Promise.resolve()
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn)
  queue = run.catch(() => {})
  return run
}

/** The paymaster's Account from the raw ledger entry: LedgerEntryData = type(4) | accountID(4+32) | balance(8) | seqNum(8). */
async function rawAccount(n: StellarNet, address = n.paymaster.publicKey()) {
  const id = Keypair.fromPublicKey(address).rawPublicKey()
  const key = Buffer.concat([Buffer.alloc(4), Buffer.alloc(4), Buffer.from(id)]).toString('base64')
  const r = await fetch(n.rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLedgerEntries', params: { keys: [key] } }), signal: AbortSignal.timeout(15_000) })
  const j = (await r.json()) as { result?: { entries?: { xdr: string }[] } }
  const entry = j.result?.entries?.[0]
  if (!entry) return null
  const b = Buffer.from(entry.xdr, 'base64')
  return new Account(address, b.readBigInt64BE(48).toString())
}

/** Whether a classic G account exists, without the SDK's account decoding (see paymasterAccount). */
export async function classicAccountExists(n: StellarNet, address: string) {
  for (let i = 0; i < 3; i++) {
    const a = await rawAccount(n, address).catch(() => undefined)
    if (a) return true
    if (a === null) return false // the RPC answered: no such entry
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error('RPC unreachable')
}

/**
 * Whether the network refused a transaction for its sequence number (txBAD_SEQ, -5): the node we read was a ledger behind. Such a
 * transaction can never land, so it is safe to build it again. A TransactionResult is the fee (8 bytes), then the code (4 bytes);
 * the fee is not always 0, so only the code is compared.
 */
export function isBadSeq(resultXdr?: string) {
  const b = Buffer.from(resultXdr ?? '', 'base64')
  return b.length >= 12 && b.readInt32BE(8) === -5
}

/** Builds, simulates, assembles, signs (paymaster) and sends one invocation; waits for the result. */
/** Told the hash and expiry of each transaction after signing and before it is broadcast. */
export type OnSigned = (hash: string, maxTime: number) => Promise<void>

function send(n: StellarNet, op: xdr.Operation, maxFeeStroops = Number(process.env.STELLAR_MAX_FEE_STROOPS ?? 10_000_000), onSigned?: OnSigned): Promise<Sent> {
  return serial(async () => {
    const s = server(n)
    for (let attempt = 0; ; attempt++) {
      const [source, fee] = await Promise.all([paymasterAccount(n, s), inclusionFee(s, attempt)])
      const tx = new TransactionBuilder(source, { fee, networkPassphrase: n.passphrase }).addOperation(op).setTimeout(60).build()
      const sim = await simulate(s, tx)
      if (rpc.Api.isSimulationError(sim)) throw new Error(`simulation failed: ${sim.error}${refusalCode(sim)}`)
      // A dormant account's storage may be archived: restore it first, then simulate again.
      if (rpc.Api.isSimulationRestore(sim)) {
        await restore(n, s, sim.restorePreamble)
        continue
      }
      const ready = rpc.assembleTransaction(tx, sim).build()
      if (Number(ready.fee) > maxFeeStroops) throw new Error(`fee ${ready.fee} stroops is above the cap of ${maxFeeStroops}`)
      ready.sign(n.paymaster)
      await onSigned?.(Buffer.from(ready.hash()).toString('hex'), Number(ready.timeBounds?.maxTime ?? 0))
      const sent = await s.sendTransaction(ready)
      // Busy network, or our sequence went stale: rebuild with a fresh sequence and try again.
      const stale = sent.status === 'ERROR' && isBadSeq(sent.errorResult?.toXDR('base64'))
      if ((sent.status === 'TRY_AGAIN_LATER' || stale) && attempt < 3) {
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
        continue
      }
      if (sent.status === 'ERROR' || sent.status === 'TRY_AGAIN_LATER') throw new Error(`send failed: ${sent.status} ${sent.errorResult?.toXDR('base64') ?? ''}`)
      const done = await settle(s, sent.hash, Number(ready.timeBounds?.maxTime ?? 0))
      // Never included and now past its time bound: nothing happened on chain, so bid higher and resend.
      if (done.status === 'EXPIRED' && attempt < 3) continue
      if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`transaction ${sent.hash} ended as ${done.status}`)
      return { hash: sent.hash, ledger: done.ledger, feeCharged: done.resultXdr?.feeCharged.toString() ?? '0', returnValue: done.returnValue ? scValToNative(done.returnValue) : undefined }
    }
  })
}

/** Sends a RestoreFootprint for the archived entries a simulation reported (paymaster pays). */
async function restore(n: StellarNet, s: rpc.Server, preamble: { minResourceFee: string; transactionData: import('@stellar/stellar-sdk').SorobanDataBuilder }) {
  const fee = String(Number(preamble.minResourceFee) + Number(await inclusionFee(s)))
  const tx = new TransactionBuilder(await paymasterAccount(n, s), { fee, networkPassphrase: n.passphrase })
    .setSorobanData(preamble.transactionData.build())
    .addOperation(Operation.restoreFootprint({}))
    .setTimeout(60)
    .build()
  tx.sign(n.paymaster)
  const sent = await s.sendTransaction(tx)
  if (sent.status === 'ERROR') throw new Error(`restore failed: ${sent.errorResult?.toXDR('base64') ?? ''}`)
  const done = await s.pollTransaction(sent.hash, POLL)
  if (done.status !== 'SUCCESS') throw new Error(`restore ${sent.hash} ended as ${done.status}`)
}

/** Ledger keys Klyro keeps alive: a contract's instance and a WASM code entry. */
export const instanceKey = (contract: string) =>
  xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(contract).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent }))
export const codeKey = (wasmHash: Buffer) => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: wasmHash }))

/** For each key: the last ledger it stays live (null if missing or archived), and the current ledger. */
export async function liveUntil(n: StellarNet, keys: xdr.LedgerKey[]) {
  const s = server(n)
  const [r, latest] = await Promise.all([s.getLedgerEntries(...keys), s.getLatestLedger()])
  const byKey = new Map(r.entries.map((e) => [e.key.toXDR('base64'), e.liveUntilLedgerSeq ?? null]))
  return { latest: latest.sequence, until: keys.map((k) => byKey.get(k.toXDR('base64')) ?? null) }
}

/** Extends the given entries to live `ledgers` more ledgers (paymaster pays the rent). */
export function extendTtl(n: StellarNet, keys: xdr.LedgerKey[], ledgers: number) {
  return serial(async () => {
    const s = server(n)
    const data = new SorobanDataBuilder().setReadOnly(keys).build()
    const tx = new TransactionBuilder(await paymasterAccount(n, s), { fee: await inclusionFee(s), networkPassphrase: n.passphrase })
      .setSorobanData(data)
      .addOperation(Operation.extendFootprintTtl({ extendTo: ledgers }))
      .setTimeout(60)
      .build()
    const sim = await simulate(s, tx)
    if (rpc.Api.isSimulationError(sim)) throw new Error(`extend simulation failed: ${sim.error}`)
    const ready = rpc.assembleTransaction(tx, sim).build()
    ready.sign(n.paymaster)
    const sent = await s.sendTransaction(ready)
    if (sent.status === 'ERROR') throw new Error(`extend failed: ${sent.errorResult?.toXDR('base64') ?? ''}`)
    const done = await s.pollTransaction(sent.hash, POLL)
    if (done.status !== 'SUCCESS') throw new Error(`extend ${sent.hash} ended as ${done.status}`)
    return { hash: sent.hash, feeCharged: done.resultXdr?.feeCharged.toString() ?? '0' }
  })
}

/** Deploys (or returns) the Klyro account for a passkey. The paymaster pays fees and rent. */
export async function createAccount(n: StellarNet, passkey: Uint8Array, rpId: string) {
  const op = new Contract(n.factoryId).call('create', bytes(uncompressed(passkey)), bytes(rpIdHash(rpId)))
  const r = await send(n, op)
  return { address: r.returnValue as string, ...r }
}

/**
 * The account address for a passkey, computed offline: the contract id the factory deploys to
 * (deployer().with_current_contract(sha256(passkey || rpIdHash))). Checked against address_of on mainnet.
 */
export function accountAddressOffline(n: StellarNet, passkey: Uint8Array, rpId: string) {
  const salt = sha256(new Uint8Array([...uncompressed(passkey), ...rpIdHash(rpId)]))
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: sha256(new TextEncoder().encode(n.passphrase)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(new xdr.ContractIdPreimageFromAddress({ address: Address.fromString(n.factoryId).toScAddress(), salt })),
    }),
  )
  return StrKey.encodeContract(sha256(preimage.toXdr()))
}

export interface Prepared {
  /** Base64 XDR of the invocation (HostFunction) to submit. */
  func: string
  /** Base64 XDR of the account's SorobanAuthorizationEntry, as simulation returned it. */
  entry: string
  /** Last ledger the signature is valid for; part of what is signed. */
  validUntil: number
  /** The 32 bytes the passkey signs (as the WebAuthn challenge). */
  payload: Uint8Array
  /** Simulated resource fee in stroops (the inclusion fee is on top). */
  resourceFee: string
}

type AddrCreds = { address: xdr.ScAddress }
/** The account an auth entry is for, across the Address, AddressV2 and AddressWithDelegates variants. */
const addressOf = (e: xdr.SorobanAuthorizationEntry) => {
  const c = e.credentials as unknown as { address?: AddrCreds; addressV2?: AddrCreds; addressWithDelegates?: { addressCredentials: AddrCreds } }
  const creds = c.address ?? c.addressV2 ?? c.addressWithDelegates?.addressCredentials
  return creds ? Address.fromScAddress(creds.address).toString() : null
}

/**
 * Simulates `contractId.fn(args)` with the paymaster as source and returns the auth entry that
 * the smart account `account` must sign, plus the payload. Throws if any other signer is needed.
 */
export async function prepare(n: StellarNet, account: string, contractId: string, fn: string, args: xdr.ScVal[], validForLedgers = 60): Promise<Prepared> {
  const s = server(n)
  const source = simulationSource(n)
  const op = new Contract(contractId).call(fn, ...args)
  const tx = new TransactionBuilder(source, { fee: '100', networkPassphrase: n.passphrase }).addOperation(op).setTimeout(60).build()
  const sim = await simulate(s, tx)
  if (rpc.Api.isSimulationError(sim) || !sim.result) throw new Error(`simulation failed: ${rpc.Api.isSimulationError(sim) ? sim.error : 'no result'}`)
  const entries = sim.result.auth
  const mine = entries.filter((e) => addressOf(e) === account)
  const others = entries.filter((e) => !mine.includes(e) && (e.credentials as unknown as { type: string }).type !== 'sorobanCredentialsSourceAccount')
  if (mine.length !== 1 || others.length) throw new Error('This invocation needs authorization from a signer other than the account.')
  // The simulation already says which ledger it ran at.
  const validUntil = sim.latestLedger + validForLedgers
  // authorizeEntry computes the exact payload the network will check; capture it, sign nothing yet.
  let payload: Uint8Array | null = null
  await authorizeEntry(mine[0], async (_preimage, p) => ((payload = p), { signatureScVal: xdr.ScVal.scvVoid() }), validUntil, n.passphrase)
  const body = op.body as unknown as { invokeHostFunctionOp: { hostFunction: xdr.HostFunction } }
  return { func: body.invokeHostFunctionOp.hostFunction.toXDR('base64'), entry: mine[0].toXDR('base64'), validUntil, payload: payload!, resourceFee: String(sim.minResourceFee ?? '0') }
}

/** The contract's `Signature::Passkey(WebAuthnSignature { .. })` as an ScVal (fields in key order). */
export function passkeySignature(key: Uint8Array, authenticatorData: Uint8Array, clientDataJSON: Uint8Array, signatureRaw: Uint8Array) {
  return xdr.ScVal.scvVec([sym('Passkey'), webauthnStruct(key, authenticatorData, clientDataJSON, signatureRaw)])
}

/** The contract's `WebAuthnSignature { authenticator_data, client_data_json, key, signature }`. */
function webauthnStruct(key: Uint8Array, authenticatorData: Uint8Array, clientDataJSON: Uint8Array, signatureRaw: Uint8Array) {
  const field = (k: string, v: xdr.ScVal) => new xdr.ScMapEntry({ key: sym(k), val: v })
  return xdr.ScVal.scvMap([field('authenticator_data', bytes(authenticatorData)), field('client_data_json', bytes(clientDataJSON)), field('key', bytes(uncompressed(key))), field('signature', bytes(signatureRaw))])
}

/**
 * The contract's `Signature::Joint(JointSignature { hashes, index, passkey })`: one passkey assertion
 * over every account of the wallet (see gateway/joint.ts). Fields in key order.
 */
export function jointSignature(key: Uint8Array, authenticatorData: Uint8Array, clientDataJSON: Uint8Array, signatureRaw: Uint8Array, hashes: Uint8Array[], index: number) {
  const field = (k: string, v: xdr.ScVal) => new xdr.ScMapEntry({ key: sym(k), val: v })
  const passkey = webauthnStruct(key, authenticatorData, clientDataJSON, signatureRaw)
  return xdr.ScVal.scvVec([sym('Joint'), xdr.ScVal.scvMap([field('hashes', xdr.ScVal.scvVec(hashes.map((h) => bytes(h)))), field('index', xdr.ScVal.scvU32(index)), field('passkey', passkey)])])
}

/** The contract's `Vec<Call>` for `execute`: each `Call { args, contract, func }` (fields in key order). */
export function batchCalls(calls: { contract: string; func: string; args: xdr.ScVal[] }[]) {
  const field = (k: string, v: xdr.ScVal) => new xdr.ScMapEntry({ key: sym(k), val: v })
  return xdr.ScVal.scvVec(calls.map((c) => xdr.ScVal.scvMap([field('args', xdr.ScVal.scvVec(c.args)), field('contract', new Address(c.contract).toScVal()), field('func', sym(c.func))])))
}

/** The contract's `Signature::Session(SessionSignature { key, signature })`. */
export function sessionSignature(publicKey: Uint8Array, signature: Uint8Array) {
  const field = (k: string, v: xdr.ScVal) => new xdr.ScMapEntry({ key: sym(k), val: v })
  return xdr.ScVal.scvVec([sym('Session'), xdr.ScVal.scvMap([field('key', bytes(publicKey)), field('signature', bytes(signature))])])
}

/** Attaches `signature` to the prepared entry and submits the invocation, paid by the paymaster. */
export async function submit(n: StellarNet, p: Pick<Prepared, 'func' | 'entry' | 'validUntil'>, signature: xdr.ScVal, maxFeeStroops?: number, onSigned?: OnSigned) {
  const signed = await authorizeEntry(xdr.SorobanAuthorizationEntry.fromXDR(p.entry, 'base64'), async () => ({ signatureScVal: signature }), p.validUntil, n.passphrase)
  const op = Operation.invokeHostFunction({ func: xdr.HostFunction.fromXDR(p.func, 'base64'), auth: [signed] })
  return send(n, op, maxFeeStroops, onSigned)
}

/** Sends `amount` of a classic asset's contract (SAC) from the paymaster, e.g. to fund a test account. */
export async function paymasterTransfer(n: StellarNet, sac: string, to: string, amount: bigint, onSigned?: OnSigned) {
  const op = new Contract(sac).call('transfer', new Address(n.paymaster.publicKey()).toScVal(), new Address(to).toScVal(), nativeToScVal(amount, { type: 'i128' }))
  return send(n, op, undefined, onSigned)
}

/**
 * Why the token contract refused a transfer from one of Klyro's accounts, in words, or null when it is something else. Its codes are
 * Stellar's own (ContractError in rs-soroban-env), not the smart account's. A refused simulation was never sent.
 */
export function tokenRefusal(message: string, asset: string, amount: string): string | null {
  const code = /^simulation failed/.test(message) ? /Error\(Contract, #(\d+)\)/.exec(message)?.[1] : undefined
  const much = `${amount.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')} ${asset}`
  if (code === '14') return `Not sent: that account does not exist on Stellar (it was closed or never opened), and ${much} is too little to open it. It takes at least 1 XLM. The money is still in the deposit account: send it to another wallet, or close this by hand.`
  if (code === '6') return `Not sent: that account does not exist on Stellar. The money is still in the deposit account.`
  if (code === '13') return `Not sent: that account cannot hold ${asset} yet (no trustline). The money is still in the deposit account.`
  if (code === '10') return `Not sent: the deposit account does not hold ${much} it can spend.`
  return null
}

/** The paymaster calls `fn` on `contract` (it signs as the source; simulation sets the footprint). */
export function paymasterInvoke(n: StellarNet, contract: string, fn: string, args: xdr.ScVal[], onSigned?: OnSigned) {
  return send(n, new Contract(contract).call(fn, ...args), undefined, onSigned)
}

/**
 * Creates a classic G account funded with `amount` stroops of XLM from the paymaster (create_account).
 * A classic operation: no simulation. Shares the paymaster's queue with every other transaction.
 */
export function paymasterCreateAccount(n: StellarNet, destination: string, amount: bigint, onSigned?: OnSigned): Promise<Sent> {
  const whole = amount / 10_000_000n
  const frac = (amount % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '')
  const op = Operation.createAccount({ destination, startingBalance: frac ? `${whole}.${frac}` : String(whole) })
  return serial(async () => {
    const s = server(n)
    for (let attempt = 0; ; attempt++) {
      const [source, fee] = await Promise.all([paymasterAccount(n, s), inclusionFee(s, attempt)])
      const tx = new TransactionBuilder(source, { fee, networkPassphrase: n.passphrase }).addOperation(op).setTimeout(60).build()
      tx.sign(n.paymaster)
      await onSigned?.(Buffer.from(tx.hash()).toString('hex'), Number(tx.timeBounds?.maxTime ?? 0))
      const sent = await s.sendTransaction(tx)
      const stale = sent.status === 'ERROR' && isBadSeq(sent.errorResult?.toXDR('base64'))
      if ((sent.status === 'TRY_AGAIN_LATER' || stale) && attempt < 3) {
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
        continue
      }
      if (sent.status === 'ERROR' || sent.status === 'TRY_AGAIN_LATER') throw new Error(`send failed: ${sent.status} ${sent.errorResult?.toXDR('base64') ?? ''}`)
      const done = await settle(s, sent.hash, Number(tx.timeBounds?.maxTime ?? 0))
      if (done.status === 'EXPIRED' && attempt < 3) continue
      if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`transaction ${sent.hash} ended as ${done.status}`)
      return { hash: sent.hash, ledger: done.ledger, feeCharged: done.resultXdr?.feeCharged.toString() ?? '0', returnValue: undefined }
    }
  })
}

/** Calls a read-only contract function by simulation (nothing is sent) and returns its value. */
export async function read(n: StellarNet, contract: string, fn: string, args: xdr.ScVal[]) {
  const s = server(n)
  const tx = new TransactionBuilder(simulationSource(n), { fee: '100', networkPassphrase: n.passphrase }).addOperation(new Contract(contract).call(fn, ...args)).setTimeout(60).build()
  const sim = await simulate(s, tx)
  if (rpc.Api.isSimulationError(sim) || !sim.result) throw new Error(`${fn} simulation failed: ${rpc.Api.isSimulationError(sim) ? sim.error : 'no result'}`)
  return scValToNative(sim.result.retval)
}

export async function balance(n: StellarNet, sac: string, holder: string) {
  const s = server(n)
  const source = simulationSource(n)
  const tx = new TransactionBuilder(source, { fee: '100', networkPassphrase: n.passphrase })
    .addOperation(new Contract(sac).call('balance', new Address(holder).toScVal()))
    .setTimeout(60)
    .build()
  const sim = await simulate(s, tx)
  if (rpc.Api.isSimulationError(sim) || !sim.result) throw new Error('balance simulation failed')
  return BigInt(scValToNative(sim.result.retval))
}

/** The native XLM Stellar Asset Contract id for a network. */
export const nativeSac = (passphrase: string) => Asset.native().contractId(passphrase)

/**
 * USDC between chains, for any wallet: Klyro prices it, checks it and returns unsigned transactions. The sender's own wallet signs,
 * and Klyro never holds the money or pays for anything.
 *
 * Circle CCTP carries it wherever Circle has USDC: from 25 EVM chains, Stellar, Solana, Sui and Aptos, to all of those but Aptos.
 * Circle delivers and keeps its fee out of the amount, except into Stellar, Sui and three EVM chains: there anyone submits the last
 * step (`claimStep`), and the money can only go to the recipient. The design follows Xebra's (Apache-2.0, see
 * sdk/LICENSE-APACHE-xebra). Every other pair goes by NEAR Intents (near.ts).
 *
 * Mainnet only. Every read that decides something fails closed: an unreachable chain is an error, never "zero".
 */
import { Account, Address, Contract, StrKey, TransactionBuilder, nativeToScVal, rpc, xdr } from '@stellar/stellar-sdk'
import { associatedTokenAddress, SOLANA_PROGRAMS, SOLANA_USDC, BRIDGE_CHAINS, BridgeError, FINALITY, NO_FORWARD_DOMAINS, APTOS_DOMAIN, SOLANA_DOMAIN, STELLAR_DOMAIN, SUI_DOMAIN, approveData, burnData, isBridgeChain, planFee, receiveData, recipientAndHook, type BridgeChain, type BridgeQuote, type BridgeRoute, type BridgeStatus, type BridgeStep, type BridgeTransfer, type BurnRecipient } from '@klyro/sdk/bridge'
import { PublicKey } from '@solana/web3.js'
import { base58 } from '@scure/base'
import { bytesToHex, encodeFunctionData, formatUnits, getAddress, hexToBytes, isAddress, parseAbi, parseUnits, type Hex } from 'viem'
import { z } from 'zod'
import type { Ctx } from '../../configuration/context'
import { ApiError, bad, notFound, unavailable } from '../../exception/errors'
import { cached } from '../../gateway/market'
import { STELLAR_CCTP, contractBytes32, forwarderHook, parseMessage } from '../cctp/cctp'
import { checkSide } from '../connect/swaps'
import { read, server, simulate } from '../stellar/core'
import { findKlyroWallet } from '../stellar/klyro-payouts'
import { stellarNet } from '../stellar/net'
import { APTOS_BURN_SCRIPT, APTOS_USDC, aptosAddress, aptosArgs, aptosSimulation } from './aptos'
import { NEAR_ONLY, nearPrepare, nearQuote, nearStatus, onNear } from './near'
import { messengerAccount, solanaBurn, solanaMint, usdcAccount } from './solana'
import { SUI_ADDRESS, SUI_USDC_TYPE, suiBurn, suiClient, suiMint } from './sui'

const APTOS = 'https://fullnode.mainnet.aptoslabs.com/v1'
const IRIS = 'https://iris-api.circle.com'
/** Circle's delivery fee may be at most this much, in 6-decimal units. Solana costs more when it opens an account. */
const CAP = { evm: 500_000n, solana: 1_000_000n }
const usdc = (v: bigint) => formatUnits(v, 6)

const chain = z.string().trim().toLowerCase().max(20)
export const quoteField = z.object({ from: chain, to: chain, amount: z.string().trim().regex(/^\d{1,9}(\.\d{1,6})?$/, 'must be USDC as text, with at most 6 decimals'), speed: z.enum(['standard', 'fast']).default('standard'), recipient: z.string().trim().max(80).optional(), sender: z.string().trim().max(80).optional() })
export const transferField = quoteField.extend({ sender: z.string().trim().max(80), recipient: z.string().trim().max(80), maxFee: z.string().trim().regex(/^\d{1,6}(\.\d{1,6})?$/).optional() })
export type Ask = z.infer<typeof quoteField>

interface End {
  id: string
  name: string
  domain: number
  evm: BridgeChain | null
}
const OTHER: Record<string, [name: string, domain: number]> = { stellar: ['Stellar', STELLAR_DOMAIN], solana: ['Solana', SOLANA_DOMAIN], sui: ['Sui', SUI_DOMAIN], aptos: ['Aptos', APTOS_DOMAIN] }
const end = (id: string): End | null => (Object.hasOwn(OTHER, id) ? { id, name: OTHER[id][0], domain: OTHER[id][1], evm: null } : isBridgeChain(id) ? { id, name: BRIDGE_CHAINS[id].name, domain: BRIDGE_CHAINS[id].cctpDomainId, evm: BRIDGE_CHAINS[id] } : null)
/** Whether Circle submits the mint there. */
const circleDelivers = (e: End) => e.id !== 'stellar' && e.id !== 'sui' && !NO_FORWARD_DOMAINS.includes(e.domain)

export function assertBridgeOn(ctx: Ctx) {
  if (!ctx.cfg.USDC_BRIDGE_ENABLED) throw unavailable('Moving USDC between chains is switched off.', 'not_configured')
  if (stellarNet(ctx)?.name !== 'mainnet') throw unavailable('Moving USDC between chains runs on mainnet only.', 'not_configured')
}

/** Whether Circle carries this pair. Nobody ships the Move script that mints on Aptos, and its burn script refuses the plain burn. */
const byCircle = (from: End, to: End) => to.id !== 'aptos' && !(from.id === 'aptos' && to.id !== 'stellar' && !circleDelivers(to))

/** Every pair, Circle first and NEAR Intents for the rest. A chain that can't be quoted right now is refused when it is priced. */
export async function bridgeRoutes(ctx: Ctx): Promise<BridgeRoute[]> {
  const circle = [...Object.keys(BRIDGE_CHAINS), ...Object.keys(OTHER)]
  const near = await onNear(ctx)
  const all = [...circle, ...NEAR_ONLY.filter((c) => near.has(c))]
  return all.flatMap((f) =>
    all.flatMap((t): BridgeRoute[] => {
      const [from, to] = [end(f), end(t)]
      if (f === t) return []
      if (from && to && byCircle(from, to)) return [{ from: f, to: t, speeds: from.evm?.fast ? ['standard', 'fast'] : ['standard'], via: 'circle', delivery: circleDelivers(to) ? 'automatic' : 'claim' }]
      return near.has(f) && near.has(t) ? [{ from: f, to: t, speeds: ['standard'], via: 'near', delivery: 'automatic' }] : []
    }),
  )
}

/** The two ends over Circle, or null when NEAR Intents carries the pair. */
async function pair(ctx: Ctx, i: { from: string; to: string; speed?: string }) {
  if (i.from === i.to) throw new ApiError(400, 'route_unavailable', 'Choose two different chains.')
  const [from, to] = [end(i.from), end(i.to)]
  if (i.speed === 'fast' && !from?.evm?.fast) throw bad(`${from?.name ?? i.from} has the standard speed only.`)
  if (from && to && byCircle(from, to)) return { from, to }
  const near = await onNear(ctx)
  const missing = [i.from, i.to].find((c) => !near.has(c))
  if (missing) throw new ApiError(400, 'route_unavailable', `USDC can't go from "${i.from}" to "${i.to}" right now. See GET /v1/bridge/routes.`)
  return null
}

/** Our own encoders refuse bad input with a plain sentence: pass it on as a 400. */
function checked<T>(f: () => T): T {
  try {
    return f()
  } catch (e) {
    if (e instanceof BridgeError) throw new ApiError(400, e.code === 'invalid_recipient' ? 'bad_address' : e.code === 'invalid_amount' ? 'bad_amount' : 'route_unavailable', e.message)
    throw e
  }
}

/** Circle's price for one pair: delivery in 6-decimal units, speed in basis points. Kept for 15 seconds. */
async function circleFee(ctx: Ctx, from: End, to: End, finality: number, opensAccount: boolean) {
  const q = !circleDelivers(to) ? '' : `?forward=true${opensAccount ? '&includeRecipientSetup=true' : ''}`
  const rows = await cached(ctx, `usdcbridge:fee:${from.domain}:${to.domain}:${q}`, 15, async () => {
    const r = await ctx.fetch(`${IRIS}/v2/burn/USDC/fees/${from.domain}/${to.domain}${q}`, { signal: AbortSignal.timeout(10_000) }).catch(() => null)
    const j = (await r?.json().catch(() => null)) as { finalityThreshold: number; minimumFee: number; forwardFee?: { high?: number } }[] | null
    if (!r?.ok || !Array.isArray(j)) throw unavailable(`Circle is not pricing ${from.name} to ${to.name} right now. Try again shortly.`, 'route_unavailable')
    return j
  })
  const row = rows.find((x) => x.finalityThreshold === finality)
  const high = row?.forwardFee?.high
  if (!row || typeof row.minimumFee !== 'number' || row.minimumFee < 0 || (circleDelivers(to) && !(Number.isSafeInteger(high) && high! > 0))) throw unavailable(`Circle is not pricing ${from.name} to ${to.name} right now. Try again shortly.`, 'route_unavailable')
  // Standard speed is free at Circle; never sign a speed fee for it.
  return { delivery: circleDelivers(to) ? BigInt(high!) : 0n, speedBps: finality === FINALITY.fast ? row.minimumFee : 0 }
}

export async function jsonRpc<T>(ctx: Ctx, url: string, name: string, method: string, params: unknown[]): Promise<T> {
  const r = await ctx.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(10_000) }).catch(() => null)
  const j = (await r?.json().catch(() => null)) as { result?: T; error?: unknown } | null
  if (!r?.ok || !j || j.error || j.result === undefined) throw unavailable(`${name} is not answering. Try again shortly.`, 'route_unavailable')
  return j.result
}
const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function allowance(address, address) view returns (uint256)'])
async function uint(ctx: Ctx, c: BridgeChain, data: Hex): Promise<bigint> {
  const v = await jsonRpc<string>(ctx, c.rpcUrl, c.name, 'eth_call', [{ to: c.usdcAddress, data }, 'latest'])
  // An empty answer is a chain without that token, never a balance of zero.
  if (!/^0x[0-9a-f]{64}$/i.test(v)) throw unavailable(`${c.name} is not answering. Try again shortly.`, 'route_unavailable')
  return BigInt(v)
}

/** A Solana wallet's USDC account, and whether Circle must open it. A token or program account given as the wallet is refused. */
async function solanaRecipient(ctx: Ctx, a: string): Promise<BurnRecipient & { kind: 'solana' }> {
  let raw: Uint8Array
  try {
    raw = base58.decode(a)
  } catch {
    raw = new Uint8Array()
  }
  if (raw.length !== 32 || raw.slice(0, 12).every((b) => b === 0)) throw new ApiError(400, 'bad_address', 'The recipient is not a full, valid Solana wallet address.')
  const account = associatedTokenAddress(a, SOLANA_USDC['mainnet-beta'].mint)
  type Info = { owner: string } | null
  const { value } = await jsonRpc<{ value: Info[] }>(ctx, ctx.cfg.NAME_RPC_URL, 'Solana', 'getMultipleAccounts', [[a, account], { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }])
  if (!Array.isArray(value) || value.length !== 2) throw unavailable('Solana is not answering. Try again shortly.', 'route_unavailable')
  if (value[0] && value[0].owner !== SOLANA_PROGRAMS.system) throw new ApiError(400, 'bad_address', "The recipient is a token or program account. Give the wallet's own Solana address.")
  return { kind: 'solana', tokenAccount: bytesToHex(base58.decode(account)), ...(value[1] ? {} : { createAccountFor: bytesToHex(raw) }) }
}

async function recipientFor(ctx: Ctx, to: End, a: string): Promise<BurnRecipient> {
  if (to.id === 'solana') return solanaRecipient(ctx, a)
  if (to.id === 'stellar') {
    if (StrKey.isValidContract(a)) {
      if (!(await findKlyroWallet(ctx, 'mainnet', a))) throw new ApiError(400, 'bad_address', 'The recipient is a contract that is not a Klyro account. Give a Stellar account (G…) or a Klyro account.')
    } else await checkSide(ctx, { chain: 'stellar', chainName: 'Stellar', asset: 'USDC', assetId: '', decimals: 7 }, a, 'The recipient')
    return { kind: 'stellar', forwarder: contractBytes32(STELLAR_CCTP.mainnet.forwarder), hookData: forwarderHook(a) }
  }
  if (to.id === 'sui') {
    if (!SUI_ADDRESS.test(a) || /^0x0{24}/.test(a)) throw new ApiError(400, 'bad_address', 'The recipient is not a full, valid Sui address.')
    return { kind: 'sui', address: a.toLowerCase() as Hex }
  }
  const c = to.evm!
  if (!isAddress(a, { strict: false })) throw new ApiError(400, 'bad_address', `The recipient is not a full, valid ${to.name} address.`)
  // Mixed case is a checksum: a wrong one is a typing mistake.
  if (a !== a.toLowerCase() && a.slice(2) !== a.slice(2).toUpperCase() && getAddress(a) !== a) throw new ApiError(400, 'bad_address', 'The recipient address has a typing mistake (its capital letters do not match).')
  if ([c.usdcAddress, c.tokenMessengerAddress, c.messageTransmitterAddress, c.tokenMinterAddress].some((x) => x.toLowerCase() === a.toLowerCase())) throw new ApiError(400, 'bad_address', 'The recipient is one of the token or bridge contracts. USDC sent there is lost.')
  return getAddress(a)
}

async function price(ctx: Ctx, i: Ask, { from, to }: { from: End; to: End }) {
  const recipient = i.recipient ? await recipientFor(ctx, to, i.recipient) : null
  const opensAccount = !!recipient && typeof recipient !== 'string' && recipient.kind === 'solana' && !!recipient.createAccountFor
  const finality = FINALITY[i.speed]
  const amount = parseUnits(i.amount, 6)
  const fee = await circleFee(ctx, from, to, finality, opensAccount)
  const plan = checked(() => planFee({ amount, deliveryFee: fee.delivery, speedBps: fee.speedBps, cap: to.id === 'solana' ? CAP.solana : CAP.evm, to: to.name }))
  const quote: BridgeQuote = {
    from: from.id,
    to: to.id,
    amount: usdc(amount),
    speed: i.speed,
    fees: { delivery: usdc(plan.deliveryFee), speed: usdc(plan.speedFee), klyro: '0', total: usdc(plan.maxFee) },
    recipientGets: usdc(plan.received),
    leastRecipientGets: usdc(plan.received),
    via: 'circle',
    delivery: circleDelivers(to) ? 'automatic' : 'claim',
    usualTime: i.speed === 'fast' ? 'under a minute' : (from.evm?.standardEta ?? 'about a minute'),
    opensAccount,
  }
  return { from, to, recipient, finality, amount, plan, quote }
}

export async function quoteBridge(ctx: Ctx, i: Ask): Promise<BridgeQuote> {
  assertBridgeOn(ctx)
  const ends = await pair(ctx, i)
  return ends ? (await price(ctx, i, ends)).quote : nearQuote(ctx, i)
}

const scv = (h: Hex) => xdr.ScVal.scvBytes(Buffer.from(hexToBytes(h)))
const i128 = (v: bigint) => nativeToScVal(v, { type: 'i128' })
const u32 = (v: number) => nativeToScVal(v, { type: 'u32' })

/** One unsigned Soroban call from a regular Stellar account, simulated so a wallet is never asked to sign one that fails. */
export async function stellarCall(ctx: Ctx, source: string, contract: string, fn: string, args: xdr.ScVal[], id: BridgeStep['id'], description: string): Promise<BridgeStep> {
  const n = stellarNet(ctx)!
  const s = server(n)
  const account = await s.getAccount(source).catch(() => null)
  if (!account) throw new ApiError(400, 'bad_address', `${source.slice(0, 6)}… is not an account on Stellar. It needs some XLM to exist.`)
  const tx = new TransactionBuilder(new Account(source, account.sequenceNumber()), { fee: '10000', networkPassphrase: n.passphrase }).addOperation(new Contract(contract).call(fn, ...args)).setTimeout(600).build()
  const sim = await simulate(s, tx).catch(() => null)
  if (!sim) throw unavailable('Stellar is not answering. Try again shortly.', 'route_unavailable')
  if (rpc.Api.isSimulationError(sim) || rpc.Api.isSimulationRestore(sim)) {
    ctx.log.warn({ fn, err: rpc.Api.isSimulationError(sim) ? sim.error.slice(0, 300) : 'restore needed' }, 'a bridge call would fail on stellar')
    throw new ApiError(400, 'transaction_rejected', id === 'claim' ? 'Stellar would refuse this. It may be claimed already.' : 'Stellar would refuse this transfer. Check the balance and try again.')
  }
  return { id, description, tx: { kind: 'stellar', xdr: rpc.assembleTransaction(tx, sim).build().toXDR(), networkPassphrase: n.passphrase } }
}

interface Burn {
  amount: bigint
  domain: number
  mintRecipient: Hex
  destinationCaller: Hex
  hookData: Hex
  maxFee: bigint
  finality: number
}
type Short = (held: bigint) => ApiError
const refused = (chain: string, why: string) => new ApiError(400, 'transaction_rejected', `${chain} would refuse this. ${why}`)
export const solana = <T>(ctx: Ctx, method: string, params: unknown[]) => jsonRpc<T>(ctx, ctx.cfg.NAME_RPC_URL, 'Solana', method, params)
export const latestBlockhash = async (ctx: Ctx) => (await solana<{ value: { blockhash: string; lastValidBlockHeight: number } }>(ctx, 'getLatestBlockhash', [{ commitment: 'confirmed' }])).value

/** Runs a Solana transaction without its signatures, and says what the network would. */
export async function solanaTx(ctx: Ctx, tx: ReturnType<typeof solanaBurn>, id: BridgeStep['id']): Promise<BridgeStep['tx']> {
  const transaction = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64')
  const { value } = await solana<{ value: { err: unknown; logs: string[] | null } }>(ctx, 'simulateTransaction', [transaction, { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }])
  if (value.err) {
    const logs = (value.logs ?? []).join('\n')
    ctx.log.warn({ err: value.err, logs: logs.slice(-600) }, 'a bridge transaction would fail on solana')
    if (/insufficient lamports/i.test(logs) || /InsufficientFundsFor(Fee|Rent)|AccountNotFound/.test(JSON.stringify(value.err))) throw refused('Solana', 'The wallet needs about 0.004 SOL for the network fee and a small deposit.')
    throw refused('Solana', id === 'claim' ? 'It may be claimed already.' : 'Check the balance and try again.')
  }
  return { kind: 'solana', transaction, lastValidBlockHeight: tx.lastValidBlockHeight! }
}

export const solanaWallet = (a: string, who: string) => {
  try {
    const k = new PublicKey(a)
    if (PublicKey.isOnCurve(k.toBytes())) return k
  } catch {}
  throw new ApiError(400, 'bad_address', `${who} is not a full, valid Solana wallet address.`)
}

async function fromSolana(ctx: Ctx, sender: string, b: Burn, short: Short) {
  const owner = solanaWallet(sender, 'The sender')
  const [acct, hash] = await Promise.all([solana<{ value: { data: [string, string] } | null }>(ctx, 'getAccountInfo', [usdcAccount(owner).toBase58(), { encoding: 'base64' }]), latestBlockhash(ctx)])
  // The balance is the u64 at byte 64 of a token account.
  const held = acct.value ? Buffer.from(acct.value.data[0], 'base64').readBigUInt64LE(64) : 0n
  if (held < b.amount) throw short(held)
  return solanaTx(ctx, solanaBurn({ owner, ...hash, ...b }), 'burn')
}

/** Resolved against a node, so the wallet gets object versions and a gas budget, and one that would fail is refused here. */
export async function suiTx(ctx: Ctx, tx: ReturnType<typeof suiBurn>, id: BridgeStep['id']): Promise<BridgeStep['tx']> {
  try {
    await tx.build({ client: suiClient() })
    return { kind: 'sui', json: await tx.toJSON({ client: suiClient() }) }
  } catch (e) {
    ctx.log.warn({ err: String((e as Error)?.message ?? e).slice(0, 400) }, 'a bridge transaction would fail on sui')
    throw refused('Sui', id === 'claim' ? 'It may be claimed already, or the signer has no SUI for the network fee.' : 'The wallet needs a little SUI for the network fee.')
  }
}

async function fromSui(ctx: Ctx, sender: string, b: Burn, short: Short) {
  if (!SUI_ADDRESS.test(sender)) throw new ApiError(400, 'bad_address', 'The sender is not a full, valid Sui address.')
  const r = await suiClient().core.getBalance({ owner: sender, coinType: SUI_USDC_TYPE }).catch(() => null)
  if (!r) throw unavailable('Sui is not answering. Try again shortly.', 'route_unavailable')
  const held = BigInt(r.balance.balance)
  if (held < b.amount) throw short(held)
  return suiTx(ctx, suiBurn({ sender, ...b }), 'burn')
}

async function fromAptos(ctx: Ctx, who: string, b: Burn, short: Short): Promise<BridgeStep['tx']> {
  const sender = aptosAddress(who)
  if (!sender) throw new ApiError(400, 'bad_address', 'The sender is not a valid Aptos address.')
  const get = async <T>(path: string, init: RequestInit = {}) => {
    const r = await ctx.fetch(`${APTOS}${path}`, { ...init, signal: AbortSignal.timeout(10_000) }).catch(() => null)
    const j = (await r?.json().catch(() => null)) as T | null
    if (!r?.ok || !j) throw unavailable('Aptos is not answering. Try again shortly.', 'route_unavailable')
    return j
  }
  const [bal, acct, gas] = await Promise.all([
    get<string[]>('/view', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ function: '0x1::primary_fungible_store::balance', type_arguments: ['0x1::fungible_asset::Metadata'], arguments: [sender, APTOS_USDC] }) }),
    get<{ sequence_number: string }>(`/accounts/${sender}`),
    get<{ gas_estimate: number }>('/estimate_gas_price'),
  ])
  const held = BigInt(bal[0])
  if (held < b.amount) throw short(held)
  const [sim] = await get<{ success: boolean; vm_status: string }[]>('/transactions/simulate', { method: 'POST', headers: { 'content-type': 'application/x.aptos.signed_transaction+bcs' }, body: aptosSimulation(b, sender, BigInt(acct.sequence_number), Math.floor(Date.now() / 1000) + 300, BigInt(gas.gas_estimate)) })
  if (!sim?.success) {
    ctx.log.warn({ err: sim?.vm_status?.slice(0, 300) }, 'a bridge transaction would fail on aptos')
    throw refused('Aptos', 'The wallet needs a little APT for the network fee.')
  }
  return { kind: 'aptos', chainId: 1, bytecode: APTOS_BURN_SCRIPT, arguments: aptosArgs(b) }
}

/** The unsigned transactions for one transfer. Nothing is stored: the burn's own hash is what it is followed by. */
export async function prepareBridge(ctx: Ctx, i: z.infer<typeof transferField>): Promise<BridgeTransfer> {
  assertBridgeOn(ctx)
  const ends = await pair(ctx, i)
  if (!ends) return nearPrepare(ctx, i)
  const { from, to, recipient, finality, amount, plan, quote } = await price(ctx, i, ends)
  if (i.maxFee && plan.maxFee > parseUnits(i.maxFee, 6)) throw new ApiError(409, 'fee_above_limit', `Fees are now ${quote.fees.total} USDC, above your limit of ${i.maxFee}. Show the new price and ask again.`)
  const out = (steps: BridgeStep[], again: boolean): BridgeTransfer => ({ quote, sender: i.sender, recipient: i.recipient, steps, again, follow: { from: from.id, id: null } })
  const burnText = `Send ${quote.amount} USDC from ${from.name}. ${quote.recipientGets} USDC arrives on ${to.name}.`

  if (from.evm) {
    const c = from.evm
    if (!isAddress(i.sender, { strict: false })) throw new ApiError(400, 'bad_address', `The sender is not a full, valid ${from.name} address.`)
    const me = getAddress(i.sender)
    const [held, allowed] = await Promise.all([uint(ctx, c, encodeFunctionData({ abi: ERC20, functionName: 'balanceOf', args: [me] })), uint(ctx, c, encodeFunctionData({ abi: ERC20, functionName: 'allowance', args: [me, getAddress(c.tokenMessengerAddress)] }))])
    if (held < amount) throw new ApiError(400, 'insufficient_balance', `The sender holds ${usdc(held)} USDC on ${from.name}.`)
    const tx = (contract: string, data: Hex) => ({ kind: 'evm' as const, chainId: c.chainId, to: contract, data, value: '0' })
    const burn = checked(() => burnData({ amount, domain: to.domain, recipient: recipient!, burnToken: c.usdcAddress, maxFee: plan.maxFee, finality }))
    return out([...(allowed < amount ? [{ id: 'approve' as const, description: `Let Circle take exactly ${quote.amount} USDC on ${from.name}.`, tx: tx(c.usdcAddress, approveData(c.tokenMessengerAddress, amount)) }] : []), { id: 'burn' as const, description: burnText, tx: tx(c.tokenMessengerAddress, burn) }], false)
  }

  const target = checked(() => recipientAndHook(recipient!, to.domain))
  const short = (held: bigint) => new ApiError(400, 'insufficient_balance', `The sender holds ${usdc(held)} USDC on ${from.name}.`)
  const step = (tx: BridgeStep['tx']) => out([{ id: 'burn', description: burnText, tx }], false)
  if (from.id === 'solana') return step(await fromSolana(ctx, i.sender, { amount, domain: to.domain, ...target, maxFee: plan.maxFee, finality }, short))
  if (from.id === 'sui') return step(await fromSui(ctx, i.sender, { amount, domain: to.domain, ...target, maxFee: plan.maxFee, finality }, short))
  if (from.id === 'aptos') return step(await fromAptos(ctx, i.sender, { amount, domain: to.domain, ...target, maxFee: plan.maxFee, finality }, short))

  const n = stellarNet(ctx)!
  if (!StrKey.isValidEd25519PublicKey(i.sender)) throw new ApiError(400, 'bad_address', 'The sender must be a regular Stellar account (G…). A Klyro account sends from the Klyro app.')
  const messenger = STELLAR_CCTP.mainnet.tokenMessengerMinter
  const me = new Address(i.sender).toScVal()
  const [held, allowed] = (await Promise.all([read(n, n.usdcSac!, 'balance', [me]), read(n, n.usdcSac!, 'allowance', [me, new Address(messenger).toScVal()])]).catch(() => {
    throw unavailable('Stellar is not answering, or that account holds no USDC. Try again shortly.', 'route_unavailable')
  })) as [bigint, bigint]
  // Stellar's USDC has 7 decimals and Circle counts 6.
  const units = amount * 10n
  if (held < units) throw new ApiError(400, 'insufficient_balance', `The sender holds ${formatUnits(held, 7)} USDC on Stellar.`)
  if (allowed < units) {
    const { sequence } = await server(n).getLatestLedger()
    // Soroban takes one call a transaction, and the burn cannot be checked until this has landed.
    return out([await stellarCall(ctx, i.sender, n.usdcSac!, 'approve', [me, new Address(messenger).toScVal(), i128(units), u32(sequence + 200)], 'approve', `Let Circle take exactly ${quote.amount} USDC on Stellar. The transfer itself comes next.`)], true)
  }
  const { fn, args } = stellarBurn(n.usdcSac!, i.sender, { amount, domain: to.domain, ...target, maxFee: plan.maxFee, finality })
  return out([await stellarCall(ctx, i.sender, messenger, fn, args, 'burn', burnText)], false)
}

/** Circle's burn on Stellar, where USDC has 7 decimals: amounts here are its 6-decimal units. */
export function stellarBurn(usdcSac: string, sender: string, b: Burn) {
  const args = [new Address(sender).toScVal(), i128(b.amount * 10n), u32(b.domain), scv(b.mintRecipient), new Address(usdcSac).toScVal(), scv(b.destinationCaller), i128(b.maxFee * 10n), u32(b.finality)]
  return b.hookData === '0x' ? { fn: 'deposit_for_burn', args } : { fn: 'deposit_for_burn_with_hook', args: [...args, scv(b.hookData)] }
}

interface IrisMessage {
  status?: string
  message?: string
  attestation?: string
  forwardState?: string
  forwardTxHash?: string
  destinationMintTxHash?: string
  forwardErrorCode?: string
}
async function messageOf(ctx: Ctx, from: string, txHash: string) {
  assertBridgeOn(ctx)
  const f = end(from)
  if (!f) throw new ApiError(400, 'route_unavailable', `"${from}" is not a chain USDC leaves from here.`)
  if (!(f.evm || f.id === 'aptos' ? /^0x[0-9a-fA-F]{64}$/ : f.id === 'stellar' ? /^[0-9a-fA-F]{64}$/ : f.id === 'sui' ? /^[1-9A-HJ-NP-Za-km-z]{43,44}$/ : /^[1-9A-HJ-NP-Za-km-z]{80,90}$/).test(txHash)) throw bad(`That is not a ${f.name} transaction hash.`)
  const r = await ctx.fetch(`${IRIS}/v2/messages/${f.domain}?transactionHash=${txHash}`, { signal: AbortSignal.timeout(12_000) }).catch(() => null)
  if (r?.status === 404) return { from: f, m: null, parsed: null }
  const j = (await r?.json().catch(() => null)) as { messages?: IrisMessage[] } | null
  if (!r?.ok || !j) throw unavailable("Circle's status service is not answering. Try again shortly.", 'route_unavailable')
  const m = j.messages?.[0] ?? null
  const signed = m?.status === 'complete' && /^0x[0-9a-f]+$/i.test(m.message ?? '') && /^0x[0-9a-f]+$/i.test(m.attestation ?? '')
  let parsed = null
  if (signed)
    try {
      parsed = parseMessage(m!.message as Hex)
    } catch {
      throw new ApiError(400, 'not_a_transfer', 'That transaction is not a USDC transfer.')
    }
  return { from: f, m, parsed }
}

/** Where a transfer is, from Circle or NEAR Intents: Klyro keeps no record of it. */
export async function bridgeStatus(ctx: Ctx, from: string, txHash: string): Promise<BridgeStatus> {
  if (from === 'near') {
    assertBridgeOn(ctx)
    return nearStatus(ctx, txHash)
  }
  const { from: f, m, parsed } = await messageOf(ctx, from, txHash)
  const to = parsed ? ([...Object.keys(BRIDGE_CHAINS), ...Object.keys(OTHER)].find((x) => end(x)!.domain === parsed.destinationDomain) ?? null) : null
  const base = { from: f.id, to, amount: parsed ? usdc(parsed.amount) : null, deliveryTx: null, reason: null }
  if (!m) return { ...base, state: 'waiting' }
  const fwd = m.forwardState?.toUpperCase()
  if (m.destinationMintTxHash || fwd === 'COMPLETE') return { ...base, state: 'delivered', deliveryTx: m.destinationMintTxHash ?? m.forwardTxHash ?? null }
  if (fwd === 'FAILED') return { ...base, state: 'failed', reason: m.forwardErrorCode ?? null }
  if (!parsed) return { ...base, state: 'waiting' }
  return { ...base, state: fwd ? 'delivering' : 'claimable', deliveryTx: m.forwardTxHash ?? null }
}

/** The unsigned mint for a transfer Circle has signed and nobody has delivered. */
export async function claimStep(ctx: Ctx, from: string, txHash: string, payer?: string): Promise<BridgeStep> {
  const { m, parsed } = await messageOf(ctx, from, txHash)
  if (!m) throw notFound('Circle has not seen that transfer yet.')
  if (!parsed) throw new ApiError(409, 'not_ready', 'Circle has not signed this transfer yet. Try again shortly.')
  const [message, attestation] = [m.message as Hex, m.attestation as Hex]
  if (parsed.destinationDomain === STELLAR_DOMAIN) {
    if (!payer || !StrKey.isValidEd25519PublicKey(payer)) throw bad('Send `payer`: the Stellar account (G…) that will sign and pay the small network fee.')
    if (parsed.mintRecipient !== contractBytes32(STELLAR_CCTP.mainnet.forwarder)) throw new ApiError(400, 'not_a_transfer', "That transfer does not go through Circle's Stellar forwarder.")
    return stellarCall(ctx, payer, STELLAR_CCTP.mainnet.forwarder, 'mint_and_forward', [scv(message), scv(attestation)], 'claim', `Deliver ${usdc(parsed.amount - parsed.feeExecuted)} USDC on Stellar.`)
  }
  const text = `Deliver ${usdc(parsed.amount - parsed.feeExecuted)} USDC on`
  if (parsed.destinationDomain === SUI_DOMAIN) {
    if (!payer || !SUI_ADDRESS.test(payer)) throw bad('Send `payer`: the Sui address that will sign and pay the small network fee.')
    return { id: 'claim', description: `${text} Sui.`, tx: await suiTx(ctx, suiMint({ sender: payer, message, attestation }), 'claim') }
  }
  if (parsed.destinationDomain === SOLANA_DOMAIN) {
    if (!payer) throw bad('Send `payer`: the Solana wallet that will sign and pay the small network fee.')
    const key = solanaWallet(payer, 'The payer')
    const [m, hash] = await Promise.all([solana<{ value: { data: [string, string] } | null }>(ctx, 'getAccountInfo', [messengerAccount().toBase58(), { encoding: 'base64' }]), latestBlockhash(ctx)])
    if (!m.value) throw unavailable('Solana is not answering. Try again shortly.', 'route_unavailable')
    return { id: 'claim', description: `${text} Solana.`, tx: await solanaTx(ctx, solanaMint({ payer: key, ...hash, message, attestation, messenger: Buffer.from(m.value.data[0], 'base64') }), 'claim') }
  }
  const c = Object.values(BRIDGE_CHAINS).find((x) => x.cctpDomainId === parsed.destinationDomain)
  if (!c) throw new ApiError(400, 'route_unavailable', 'Klyro cannot build the last step for that chain. Circle delivers it, or any CCTP tool can.')
  return { id: 'claim', description: `Deliver ${usdc(parsed.amount - parsed.feeExecuted)} USDC on ${c.name}.`, tx: { kind: 'evm', chainId: c.chainId, to: c.messageTransmitterAddress, data: receiveData(message, attestation), value: '0' } }
}

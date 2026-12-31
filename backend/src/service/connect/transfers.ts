/**
 * Plain crypto transfers for Connect apps: one coin, on its own network, from one wallet to another (MON to MON). Klyro checks
 * the request and returns an unsigned transaction; the sender's own wallet signs, sends and pays the network fee. Klyro never
 * holds the money, adds no fee and stores nothing. A different coin or network is a swap (swaps.ts).
 *
 * `transferStatus` reads a transaction from the chain and says who received what, so an app can also use it to check that it
 * was paid. Only the coins listed here count: a worthless token named "USDC" has another contract, and is left out.
 *
 * Mainnet only. A chain that does not answer is an error, never "not paid".
 */
import { BASE_FEE, Horizon, Operation, StrKey, TransactionBuilder, Account, Address, Asset, nativeToScVal } from '@stellar/stellar-sdk'
import { ComputeBudgetProgram, PublicKey, SystemProgram, Transaction as SolTransaction, TransactionInstruction } from '@solana/web3.js'
import { Transaction as SuiTransaction, coinWithBalance } from '@mysten/sui/transactions'
import { BRIDGE_CHAINS } from '@klyro/sdk/bridge'
import { encodeFunctionData, formatUnits, getAddress, parseAbi, parseUnits, toHex, type Hex } from 'viem'
import { z } from 'zod'
import { switchOf } from '../../chains/switches'
import type { Ctx } from '../../configuration/context'
import { ApiError, bad, unavailable } from '../../exception/errors'
import { SOL_USDC, SOL_USDT, tokenAccountOf } from '../../gateway/solana-wallet'
import { cleanAddress } from '../stellar/bridge'
import { toUnits, fromUnits } from '../stellar/actions'
import { findKlyroWallet } from '../stellar/klyro-payouts'
import { stellarNet, type StellarDeployment } from '../stellar/net'
import { jsonRpc, latestBlockhash, solana, solanaTx, solanaWallet, stellarCall, suiTx } from '../usdc-bridge/bridge'
import { SUI_ADDRESS, SUI_USDC_TYPE, suiClient } from '../usdc-bridge/sui'
import { checkAddress } from './naira-settle'
import { toKlyroId } from './networks'
import { checkSide, type Coin } from './swaps'

/** `contract` is null for the network's own coin. */
interface Token {
  contract: string | null
  decimals: number
}
interface Net {
  name: string
  evm?: { chainId: number; rpc: string }
  assets: Record<string, Token>
}
const own = (decimals: number): Token => ({ contract: null, decimals })
const evm = (id: keyof typeof BRIDGE_CHAINS, coin: string, usdt?: string, rpc?: string): Net => {
  const c = BRIDGE_CHAINS[id]
  return { name: c.name, evm: { chainId: c.chainId, rpc: rpc ?? c.rpcUrl }, assets: { [coin]: own(18), USDC: { contract: c.usdcAddress, decimals: 6 }, ...(usdt ? { USDT: { contract: usdt, decimals: 6 } } : {}) } }
}
const SUI_COIN = '0x2::sui::SUI'
/**
 * A node must answer for any transaction, or `transferStatus` can't tell "not seen" from "down": the bridge's nodes for Optimism
 * and Polygon refuse older ones, so those two have their own. The names are the ones swaps use. Every contract is the issuer's own, the same one swaps
 * deliver.
 */
const NETS: Record<string, Net> = {
  monad: evm('monad', 'MON', '0xe7cd86e13AC4309349F30B3435a9d337750fC82D'),
  base: evm('base', 'ETH'),
  eth: evm('ethereum', 'ETH', '0xdAC17F958D2ee523a2206206994597C13D831ec7'),
  arb: evm('arbitrum', 'ETH', '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9'),
  op: evm('optimism', 'ETH', '0x94b008aA00579c1307B0EF2c499aD98a8ce58e58', 'https://mainnet.optimism.io'),
  pol: evm('polygon', 'POL', '0xc2132D05D31c914a87C6611C10748AEb04B58e8F', 'https://1rpc.io/matic'),
  avax: evm('avalanche', 'AVAX', '0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7'),
  // Both dollars have 18 decimals on BNB Chain.
  bsc: { name: 'BNB Chain', evm: { chainId: 56, rpc: 'https://bsc-dataseed.bnbchain.org' }, assets: { BNB: own(18), USDC: { contract: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', decimals: 18 }, USDT: { contract: '0x55d398326f99059fF775485246999027B3197955', decimals: 18 } } },
  injective: evm('injective', 'INJ'),
  sol: { name: 'Solana', assets: { SOL: own(9), USDC: { contract: SOL_USDC, decimals: 6 }, USDT: { contract: SOL_USDT, decimals: 6 } } },
  sui: { name: 'Sui', assets: { SUI: { contract: SUI_COIN, decimals: 9 }, USDC: { contract: SUI_USDC_TYPE, decimals: 6 } } },
  stellar: { name: 'Stellar', assets: { XLM: own(7), USDC: { contract: null, decimals: 7 } } },
}

export const address = z.string().max(200).transform((v) => cleanAddress(v))
export const chainField = z.string().trim().toLowerCase().max(20)
export const assetField = z.string().trim().toUpperCase().max(12)
export const amountText = z.string().regex(/^\d{1,30}(\.\d{1,18})?$/, 'a decimal amount as text, like "25.5"')
export const transferField = z
  .object({
    chain: chainField,
    asset: assetField,
    amount: amountText,
    sender: address,
    recipient: address,
  })
  .strict()

export type TransferTx = { kind: 'evm'; chainId: number; to: string; data: string; value: string } | { kind: 'solana'; transaction: string; lastValidBlockHeight: number } | { kind: 'sui'; json: string } | { kind: 'stellar'; xdr: string; networkPassphrase: string }
export interface Transfer {
  chain: string
  chainName: string
  asset: string
  amount: string
  sender: string
  /** The address that is paid: a Klyro ID is shown as the address it stands for. */
  recipient: string
  /** About what the network takes from the sender, in its own coin. Null where the wallet works it out. */
  networkFee: { asset: string; amount: string } | null
  /** Solana tokens: the sender also pays to open the recipient's token account, about 0.002 SOL. */
  opensAccount: boolean
  tx: TransferTx
}
export interface TransferStatus {
  chain: string
  txHash: string
  /** `waiting`: the network does not show it (yet). It is never proof that nothing was sent. */
  state: 'waiting' | 'confirmed' | 'failed'
  /** The network can no longer undo it. */
  final: boolean
  /** When the network took it. */
  at: string | null
  /** What each address gained, in listed coins only. */
  received: Move[]
  /** What each address lost. On Solana and Sui the network fee is part of it. */
  sent: Move[]
}
type Move = { address: string; asset: string; amount: string }

function mainnet(ctx: Ctx): StellarDeployment {
  const n = stellarNet(ctx)
  if (n?.name !== 'mainnet') throw unavailable('Transfers run on mainnet only.', 'not_configured')
  return n
}
export function transferAssets(ctx: Ctx) {
  mainnet(ctx)
  return Object.entries(NETS).flatMap(([chain, n]) => Object.entries(n.assets).map(([asset, a]) => ({ chain, chainName: n.name, asset, decimals: a.decimals, contract: chain === 'stellar' && asset === 'USDC' ? `USDC:${stellarNet(ctx)!.usdcIssuer}` : a.contract })))
}
const netOf = (chain: string): Net => {
  if (!Object.hasOwn(NETS, chain)) throw new ApiError(400, 'unsupported_asset', `Transfers don't run on "${chain}". GET /v1/connect/transfers/assets lists where they do.`)
  return NETS[chain]
}
async function assertRunning(ctx: Ctx, chain: string, n: Net) {
  const s = n.evm ? await switchOf(ctx, 'evm', chain) : await switchOf(ctx, chain === 'sol' ? 'solana' : chain, 'mainnet')
  if (!s.enabled) throw unavailable(`Klyro has paused ${n.name} for now. Try again later.`, 'chain_paused')
}
const refuse = (field: string, name: string) => new ApiError(400, 'bad_address', `${field} is not a full, valid ${name} address.`)
const short = (held: bigint, a: Token, asset: string, name: string) => new ApiError(400, 'insufficient_balance', `The sender holds ${formatUnits(held, a.decimals)} ${asset} on ${name}.`)

/** A coin and an amount of it, checked. `amount` is written the short way. */
export function coinUnits(i: { chain: string; asset: string; amount: string }) {
  const n = netOf(i.chain)
  if (!Object.hasOwn(n.assets, i.asset)) throw new ApiError(400, 'unsupported_asset', `${i.asset} can't be sent on ${n.name} here. GET /v1/connect/transfers/assets lists what can.`)
  const a = n.assets[i.asset]
  if ((i.amount.split('.')[1] ?? '').length > a.decimals) throw bad(`${i.asset} on ${n.name} has at most ${a.decimals} decimals.`)
  const units = parseUnits(i.amount, a.decimals)
  if (units <= 0n) throw bad('Enter an amount above zero.')
  return { a, units, amount: formatUnits(units, a.decimals) }
}

/** A Klyro ID as its owner's address there; anything else as it is. Stellar looks its own up. */
async function byKlyroId(ctx: Ctx, chain: string, asset: string, who: string) {
  const coins = async (): Promise<Coin[]> => transferAssets(ctx).map((c) => ({ ...c, assetId: '', token: c.contract ?? undefined }))
  return (await toKlyroId(ctx, { from: { chain, asset }, to: { chain, asset, address: who }, amount: '1', refundTo: who, slippageBps: 100 }, coins)).to.address
}

/** An address that will be paid, or will pay, written as `transferStatus` writes it. Refuses one that can't be right. */
export async function receiver(ctx: Ctx, chain: string, asset: string, given: string, field: string): Promise<string> {
  const net = mainnet(ctx)
  const n = netOf(chain)
  await assertRunning(ctx, chain, n)
  const who = await byKlyroId(ctx, chain, asset, given)
  if (n.evm) {
    checkAddress(chain === 'injective' ? 'base' : chain, who, field)
    if (Object.values(n.assets).some((x) => x.contract?.toLowerCase() === who.toLowerCase())) throw new ApiError(400, 'bad_address', `${field} is a token's own contract. Money sent there is lost.`)
    return getAddress(who)
  }
  if (chain === 'sol') return solanaWallet(who, field).toBase58()
  if (chain === 'sui') {
    checkAddress('sui', who, field)
    return who.toLowerCase()
  }
  if (!StrKey.isValidEd25519PublicKey(who)) {
    const klyro = await findKlyroWallet(ctx, net.name, who)
    if (!klyro) throw new ApiError(400, 'bad_address', `${field} is not a Stellar account (G…), a Klyro account or a Klyro ID.`)
    return klyro.address
  }
  if (field !== 'payer') await checkSide(ctx, { chain, asset }, who, field)
  return who
}

/** The unsigned transaction for one transfer, tried against the network first so a wallet is not asked to sign one that fails. */
export async function prepareTransfer(ctx: Ctx, i: z.infer<typeof transferField>): Promise<Transfer> {
  const stellar = mainnet(ctx)
  const n = netOf(i.chain)
  const { a, units } = coinUnits(i)
  await assertRunning(ctx, i.chain, n)
  const resolved = await byKlyroId(ctx, i.chain, i.asset, i.recipient)
  const args = { ...i, recipient: resolved, units, a, n }
  const r = n.evm ? await fromEvm(ctx, args) : i.chain === 'sol' ? await fromSolana(ctx, args) : i.chain === 'sui' ? await fromSui(ctx, args) : await fromStellar(ctx, stellar, args)
  return { chain: i.chain, chainName: n.name, asset: i.asset, amount: formatUnits(units, a.decimals), networkFee: null, opensAccount: false, ...r }
}

type Args = z.infer<typeof transferField> & { units: bigint; a: Token; n: Net }
type Built = Pick<Transfer, 'sender' | 'recipient' | 'tx'> & Partial<Pick<Transfer, 'networkFee' | 'opensAccount'>>
const differ = (from: string, to: string) => {
  if (from === to) throw new ApiError(400, 'bad_address', 'The sender and the recipient are the same address.')
}

const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function transfer(address to, uint256 amount) returns (bool)'])
async function fromEvm(ctx: Ctx, { chain, asset, units, a, n, ...i }: Args): Promise<Built> {
  // Injective is not a swap network, so its addresses are checked by Base's rules: the same 0x address.
  const rules = chain === 'injective' ? 'base' : chain
  checkAddress(rules, i.sender, 'sender')
  checkAddress(rules, i.recipient, 'recipient')
  const [sender, recipient] = [getAddress(i.sender), getAddress(i.recipient)]
  differ(sender, recipient)
  if (Object.values(n.assets).some((x) => x.contract?.toLowerCase() === recipient.toLowerCase())) throw new ApiError(400, 'bad_address', "recipient is a token's own contract. Money sent there is lost.")
  const rpc = <T>(method: string, params: unknown[]) => jsonRpc<T>(ctx, n.evm!.rpc, n.name, method, params)
  const num = (v: string) => {
    // An empty answer is a network without that token, never a balance of zero.
    if (!/^0x[0-9a-f]+$/i.test(v)) throw unavailable(`${n.name} is not answering. Try again shortly.`, 'route_unavailable')
    return BigInt(v)
  }
  const [coins, held, price] = await Promise.all([
    rpc<string>('eth_getBalance', [sender, 'latest']).then(num),
    a.contract ? rpc<string>('eth_call', [{ to: a.contract, data: encodeFunctionData({ abi: ERC20, functionName: 'balanceOf', args: [sender] }) }, 'latest']).then(num) : null,
    rpc<string>('eth_gasPrice', []).then(num),
  ])
  if ((held ?? coins) < units) throw short(held ?? coins, a, asset, n.name)
  const call = a.contract ? { to: getAddress(a.contract), data: encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [recipient, units] }), value: 0n } : { to: recipient, data: '0x' as Hex, value: units }
  const coin = Object.keys(n.assets).find((k) => !n.assets[k].contract)!
  const needGas = () => new ApiError(400, 'insufficient_balance', `The sender needs a little more ${coin} on ${n.name} for the network fee.`)
  if (coins <= call.value) throw needGas()
  // Asked by hand: a refusal here is about this transfer, not about the network being down.
  const r = await ctx.fetch(n.evm!.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_estimateGas', params: [{ from: sender, to: call.to, data: call.data, value: toHex(call.value) }] }), signal: AbortSignal.timeout(10_000) }).catch(() => null)
  const j = (await r?.json().catch(() => null)) as { result?: string; error?: { message?: string } } | null
  if (!j || (!j.result && !j.error)) throw unavailable(`${n.name} is not answering. Try again shortly.`, 'route_unavailable')
  if (!j.result) {
    const why = String(j.error?.message ?? '').slice(0, 300)
    ctx.log.warn({ chain, err: why }, 'a transfer would fail')
    if (/insufficient (funds|balance)/i.test(why)) throw needGas()
    if (/revert/i.test(why)) throw new ApiError(400, 'transaction_rejected', `${n.name} would refuse this transfer. The recipient may be a contract that can't take ${asset}.`)
    throw unavailable(`${n.name} is not answering. Try again shortly.`, 'route_unavailable')
  }
  const fee = num(j.result) * price
  if (coins < call.value + fee) throw needGas()
  return { sender, recipient, networkFee: { asset: coin, amount: formatUnits(fee, 18) }, tx: { kind: 'evm', chainId: n.evm!.chainId, to: call.to, data: call.data, value: call.value.toString() } }
}

const TOKEN_PROGRAM = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const ATA_PROGRAM = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
/** What Solana keeps in an account for it to exist. */
const SOL_RENT = 890_880n
type SolInfo = { lamports: number; owner: string; data: [string, string] } | null
async function fromSolana(ctx: Ctx, { asset, units, a, n, ...i }: Args): Promise<Built> {
  const [from, to] = [solanaWallet(i.sender, 'sender'), solanaWallet(i.recipient, 'recipient')]
  differ(from.toBase58(), to.toBase58())
  const accounts = a.contract ? [tokenAccountOf(from.toBase58(), a.contract), tokenAccountOf(to.toBase58(), a.contract)] : []
  const [{ value }, hash] = await Promise.all([solana<{ value: SolInfo[] }>(ctx, 'getMultipleAccounts', [[from.toBase58(), to.toBase58(), ...accounts.map(String)], { encoding: 'base64', commitment: 'confirmed' }]), latestBlockhash(ctx)])
  if (!Array.isArray(value) || value.length !== 2 + accounts.length) throw unavailable('Solana is not answering. Try again shortly.', 'route_unavailable')
  const [me, them, mine, theirs] = value
  if (them && them.owner !== SystemProgram.programId.toBase58()) throw new ApiError(400, 'bad_address', "recipient is a token or program account. Give the wallet's own Solana address.")
  // The balance is the u64 at byte 64 of a token account.
  const held = a.contract ? (mine ? Buffer.from(mine.data[0], 'base64').readBigUInt64LE(64) : 0n) : BigInt(me?.lamports ?? 0)
  if (held < units) throw short(held, a, asset, n.name)
  const tx = new SolTransaction({ feePayer: from, ...hash }).add(ComputeBudgetProgram.setComputeUnitLimit({ units: 60_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100_000 }))
  if (!a.contract) {
    if (!them && units < SOL_RENT) throw new ApiError(400, 'below_minimum', 'A new Solana address must receive at least 0.00089088 SOL.')
    tx.add(SystemProgram.transfer({ fromPubkey: from, toPubkey: to, lamports: units }))
  } else {
    const [src, dst, mint] = [new PublicKey(accounts[0]), new PublicKey(accounts[1]), new PublicKey(a.contract)]
    const key = (pubkey: PublicKey, isSigner = false, isWritable = false) => ({ pubkey, isSigner, isWritable })
    // Opens the recipient's account for this token if it is not there; does nothing if it is.
    if (!theirs) tx.add(new TransactionInstruction({ programId: ATA_PROGRAM, keys: [key(from, true, true), key(dst, false, true), key(to), key(mint), key(SystemProgram.programId), key(TOKEN_PROGRAM)], data: Buffer.from([1]) }))
    const data = Buffer.alloc(10)
    data.writeUInt8(12, 0) // TransferChecked
    data.writeBigUInt64LE(units, 1)
    data.writeUInt8(a.decimals, 9)
    tx.add(new TransactionInstruction({ programId: TOKEN_PROGRAM, keys: [key(src, false, true), key(mint), key(dst, false, true), key(from, true)], data }))
  }
  // 5,000 lamports for the signature and 6,000 for priority (60,000 units at 0.1 each).
  return { sender: from.toBase58(), recipient: to.toBase58(), opensAccount: !!a.contract && !theirs, networkFee: { asset: 'SOL', amount: '0.000011' }, tx: (await solanaTx(ctx, tx, 'burn')) as TransferTx }
}

async function fromSui(ctx: Ctx, { asset, units, a, n, ...i }: Args): Promise<Built> {
  if (!SUI_ADDRESS.test(i.sender)) throw refuse('sender', 'Sui')
  checkAddress('sui', i.recipient, 'recipient')
  const [sender, recipient] = [i.sender.toLowerCase(), i.recipient.toLowerCase()]
  differ(sender, recipient)
  const r = await suiClient().core.getBalance({ owner: sender, coinType: a.contract! }).catch(() => null)
  if (!r) throw unavailable('Sui is not answering. Try again shortly.', 'route_unavailable')
  const held = BigInt(r.balance.balance)
  if (held < units) throw short(held, a, asset, n.name)
  const tx = new SuiTransaction()
  tx.setSender(sender)
  tx.transferObjects([a.contract === SUI_COIN ? tx.splitCoins(tx.gas, [units])[0] : tx.add(coinWithBalance({ type: a.contract!, balance: units, useGasCoin: false }))], recipient)
  return { sender, recipient, tx: (await suiTx(ctx, tx, 'burn')) as TransferTx }
}

const HORIZON = 'https://horizon.stellar.org'
async function horizon<T>(ctx: Ctx, path: string): Promise<T | null> {
  const r = await ctx.fetch(`${HORIZON}${path}`, { signal: AbortSignal.timeout(10_000) }).catch(() => null)
  if (r?.status === 404) return null
  const j = (await r?.json().catch(() => null)) as T | null
  if (!r?.ok || !j) throw unavailable('Stellar is not answering. Try again shortly.', 'route_unavailable')
  return j
}
type HorizonAccount = Pick<Horizon.ServerApi.AccountRecord, 'sequence' | 'subentry_count'> & { num_sponsoring?: number; num_sponsored?: number; balances: { asset_type: string; asset_code?: string; asset_issuer?: string; balance: string; selling_liabilities?: string }[] }
async function fromStellar(ctx: Ctx, net: StellarDeployment, { asset, units, a, n, sender, ...i }: Args): Promise<Built> {
  if (StrKey.isValidContract(sender)) throw new ApiError(400, 'bad_address', 'sender is a contract account (C…). A Klyro account sends from the Klyro app or popup.')
  if (!StrKey.isValidEd25519PublicKey(sender)) throw refuse('sender', 'Stellar')
  const regular = StrKey.isValidEd25519PublicKey(i.recipient)
  const klyro = regular ? null : await findKlyroWallet(ctx, net.name, i.recipient)
  if (!regular && !klyro) throw new ApiError(400, 'bad_address', 'recipient is not a Stellar account (G…), a Klyro account or a Klyro ID.')
  const recipient = klyro?.address ?? i.recipient
  differ(sender, recipient)
  if (regular) await checkSide(ctx, { chain: 'stellar', asset }, recipient, 'recipient')
  const me = await horizon<HorizonAccount>(ctx, `/accounts/${sender}`)
  if (!me) throw new ApiError(400, 'bad_address', 'sender is not an account on Stellar yet. It needs some XLM to exist.')
  const line = me.balances.find((b) => (asset === 'XLM' ? b.asset_type === 'native' : b.asset_code === 'USDC' && b.asset_issuer === net.usdcIssuer))
  const fee = Number(BASE_FEE) * 100
  // XLM an account must keep: 0.5 for itself twice over, 0.5 for each thing it holds, and the network fee.
  const kept = asset === 'XLM' ? BigInt(fee) + BigInt(2 + me.subentry_count + (me.num_sponsoring ?? 0) - (me.num_sponsored ?? 0)) * 5_000_000n : 0n
  const free = line ? toUnits(line.balance) - toUnits(line.selling_liabilities ?? '0') - kept : 0n
  if (free < units) throw new ApiError(400, 'insufficient_balance', `The sender can send ${fromUnits(free > 0n ? free : 0n)} ${asset} on Stellar${kept ? ', after the XLM the network makes it keep' : ''}.`)
  if (klyro) {
    // A classic payment can't reach a contract account: this calls the token itself.
    const contract = asset === 'XLM' ? Asset.native().contractId(net.passphrase) : net.usdcSac!
    const { tx } = await stellarCall(ctx, sender, contract, 'transfer', [new Address(sender).toScVal(), new Address(recipient).toScVal(), nativeToScVal(units, { type: 'i128' })], 'burn', '')
    return { sender, recipient, tx: tx as TransferTx }
  }
  const tx = new TransactionBuilder(new Account(sender, me.sequence), { fee: String(fee), networkPassphrase: net.passphrase }).addOperation(Operation.payment({ destination: recipient, asset: asset === 'XLM' ? Asset.native() : new Asset('USDC', net.usdcIssuer), amount: fromUnits(units) })).setTimeout(600).build()
  return { sender, recipient, networkFee: { asset: 'XLM', amount: fromUnits(BigInt(fee)) }, tx: { kind: 'stellar', xdr: tx.toXDR(), networkPassphrase: net.passphrase } }
}

const HASH: Record<string, RegExp> = { sol: /^[1-9A-HJ-NP-Za-km-z]{80,90}$/, sui: /^[1-9A-HJ-NP-Za-km-z]{43,44}$/, stellar: /^[0-9a-fA-F]{64}$/ }
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
type Seen = Pick<TransferStatus, 'state' | 'final' | 'at'> & { moved: Moved }
/** What each address gained or lost, by "address asset". */
type Moved = Map<string, bigint>
const add = (m: Moved, who: string, asset: string, v: bigint) => m.set(`${who} ${asset}`, (m.get(`${who} ${asset}`) ?? 0n) + v)

const time = (secs: number | null | undefined) => (secs ? new Date(secs * 1000).toISOString() : null)

/** A transaction hash, written one way, so the same payment is never taken for two. */
export function cleanHash(chain: string, hash: string) {
  const n = netOf(chain)
  if (!(n.evm ? /^0x[0-9a-fA-F]{64}$/ : HASH[chain]).test(hash)) throw bad(`That is not a ${n.name} transaction hash.`)
  // Solana's and Sui's are base58, where capitals matter.
  return n.evm || chain === 'stellar' ? hash.toLowerCase() : hash
}

/** What a transaction did, read from its chain. */
export async function transferStatus(ctx: Ctx, chain: string, txHash: string): Promise<TransferStatus> {
  const net = mainnet(ctx)
  const n = netOf(chain)
  cleanHash(chain, txHash)
  const seen = await (n.evm ? seenEvm(ctx, n, txHash) : chain === 'sol' ? seenSolana(ctx, n, txHash) : chain === 'sui' ? seenSui(n, txHash) : seenStellar(ctx, net, txHash))
  if (!seen) return { chain, txHash, state: 'waiting', final: false, at: null, received: [], sent: [] }
  const side = (sign: bigint): Move[] =>
    [...seen.moved].filter(([, v]) => v * sign > 0n).map(([k, v]) => {
      const [address, asset] = k.split(' ')
      return { address, asset, amount: formatUnits(v * sign, n.assets[asset].decimals) }
    })
  const ok = seen.state === 'confirmed'
  return { chain, txHash, state: seen.state, final: seen.final, at: seen.at, received: ok ? side(1n) : [], sent: ok ? side(-1n) : [] }
}
const assetOf = (n: Net, token: string) => Object.keys(n.assets).find((k) => n.assets[k].contract?.toLowerCase() === token.toLowerCase())

async function seenEvm(ctx: Ctx, n: Net, hash: string): Promise<Seen | null> {
  const rpc = <T>(method: string, params: unknown[]) => jsonRpc<T>(ctx, n.evm!.rpc, n.name, method, params)
  type Receipt = { status: string; blockNumber: string; logs: { address: string; topics: string[]; data: string }[] } | null
  const [r, t, last] = await Promise.all([rpc<Receipt>('eth_getTransactionReceipt', [hash]), rpc<{ from: string; to: string | null; value: string } | null>('eth_getTransactionByHash', [hash]), rpc<{ number: string } | null>('eth_getBlockByNumber', ['finalized', false])])
  if (!r || !t) return null
  const block = await rpc<{ timestamp?: string } | null>('eth_getBlockByNumber', [r.blockNumber, false])
  const moved: Moved = new Map()
  const coin = Object.keys(n.assets).find((k) => !n.assets[k].contract)!
  if (t.to) {
    add(moved, getAddress(t.from), coin, -BigInt(t.value))
    add(moved, getAddress(t.to), coin, BigInt(t.value))
  }
  for (const l of r.logs) {
    const asset = l.topics[0] === TRANSFER && l.topics.length === 3 ? assetOf(n, l.address) : undefined
    if (!asset) continue
    const [from, to] = [l.topics[1], l.topics[2]].map((x) => getAddress(`0x${x.slice(26)}`))
    add(moved, from, asset, -BigInt(l.data))
    add(moved, to, asset, BigInt(l.data))
  }
  return { state: r.status === '0x1' ? 'confirmed' : 'failed', final: !!last && BigInt(r.blockNumber) <= BigInt(last.number), at: time(block?.timestamp ? Number(block.timestamp) : null), moved }
}

async function seenSolana(ctx: Ctx, n: Net, hash: string): Promise<Seen | null> {
  type Bal = { accountIndex: number; mint: string; owner?: string; uiTokenAmount: { amount: string } }
  type Tx = { blockTime?: number | null; meta: { err: unknown; preBalances: number[]; postBalances: number[]; preTokenBalances?: Bal[]; postTokenBalances?: Bal[] } | null; transaction: { message: { accountKeys: { pubkey: string }[] } } } | null
  const [t, { value }] = await Promise.all([solana<Tx>(ctx, 'getTransaction', [hash, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]), solana<{ value: ({ confirmationStatus?: string } | null)[] }>(ctx, 'getSignatureStatuses', [[hash], { searchTransactionHistory: true }])])
  if (!t?.meta) return null
  const [before, after] = [t.meta.preTokenBalances ?? [], t.meta.postTokenBalances ?? []]
  const moved: Moved = new Map()
  for (const [list, sign] of [[before, -1n], [after, 1n]] as const)
    for (const b of list) {
      const asset = assetOf(n, b.mint)
      if (asset && b.owner) add(moved, b.owner, asset, sign * BigInt(b.uiTokenAmount.amount))
    }
  // The SOL inside a token account is its deposit, not a payment.
  const tokens = new Set([...before, ...after].map((b) => b.accountIndex))
  t.transaction.message.accountKeys.forEach((k, x) => !tokens.has(x) && add(moved, k.pubkey, 'SOL', BigInt(t.meta!.postBalances[x]) - BigInt(t.meta!.preBalances[x])))
  return { state: t.meta.err ? 'failed' : 'confirmed', final: value?.[0]?.confirmationStatus === 'finalized', at: time(t.blockTime), moved }
}

async function seenSui(n: Net, digest: string): Promise<Seen | null> {
  const r = await suiClient().core.getTransaction({ digest, include: { balanceChanges: true } }).catch((e: unknown) => {
    if (/not.?found|could not find/i.test(String((e as Error)?.message ?? e))) return null
    throw unavailable('Sui is not answering. Try again shortly.', 'route_unavailable')
  })
  if (!r) return null
  const t = r.Transaction ?? r.FailedTransaction!
  const moved: Moved = new Map()
  const plain = (v: string) => v.replace(/^0x0*/, '0x').toLowerCase()
  for (const b of t.balanceChanges) {
    const asset = Object.keys(n.assets).find((k) => plain(n.assets[k].contract!) === plain(b.coinType))
    if (asset) add(moved, b.address, asset, BigInt(b.amount))
  }
  return { state: t.status.success ? 'confirmed' : 'failed', final: t.checkpoint !== null, at: time(t.timestampMs ? Number(t.timestampMs) / 1000 : null), moved }
}

async function seenStellar(ctx: Ctx, net: StellarDeployment, hash: string): Promise<Seen | null> {
  const t = await horizon<{ successful: boolean; created_at: string }>(ctx, `/transactions/${hash}`)
  if (!t) return null
  const moved: Moved = new Map()
  if (t.successful) {
    type Effect = { type: string; account: string; contract?: string; asset_type?: string; asset_code?: string; asset_issuer?: string; amount?: string; starting_balance?: string }
    const page = await horizon<{ _embedded: { records: Effect[] } }>(ctx, `/transactions/${hash}/effects?limit=200`)
    if (!page) return null
    for (const e of page._embedded.records) {
      if (e.type === 'account_created') add(moved, e.account, 'XLM', toUnits(e.starting_balance!))
      const way = /^(account|contract)_(credited|debited)$/.exec(e.type)
      const asset = e.asset_type === 'native' ? 'XLM' : e.asset_code === 'USDC' && e.asset_issuer === net.usdcIssuer ? 'USDC' : null
      if (way && asset) add(moved, way[1] === 'contract' ? e.contract! : e.account, asset, (way[2] === 'credited' ? 1n : -1n) * toUnits(e.amount!))
    }
  }
  return { state: t.successful ? 'confirmed' : 'failed', final: true, at: new Date(t.created_at).toISOString(), moved }
}

/**
 * Checks on this device that a prepared EVM operation sends exactly what was asked, before the passkey
 * signs its hash. The server builds the operation, so nothing it says is trusted: the calls are decoded,
 * the hash is recomputed, and any passkey added as an owner must be one the wallet has on Stellar.
 */
import { bytesToHex, concat, decodeFunctionData, encodeAbiParameters, encodeFunctionData, getAddress, getContractAddress, hexToBytes, keccak256, pad, parseAbi, parseUnits, type Address, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { StrKey } from '@stellar/stellar-sdk/base'
import { entryPoint06Address, getUserOperationHash, type UserOperation } from 'viem/account-abstraction'
import { PayloadMismatch } from './verify-stellar.js'

const WALLET = parseAbi([
  'function execute(address target, uint256 value, bytes data)',
  'function executeBatch((address target, uint256 value, bytes data)[] calls)',
  'function addOwnerPublicKey(bytes32 x, bytes32 y)',
  'function addOwnerAddress(address owner)',
  'function removeOwnerAtIndex(uint256 index, bytes owner)',
])
const ERC20 = parseAbi(['function transfer(address to, uint256 amount) returns (bool)'])

/** The largest fee a send may carry, whatever the review says. Mainnet Ethereum is the dear one. */
export const EVM_MAX_FEE = { ETH: '0.01', MON: '20', INJ: '0.5', USDC: '25', USDT: '25' } as const

/**
 * Tether's USDT per chain id, 6 decimals on all of these. Fixed here, never taken from the server: a server that could name the token
 * could move a different one. Read on-chain and matched against CoinGecko and NEAR Intents' own list on 2026-12-30. Optimism has two:
 * this is USD₮0, the one Tether issues there now, not the older bridged 0x94b0…8e58. Base's is the bridge's copy, the only one there.
 */
export const EVM_USDT: Record<number, Address> = {
  1: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
  10: '0x01bFF41798a0BcF287b996046Ca68b395DbC1071',
  137: '0xc2132D05D31c914a87C6611C10748AEb04B58e8F',
  143: '0xe7cd86e13AC4309349F30B3435a9d337750fC82D',
  8453: '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2',
  42161: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9',
  43114: '0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7',
}
const tokenOf = (asset: 'native' | 'USDC' | 'USDT', c: { chainId: number; usdc: string }) => (asset === 'USDT' ? EVM_USDT[c.chainId] : c.usdc)

export interface EvmCheck {
  /** The operation as the server sent it (numbers as strings). */
  op: Record<string, string>
  chainId: number
  /** The hash the passkey is asked to sign. */
  challenge: string
  to: string
  asset: 'native' | 'USDC' | 'USDT'
  amount: string
  /** ETH, MON or INJ. */
  native: string
  /** The network's USDC contract. */
  usdc: string
  /** The fee the review showed, in the asset sent. */
  fee: string
  /** The wallet's passkeys from Stellar, as 0x + x + y. */
  owners: string[]
  /** The wallet the operation must spend from, when the caller knows it. */
  sender?: string
  /** The wallet pays the network itself, and Klyro takes no fee: `fee` is then the most that can cost, in the network's own coin. */
  ownGas?: boolean
}

const fail = (why: string): never => {
  throw new PayloadMismatch(`${why}. Nothing was signed.`)
}
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** What every EVM operation must satisfy before anything else: the hash, a sponsored gas payer, and only the wallet's own passkeys changing. */
interface Inspected { sender: Address; payload: { target: Address; value: bigint; data: Hex }[] }
/**
 * `recovery` is the recovery code's address: undefined (every ordinary send) means it may not be touched at all,
 * null that it is being turned off, an address that this one alone is being set.
 */
function inspect(c: { op: Record<string, string>; chainId: number; challenge: string; owners: string[]; sender?: string; recovery?: string | null; /** The most the review said the wallet pays the network itself, and in which coin. */ gas?: { most: string; native: string } }): Inspected {
  const op = c.op
  const sender = getAddress(op.sender!)
  if (c.sender && !same(c.sender, sender)) fail('The transaction is for a different wallet')
  const full = {
    sender,
    nonce: BigInt(op.nonce!),
    initCode: op.initCode as Hex,
    callData: op.callData as Hex,
    callGasLimit: BigInt(op.callGasLimit!),
    verificationGasLimit: BigInt(op.verificationGasLimit!),
    preVerificationGas: BigInt(op.preVerificationGas!),
    maxFeePerGas: BigInt(op.maxFeePerGas!),
    maxPriorityFeePerGas: BigInt(op.maxPriorityFeePerGas!),
    paymasterAndData: op.paymasterAndData as Hex,
    signature: '0x' as Hex,
  }
  const hash = getUserOperationHash({ chainId: c.chainId, entryPointAddress: entryPoint06Address, entryPointVersion: '0.6', userOperation: full as UserOperation<'0.6'> })
  if (!same(hash, c.challenge)) fail('The request to sign does not match the transaction')
  // Without a paymaster the wallet itself would pay the gas, at whatever price the server set. At a price of zero it can pay
  // nothing: the sender of the transaction does, and the fee shown is an ordinary payment checked below.
  const free = full.paymasterAndData === '0x' && full.maxFeePerGas === 0n && full.maxPriorityFeePerGas === 0n
  if (c.gas) {
    // The EntryPoint (v0.6) takes exactly this before it runs the operation, and can't charge more after.
    const most = (full.callGasLimit + full.verificationGasLimit + full.preVerificationGas) * full.maxFeePerGas
    const cap = EVM_MAX_FEE[c.gas.native as keyof typeof EVM_MAX_FEE]
    if (full.paymasterAndData !== '0x') fail('The transaction names someone else to pay its gas')
    if (!cap || most > parseUnits(cap, 18)) fail(`The ${c.gas.native} network fee is too high`)
    if (most > parseUnits(c.gas.most, 18)) fail('The network fee is more than the one shown')
  } else if (!free && (full.paymasterAndData.length < 42 || /^0x0{40}/.test(full.paymasterAndData))) fail('The transaction would pay its gas from your wallet')

  const outer = decodeFunctionData({ abi: WALLET, data: full.callData })
  const calls =
    outer.functionName === 'execute'
      ? [{ target: outer.args[0] as Address, value: outer.args[1] as bigint, data: outer.args[2] as Hex }]
      : outer.functionName === 'executeBatch'
        ? (outer.args[0] as readonly { target: Address; value: bigint; data: Hex }[])
        : fail('The transaction is not a send')

  // Changes to the wallet's own passkeys are allowed only to add one of its Stellar passkeys or to keep all of them.
  const payload: Inspected['payload'] = []
  for (const call of calls) {
    if (same(call.target, sender)) {
      if (call.value !== 0n) fail('The transaction moves money inside a device change')
      const d = decodeFunctionData({ abi: WALLET, data: call.data })
      if (d.functionName === 'addOwnerPublicKey') {
        const added = concat([d.args[0] as Hex, d.args[1] as Hex])
        if (!c.owners.some((o) => same(o, added))) fail('The transaction adds a passkey that is not yours')
      } else if (d.functionName === 'addOwnerAddress') {
        if (!c.recovery || !same(d.args[0] as string, c.recovery)) fail('The transaction adds an owner that is not your recovery code')
      } else if (d.functionName === 'removeOwnerAtIndex') {
        const gone = d.args[1] as Hex
        // 32 bytes is an address: the recovery code's. (A passkey is 64.)
        if (gone.length === 66 && (c.recovery === undefined || (c.recovery && same(`0x${gone.slice(26)}`, c.recovery)))) fail('The transaction removes your recovery code')
        if (c.owners.some((o) => same(o, d.args[1] as Hex))) fail('The transaction removes one of your passkeys')
      } else fail('The transaction does something other than send')
    } else payload.push(call)
  }
  return { sender, payload }
}

export function checkEvmSend(c: EvmCheck): void {
  const { payload } = inspect({ ...c, gas: c.ownGas ? { most: c.fee, native: c.native } : undefined })
  const decimals = c.asset === 'native' ? 18 : 6
  const symbol = c.asset === 'native' ? c.native : c.asset
  const token = tokenOf(c.asset, c)
  const cap = EVM_MAX_FEE[symbol as keyof typeof EVM_MAX_FEE]
  const amount = parseUnits(c.amount, decimals)
  const fee = c.ownGas ? 0n : parseUnits(c.fee, decimals)
  if (!cap || fee > parseUnits(cap, decimals)) fail(`The ${symbol} fee is too high`)

  const transfers: { to: string; amount: bigint }[] = []
  for (const call of payload) {
    if (c.asset === 'native') {
      if (call.data !== '0x') fail('The transaction does something other than send')
      transfers.push({ to: call.target, amount: call.value })
    } else {
      if (!token || !same(call.target, token) || call.value !== 0n) fail(`The transaction touches something other than ${symbol}`)
      const d = decodeFunctionData({ abi: ERC20, data: call.data })
      transfers.push({ to: d.args[0] as string, amount: d.args[1] as bigint })
    }
  }
  // Exactly two payments, in the server's order: yours, then Klyro's fee.
  const [pay, charge, ...more] = transfers
  if (c.ownGas) {
    if (!pay || charge) fail('The transaction does not make exactly your payment')
    if (!same(pay!.to, c.to) || pay!.amount !== amount) fail('The transaction pays a different address or amount')
    return
  }
  if (!pay || !charge || more.length) fail('The transaction does not make exactly your payment and the fee')
  if (!same(pay!.to, c.to) || pay!.amount !== amount) fail('The transaction pays a different address or amount')
  if (charge!.amount !== fee) fail('The fee differs from the one shown')
}

export interface EvmOwnersCheck {
  op: Record<string, string>
  chainId: number
  challenge: string
  sender: string
  owners: string[]
  /** The recovery code's address to set, null to turn it off, undefined to leave it as it is. */
  recovery?: string | null
  /** The fee the review showed, and what it is paid in. */
  fee: string
  feeAsset: 'native' | 'USDC' | 'USDT'
  native: string
  usdc: string
  /** As in a send: no fee to Klyro, and `fee` is the most the network can take. */
  ownGas?: boolean
}

/** A change to who controls the wallet: only its Stellar passkeys and the given recovery address, and one fee. No other payment. */
export function checkEvmOwners(c: EvmOwnersCheck): void {
  const { payload } = inspect({ ...c, gas: c.ownGas ? { most: c.fee, native: c.native } : undefined })
  if (c.ownGas) {
    if (payload.length) fail('The transaction does more than change who can open your wallet')
    return
  }
  const native = c.feeAsset === 'native'
  const decimals = native ? 18 : 6
  const cap = EVM_MAX_FEE[(native ? c.native : c.feeAsset) as keyof typeof EVM_MAX_FEE]
  const fee = parseUnits(c.fee, decimals)
  if (!cap || fee > parseUnits(cap, decimals)) fail('The fee is too high')
  const [charge, ...more] = payload
  if (!charge || more.length) fail('The transaction does more than change who can open your wallet')
  if (native) {
    if (charge!.data !== '0x' || charge!.value !== fee) fail('The fee differs from the one shown')
    return
  }
  const token = tokenOf(c.feeAsset, c)
  if (!token || !same(charge!.target, token) || charge!.value !== 0n) fail(`The fee is not a ${c.feeAsset} payment`)
  const d = decodeFunctionData({ abi: ERC20, data: charge!.data })
  if (d.functionName !== 'transfer' || (d.args[1] as bigint) !== fee) fail('The fee differs from the one shown')
}

/* ------------------------------------------------------------------ Circle CCTP: USDC from an EVM wallet to Stellar */

/**
 * USDC burned on an EVM network and minted on Stellar by Circle's CctpForwarder. Every address here is fixed in this
 * code, taken from Circle's own references (developers.circle.com: contract-addresses, usdc-contract-addresses and
 * stellar-contracts), and never from the server: a server that could pick them could burn the money to anywhere.
 */
export const CCTP_STELLAR_DOMAIN = 27
/** minFinalityThreshold 2000: standard finality, which has no CCTP fee. */
export const CCTP_STANDARD_FINALITY = 2000
export const CCTP_STELLAR_FORWARDER = 'CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T'
/** minFinalityThreshold 1000: fast, for a small fee to Circle out of the amount. */
export const CCTP_FAST_FINALITY = 1000
/** `maxFeeBps`: the most Circle may keep. Monad is final in seconds, so standard is fast and free; Base's standard takes 15 to 19 minutes. */
export const CCTP_EVM: Record<number, { name: string; usdc: Address; tokenMessenger: Address; finality: number; maxFeeBps: bigint }> = {
  // Monad mainnet (domain 15)
  143: { name: 'Monad', usdc: '0x754704Bc059F8C67012fEd69BC8A327a5aafb603', tokenMessenger: '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d', finality: CCTP_STANDARD_FINALITY, maxFeeBps: 0n },
  // Base mainnet (domain 6). Circle asked 1.3 basis points on 2026-12-26.
  8453: { name: 'Base', usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', tokenMessenger: '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d', finality: CCTP_FAST_FINALITY, maxFeeBps: 5n },
}
/** The most Circle may keep of a burn of `amount` (6 decimals), rounded up. */
export const cctpMaxFee = (chainId: number, amount: bigint) => (amount * (CCTP_EVM[chainId]?.maxFeeBps ?? 0n) + 9_999n) / 10_000n

/**
 * Uniswap v3 on each network, from its own list (developers.uniswap.org, v3 deployments). Fixed here for the same reason as
 * Circle's: a server that could name the router could send the coins anywhere.
 */
export const EVM_DEX: Record<number, { router: Address; quoter: Address; wrapped: Address; tiers: number[] }> = {
  143: { router: '0xfe31f71c1b106eac32f1a19239c9a9a72ddfb900', quoter: '0x661e93cca42afacb172121ef892830ca3b70f08d', wrapped: '0x3bd359C1119dA7Da1D913D1C4D2B7c461115433A', tiers: [500, 3000] },
  8453: { router: '0x2626664c2603336E57B271c5C0b26F421741e481', quoter: '0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a', wrapped: '0x4200000000000000000000000000000000000006', tiers: [100, 500, 3000] },
}
const ROUTER = parseAbi(['function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)'])

/** Swaps `amountIn` of the network's coin for at least `minOut` USDC, paid to the wallet itself. */
export function swapToUsdcCall(chainId: number, amountIn: bigint, minOut: bigint, tier: number, wallet: string): { target: Address; value: bigint; data: Hex } {
  const dex = EVM_DEX[chainId]
  const net = CCTP_EVM[chainId]
  if (!dex || !net || !dex.tiers.includes(tier)) throw new PayloadMismatch('Swapping this way is not available on that network. Nothing was signed.')
  if (amountIn <= 0n || minOut <= 0n) throw new PayloadMismatch('Nothing to swap. Nothing was signed.')
  return { target: getAddress(dex.router), value: amountIn, data: encodeFunctionData({ abi: ROUTER, functionName: 'exactInputSingle', args: [{ tokenIn: dex.wrapped, tokenOut: net.usdc, fee: tier, recipient: getAddress(wallet), amountIn, amountOutMinimum: minOut, sqrtPriceLimitX96: 0n }] }) }
}
const MESSENGER = parseAbi(['function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)'])
const APPROVE = parseAbi(['function approve(address spender, uint256 amount) returns (bool)'])

/** A Stellar contract (C…) as a CCTP bytes32. */
export const cctpContractBytes32 = (contract: string): Hex => bytesToHex(StrKey.decodeContract(contract))

/** Hook data for CctpForwarder: 24 zero bytes, uint32 version 0, uint32 length, then the recipient's strkey. */
export function cctpForwarderHook(recipient: string): Hex {
  if (!StrKey.isValidEd25519PublicKey(recipient) && !StrKey.isValidContract(recipient) && !StrKey.isValidMed25519PublicKey(recipient)) throw new PayloadMismatch('That is not a Stellar address. Nothing was signed.')
  const addr = new TextEncoder().encode(recipient)
  const out = new Uint8Array(32 + addr.length)
  const view = new DataView(out.buffer)
  view.setUint32(24, 0)
  view.setUint32(28, addr.length)
  out.set(addr, 32)
  return bytesToHex(out)
}

/** The two calls that burn `amount` USDC (6 decimals) for the Stellar `recipient`: approve exactly that much, then burn it. */
export function cctpBurnCalls(chainId: number, amount: bigint, recipient: string): { target: Address; value: bigint; data: Hex }[] {
  const net = CCTP_EVM[chainId]
  if (!net) throw new PayloadMismatch('Sending to Stellar this way is not available on that network. Nothing was signed.')
  if (amount <= 0n) throw new PayloadMismatch('Nothing to send. Nothing was signed.')
  const forwarder = cctpContractBytes32(CCTP_STELLAR_FORWARDER)
  return [
    { target: net.usdc, value: 0n, data: encodeFunctionData({ abi: APPROVE, functionName: 'approve', args: [net.tokenMessenger, amount] }) },
    {
      target: net.tokenMessenger,
      value: 0n,
      data: encodeFunctionData({ abi: MESSENGER, functionName: 'depositForBurnWithHook', args: [amount, CCTP_STELLAR_DOMAIN, forwarder, net.usdc, forwarder, cctpMaxFee(chainId, amount), net.finality, cctpForwarderHook(recipient)] }),
    },
  ]
}

export interface EvmBurnCheck {
  op: Record<string, string>
  chainId: number
  challenge: string
  /** USDC to send, as asked. */
  amount: string
  /** The Stellar account that should receive it, as asked (this wallet's own, or the one the person typed). */
  recipient: string
  /** The fee the review showed, in USDC. */
  fee: string
  owners: string[]
}

/**
 * The operation must be exactly: approve USDC to Circle's messenger for the amount, burn that amount for the Stellar recipient
 * through Circle's forwarder, and pay Klyro's fee. Nothing else, in that order, byte for byte.
 */
export function checkEvmBurn(c: EvmBurnCheck): void {
  const net = CCTP_EVM[c.chainId]
  if (!net) fail('Sending to Stellar this way is not available on that network')
  const { payload } = inspect(c)
  const amount = parseUnits(c.amount, 6)
  const fee = parseUnits(c.fee, 6)
  const cap = EVM_MAX_FEE.USDC
  if (fee > parseUnits(cap, 6)) fail('The USDC fee is too high')
  const want = cctpBurnCalls(c.chainId, amount, c.recipient)
  if (payload.length !== 3) fail('The transaction is not exactly a USDC burn and its fee')
  for (let i = 0; i < 2; i++) {
    const got = payload[i]!
    if (!same(got.target, want[i]!.target) || got.value !== want[i]!.value || !same(got.data, want[i]!.data)) fail('The transaction does not burn exactly what was asked for the Stellar account')
  }
  const charge = payload[2]!
  if (!same(charge.target, net!.usdc) || charge.value !== 0n) fail('The fee is not a USDC payment')
  const d = decodeFunctionData({ abi: ERC20, data: charge.data })
  if (d.functionName !== 'transfer' || (d.args[1] as bigint) !== fee) fail('The fee differs from the one shown')
}

export interface EvmSwapBurnCheck extends Omit<EvmBurnCheck, 'fee'> {
  /** How much of the network's own coin to swap, as asked. `amount` is the USDC the review said would reach Stellar. */
  swap: string
  /** The pool the review used. */
  tier: number
  /** The fee the review showed, in the network's own coin. */
  fee: string
  native: string
  /** The wallet the operation must spend from. */
  sender: string
}

/**
 * The operation must be exactly: swap the asked amount of the network's coin for at least `amount` USDC paid to this wallet,
 * burn exactly `amount` for the Stellar recipient, and pay Klyro's fee in the coin. Nothing else, in that order, byte for byte.
 */
export function checkEvmSwapBurn(c: EvmSwapBurnCheck): void {
  if (!CCTP_EVM[c.chainId] || !EVM_DEX[c.chainId]) fail('Swapping this way is not available on that network')
  const { sender, payload } = inspect(c)
  const amount = parseUnits(c.amount, 6)
  const swap = parseUnits(c.swap, 18)
  const fee = parseUnits(c.fee, 18)
  // Klyro's percentage is part of this fee, so the ceiling grows with the amount.
  const cap = EVM_MAX_FEE[c.native as keyof typeof EVM_MAX_FEE]
  if (!cap || fee > parseUnits(cap, 18) + swap / 100n) fail(`The ${c.native} fee is too high`)
  const want = [swapToUsdcCall(c.chainId, swap, amount, c.tier, sender), ...cctpBurnCalls(c.chainId, amount, c.recipient)]
  if (payload.length !== 4) fail('The transaction is not exactly a swap, a USDC burn and the fee')
  for (let i = 0; i < 3; i++) {
    const got = payload[i]!
    if (!same(got.target, want[i]!.target) || got.value !== want[i]!.value || !same(got.data, want[i]!.data)) fail('The transaction does not swap and send exactly what was asked')
  }
  const charge = payload[3]!
  if (charge.data !== '0x' || charge.value !== fee) fail('The fee differs from the one shown')
}

/* ------------------------------------------------------------- USDC to the network's coin, through KyberSwap */

/** KyberSwap's router: MetaAggregationRouterV2, the same address on every network. */
export const KYBER_ROUTER = '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5' as Address
/** Circle's USDC on each network Klyro swaps on this way. Every one was simulated on-chain on 2026-12-26. */
export const KYBER_USDC: Record<number, Address> = {
  1: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  10: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85',
  137: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
  143: '0x754704Bc059F8C67012fEd69BC8A327a5aafb603',
  8453: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  42161: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
  43114: '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E',
}
/** How KyberSwap names a network's own coin. */
export const KYBER_NATIVE = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE' as Address
const KYBER = parseAbi([
  'struct SwapDescription { address srcToken; address dstToken; address[] srcReceivers; uint256[] srcAmounts; address[] feeReceivers; uint256[] feeAmounts; address dstReceiver; uint256 amount; uint256 minReturnAmount; uint256 flags; bytes permit; }',
  'struct SwapExecution { address callTarget; address approveTarget; bytes targetData; SwapDescription desc; bytes clientData; }',
  'function swap(SwapExecution execution) payable returns (uint256 returnAmount, uint256 gasUsed)',
])

/** The two calls that swap `amount` USDC: approve the router for exactly that much, then KyberSwap's own call. */
export function kyberSwapCalls(chainId: number, amount: bigint, data: Hex): { target: Address; value: bigint; data: Hex }[] {
  const token = KYBER_USDC[chainId]
  if (!token) throw new PayloadMismatch('Swapping this way is not available on that network. Nothing was signed.')
  if (amount <= 0n) throw new PayloadMismatch('Nothing to swap. Nothing was signed.')
  return [
    { target: token, value: 0n, data: encodeFunctionData({ abi: APPROVE, functionName: 'approve', args: [KYBER_ROUTER, amount] }) },
    { target: KYBER_ROUTER, value: 0n, data },
  ]
}

/**
 * Checks KyberSwap's call: `amount` USDC in, the network's coin out, to `wallet`, at least `minOut`. How it gets there (the pools)
 * can't be read, and need not be: the router itself reverts the whole swap unless `wallet` ends up with `minReturnAmount` more.
 * That guarantee is lost with a partial fill (flag 1), so it is refused, as are extra coins (flag 2), a permit and a third-party fee.
 */
export function checkKyberSwap(c: { chainId: number; data: Hex; amount: bigint; minOut: bigint; wallet: string }): void {
  const token = KYBER_USDC[c.chainId]
  if (!token) fail('Swapping this way is not available on that network')
  let d
  try {
    d = decodeFunctionData({ abi: KYBER, data: c.data }).args[0].desc
  } catch {
    return fail('The swap cannot be read')
  }
  if (!same(d.srcToken, token!) || !same(d.dstToken, KYBER_NATIVE)) fail('The swap is between different coins')
  if (!same(d.dstReceiver, c.wallet)) fail('The swap pays someone else')
  if (d.amount !== c.amount) fail('The swap is for a different amount')
  if (c.minOut <= 0n || d.minReturnAmount < c.minOut) fail('The swap could pay less than the review showed')
  if ((d.flags & 3n) !== 0n || d.permit !== '0x' || d.feeReceivers.length || d.feeAmounts.length) fail('The swap has terms the review did not show')
}

export interface EvmKyberCheck {
  op: Record<string, string>
  chainId: number
  challenge: string
  /** All the USDC that leaves the wallet, the fee included, as asked. */
  amount: string
  /** The least of the network's coin the review showed. */
  minOut: string
  /** The fee the review showed, in USDC. */
  fee: string
  owners: string[]
  sender: string
}

/** The operation must be exactly: approve KyberSwap for the amount less the fee, swap that much for at least `minOut` paid to this wallet, and pay the fee. */
export function checkEvmKyberSwap(c: EvmKyberCheck): void {
  const { sender, payload } = inspect(c)
  const fee = parseUnits(c.fee, 6)
  if (fee > parseUnits(EVM_MAX_FEE.USDC, 6)) fail('The USDC fee is too high')
  const amount = parseUnits(c.amount, 6) - fee
  if (payload.length !== 3) fail('The transaction is not exactly a swap and its fee')
  const want = kyberSwapCalls(c.chainId, amount, payload[1]!.data)
  for (let i = 0; i < 2; i++) {
    const got = payload[i]!
    if (!same(got.target, want[i]!.target) || got.value !== 0n || !same(got.data, want[i]!.data)) fail('The transaction does not swap exactly what was asked')
  }
  checkKyberSwap({ chainId: c.chainId, data: payload[1]!.data, amount, minOut: parseUnits(c.minOut, 18), wallet: sender })
  const charge = payload[2]!
  if (!same(charge.target, KYBER_USDC[c.chainId]!) || charge.value !== 0n) fail('The fee is not a USDC payment')
  const d = decodeFunctionData({ abi: ERC20, data: charge.data })
  if (d.functionName !== 'transfer' || (d.args[1] as bigint) !== fee) fail('The fee differs from the one shown')
}

/* ------------------------------------------------------------------ claim links */

/**
 * Money in a claim link on an EVM network waits in a smart wallet of its own, used once. It has two owners: the link's key (in the
 * URL, never sent to a server) and the wallet of the person who made it, who can take the money back. The wallet is only created when
 * it is emptied, and its address is known before that, so making a link is an ordinary payment to it.
 */
const LINK_FACTORY = '0x0BA5ED0c6AA8c49038F819E587E2633c4A9F428a' as const
/** factory.initCodeHash(), the same on every network (see backend/src/gateway/evm.ts). */
const LINK_PROXY_HASH = '0x5153041b4b8e36c84ca233b2fb610f85b8831b5e56a365618f507f8784fe034e' as const
const FACTORY = parseAbi(['function createAccount(bytes[] owners, uint256 nonce) payable returns (address)'])

/** The link wallet's owners, in order: its key, then whoever made it. */
export const evmLinkOwners = (key: string, sender: string): Hex[] => [key, sender].map((a) => pad(a.toLowerCase() as Hex, { size: 32 }))
/** Creates the link's wallet. Doing it twice is harmless. */
export const evmLinkCreate = (key: string, sender: string) => ({ target: LINK_FACTORY as Address, value: 0n, data: encodeFunctionData({ abi: FACTORY, functionName: 'createAccount', args: [evmLinkOwners(key, sender), 0n] }) })
/** Where the link's money waits. The same on every EVM network. */
export function evmLinkAddress(key: string, sender: string): Address {
  const salt = keccak256(encodeAbiParameters([{ type: 'bytes[]' }, { type: 'uint256' }], [evmLinkOwners(key, sender), 0n]))
  return getContractAddress({ opcode: 'CREATE2', from: LINK_FACTORY, salt, bytecodeHash: LINK_PROXY_HASH })
}

/** A link's key: made here, or read back from the secret in its URL. */
export function evmLinkKey(secret: Uint8Array = hexToBytes(generatePrivateKey())) {
  const account = privateKeyToAccount(bytesToHex(secret))
  return { address: account.address.toLowerCase() as Address, secret, sign: (hash: string) => account.sign({ hash: hash as Hex }) }
}

interface LinkMoney {
  /** The address of the link's key, and the wallet that made the link. */
  key: string
  owner: string
  asset: 'native' | 'USDC'
  amount: string
  usdc: string
}
/** All of a link's money, paid to one address. */
export function evmLinkPayout(l: LinkMoney, to: string): { target: Address; value: bigint; data: Hex } {
  return l.asset === 'native'
    ? { target: getAddress(to), value: parseUnits(l.amount, 18), data: '0x' }
    : { target: getAddress(l.usdc), value: 0n, data: encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [getAddress(to), parseUnits(l.amount, 6)] }) }
}
/** Taking a link's money back: the maker's wallet creates the link's wallet if need be, and has it pay the maker. */
export function evmLinkCancel(l: LinkMoney) {
  const p = evmLinkPayout(l, l.owner)
  return [evmLinkCreate(l.key, l.owner), { target: evmLinkAddress(l.key, l.owner), value: 0n, data: encodeFunctionData({ abi: WALLET, functionName: 'execute', args: [p.target, p.value, p.data] }) }]
}
const sameCall = (a: { target: string; value: bigint; data: string }, b: { target: string; value: bigint; data: string }) => same(a.target, b.target) && a.value === b.value && same(a.data, b.data)

interface LinkOp {
  op: Record<string, string>
  chainId: number
  challenge: string
}

/** Before the link's key signs: this operation empties this link to `to`, and does nothing else. */
export function checkEvmClaim(c: LinkOp & LinkMoney & { to: string }): void {
  const { payload } = inspect({ op: c.op, chainId: c.chainId, challenge: c.challenge, owners: [], sender: evmLinkAddress(c.key, c.owner) })
  const create = evmLinkCreate(c.key, c.owner)
  if (c.op.initCode !== '0x' && !same(c.op.initCode!, concat([create.target, create.data]))) fail('The transaction opens another link')
  if (payload.length !== 1 || !sameCall(payload[0]!, evmLinkPayout(c, c.to))) fail('The transaction pays someone else or another amount')
}

/** Before a passkey signs a cancel: this link's money goes back to this same wallet, with no fee and nothing else. */
export function checkEvmLinkCancel(c: LinkOp & LinkMoney & { owners: string[] }): void {
  const { payload } = inspect({ op: c.op, chainId: c.chainId, challenge: c.challenge, owners: c.owners, sender: c.owner })
  const want = evmLinkCancel(c)
  if (payload.length !== want.length || !want.every((w, i) => sameCall(payload[i]!, w))) fail('The transaction does more than take this link’s money back')
}

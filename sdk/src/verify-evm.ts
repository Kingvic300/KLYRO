/**
 * Checks on this device that a prepared EVM operation sends exactly what was asked, before the passkey
 * signs its hash. The server builds the operation, so nothing it says is trusted: the calls are decoded,
 * the hash is recomputed, and any passkey added as an owner must be one the wallet has on Stellar.
 */
import { bytesToHex, concat, decodeFunctionData, encodeFunctionData, getAddress, parseAbi, parseUnits, type Address, type Hex } from 'viem'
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
export const EVM_MAX_FEE = { ETH: '0.01', MON: '20', USDC: '25' } as const

export interface EvmCheck {
  /** The operation as the server sent it (numbers as strings). */
  op: Record<string, string>
  chainId: number
  /** The hash the passkey is asked to sign. */
  challenge: string
  to: string
  asset: 'native' | 'USDC'
  amount: string
  /** ETH or MON. */
  native: string
  /** The network's USDC contract. */
  usdc: string
  /** The fee the review showed, in the asset sent. */
  fee: string
  /** The wallet's passkeys from Stellar, as 0x + x + y. */
  owners: string[]
  /** The wallet the operation must spend from, when the caller knows it. */
  sender?: string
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
function inspect(c: { op: Record<string, string>; chainId: number; challenge: string; owners: string[]; sender?: string; recovery?: string | null }): Inspected {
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
  // Without a paymaster the wallet itself would pay the gas, at whatever price the server set.
  if (full.paymasterAndData.length < 42 || /^0x0{40}/.test(full.paymasterAndData)) fail('The transaction would pay its gas from your wallet')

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
  const { payload } = inspect(c)
  const decimals = c.asset === 'native' ? 18 : 6
  const symbol = c.asset === 'native' ? c.native : 'USDC'
  const cap = EVM_MAX_FEE[symbol as keyof typeof EVM_MAX_FEE]
  const amount = parseUnits(c.amount, decimals)
  const fee = parseUnits(c.fee, decimals)
  if (!cap || fee > parseUnits(cap, decimals)) fail(`The ${symbol} fee is too high`)

  const transfers: { to: string; amount: bigint }[] = []
  for (const call of payload) {
    if (c.asset === 'native') {
      if (call.data !== '0x') fail('The transaction does something other than send')
      transfers.push({ to: call.target, amount: call.value })
    } else {
      if (!same(call.target, c.usdc) || call.value !== 0n) fail('The transaction touches something other than USDC')
      const d = decodeFunctionData({ abi: ERC20, data: call.data })
      transfers.push({ to: d.args[0] as string, amount: d.args[1] as bigint })
    }
  }
  // Exactly two payments, in the server's order: yours, then Klyro's fee.
  const [pay, charge, ...more] = transfers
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
  feeAsset: 'native' | 'USDC'
  native: string
  usdc: string
}

/** A change to who controls the wallet: only its Stellar passkeys and the given recovery address, and one fee. No other payment. */
export function checkEvmOwners(c: EvmOwnersCheck): void {
  const { payload } = inspect(c)
  const native = c.feeAsset === 'native'
  const decimals = native ? 18 : 6
  const cap = EVM_MAX_FEE[(native ? c.native : 'USDC') as keyof typeof EVM_MAX_FEE]
  const fee = parseUnits(c.fee, decimals)
  if (!cap || fee > parseUnits(cap, decimals)) fail('The fee is too high')
  const [charge, ...more] = payload
  if (!charge || more.length) fail('The transaction does more than change who can open your wallet')
  if (native) {
    if (charge!.data !== '0x' || charge!.value !== fee) fail('The fee differs from the one shown')
    return
  }
  if (!same(charge!.target, c.usdc) || charge!.value !== 0n) fail('The fee is not a USDC payment')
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
export const CCTP_EVM: Record<number, { name: string; usdc: Address; tokenMessenger: Address }> = {
  // Monad mainnet (domain 15)
  143: { name: 'Monad', usdc: '0x754704Bc059F8C67012fEd69BC8A327a5aafb603', tokenMessenger: '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d' },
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
      data: encodeFunctionData({ abi: MESSENGER, functionName: 'depositForBurnWithHook', args: [amount, CCTP_STELLAR_DOMAIN, forwarder, net.usdc, forwarder, 0n, CCTP_STANDARD_FINALITY, cctpForwarderHook(recipient)] }),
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

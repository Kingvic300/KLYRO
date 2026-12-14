/**
 * Checks on this device that a prepared EVM operation sends exactly what was asked, before the passkey
 * signs its hash. The server builds the operation, so nothing it says is trusted: the calls are decoded,
 * the hash is recomputed, and any passkey added as an owner must be one the wallet has on Stellar.
 */
import { concat, decodeFunctionData, getAddress, parseAbi, parseUnits, type Address, type Hex } from 'viem'
import { entryPoint06Address, getUserOperationHash, type UserOperation } from 'viem/account-abstraction'
import { PayloadMismatch } from './verify-stellar.js'

const WALLET = parseAbi([
  'function execute(address target, uint256 value, bytes data)',
  'function executeBatch((address target, uint256 value, bytes data)[] calls)',
  'function addOwnerPublicKey(bytes32 x, bytes32 y)',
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
}

const fail = (why: string): never => {
  throw new PayloadMismatch(`${why}. Nothing was signed.`)
}
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export function checkEvmSend(c: EvmCheck): void {
  const op = c.op
  const sender = getAddress(op.sender!)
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

  const decimals = c.asset === 'native' ? 18 : 6
  const symbol = c.asset === 'native' ? c.native : 'USDC'
  const cap = EVM_MAX_FEE[symbol as keyof typeof EVM_MAX_FEE]
  const amount = parseUnits(c.amount, decimals)
  const fee = parseUnits(c.fee, decimals)
  if (!cap || fee > parseUnits(cap, decimals)) fail(`The ${symbol} fee is too high`)

  const transfers: { to: string; amount: bigint }[] = []
  for (const call of calls) {
    if (same(call.target, sender)) {
      if (call.value !== 0n) fail('The transaction moves money inside a device change')
      const d = decodeFunctionData({ abi: WALLET, data: call.data })
      if (d.functionName === 'addOwnerPublicKey') {
        const added = concat([d.args[0] as Hex, d.args[1] as Hex])
        if (!c.owners.some((o) => same(o, added))) fail('The transaction adds a passkey that is not yours')
      } else if (d.functionName === 'removeOwnerAtIndex') {
        if (c.owners.some((o) => same(o, d.args[1] as Hex))) fail('The transaction removes one of your passkeys')
      } else fail('The transaction does something other than send')
    } else if (c.asset === 'native') {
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

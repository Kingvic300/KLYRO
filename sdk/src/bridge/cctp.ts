/**
 * The calls that move USDC over Circle CCTP V2: approve, burn, and the mint that finishes it. Builds only; nothing here signs or sends.
 *
 * Adapted from Xebra (https://github.com/xebra-org/xebra, commit 1c480fd, packages/cctp-evm and packages/sdk/src/core/fees/evm.ts),
 * Apache-2.0: see LICENSE-APACHE-xebra. Changed by Klyro: one file, no wrapper contract, no attribution tag and no Xebra fee, and
 * browser-safe byte handling.
 *
 * Three things are fixed here and cannot be passed in, because a wrong one loses the money: the hook (Circle's own forwarding hook,
 * or a Stellar address for Circle's forwarder), the destination caller, and the recipient's shape for the destination chain.
 */
import { encodeFunctionData, getAddress, isAddress, parseAbi, type Hex } from 'viem'
import { APTOS_DOMAIN, NO_FORWARD_DOMAINS, SOLANA_DOMAIN, STELLAR_DOMAIN, SUI_DOMAIN } from './chains.js'

export class BridgeError extends Error {
  constructor(readonly code: 'invalid_amount' | 'invalid_recipient' | 'invalid_request', message: string) {
    super(message)
    this.name = 'BridgeError'
  }
}

const MESSENGER = parseAbi([
  'function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)',
  'function depositForBurn(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold)',
])
const TRANSMITTER = parseAbi(['function receiveMessage(bytes message, bytes attestation) returns (bool success)'])
const ERC20 = parseAbi(['function approve(address spender, uint256 amount) returns (bool)'])

/** `"cctp-forward"` padded to 32 bytes: asks Circle's Forwarding Service to submit the mint. */
export const FORWARD_HOOK: Hex = '0x636374702d666f72776172640000000000000000000000000000000000000000'
export const ZERO32: Hex = `0x${'00'.repeat(32)}`
const BYTES32 = /^0x[0-9a-f]{64}$/

/** The forwarding hook that also has Circle open `owner`'s USDC account on Solana: magic, version 0, length 33, flag 01, owner. */
export function forwardHookWithAccount(owner: Hex): Hex {
  const o = owner.toLowerCase()
  if (!BYTES32.test(o) || o === ZERO32) throw new BridgeError('invalid_recipient', 'The account owner must be a Solana public key.')
  return `0x${FORWARD_HOOK.slice(2, 50)}00000000${(33).toString(16).padStart(8, '0')}01${o.slice(2)}`
}

/** An EVM address; on Solana the USDC token account (never the wallet); on Sui the wallet's 32 bytes; on Stellar Circle's forwarder with the account in its hook. */
export type BurnRecipient = string | { kind: 'solana'; tokenAccount: Hex; createAccountFor?: Hex } | { kind: 'sui'; address: Hex } | { kind: 'stellar'; forwarder: Hex; hookData: Hex }
export const FINALITY = { fast: 1000, standard: 2000 } as const
export type Finality = (typeof FINALITY)[keyof typeof FINALITY]

/** The recipient, hook and caller a burn names, checked for the destination it goes to. */
export function recipientAndHook(recipient: BurnRecipient, domain: number): { mintRecipient: Hex; hookData: Hex; destinationCaller: Hex } {
  if (domain === STELLAR_DOMAIN) {
    // Anything but the forwarder would be minted to an address that never pays it on: lost for good.
    if (typeof recipient === 'string' || recipient.kind !== 'stellar') throw new BridgeError('invalid_recipient', "A transfer to Stellar must go through Circle's forwarder.")
    const forwarder = recipient.forwarder.toLowerCase() as Hex
    if (!BYTES32.test(forwarder) || forwarder === ZERO32) throw new BridgeError('invalid_recipient', 'The Stellar forwarder is not a contract id.')
    checkStellarHook(recipient.hookData)
    return { mintRecipient: forwarder, hookData: recipient.hookData.toLowerCase() as Hex, destinationCaller: forwarder }
  }
  if (domain === SOLANA_DOMAIN) {
    // An EVM address left-padded is a valid-looking Solana account that nobody owns.
    if (typeof recipient === 'string' || recipient.kind !== 'solana') throw new BridgeError('invalid_recipient', "A transfer to Solana needs the recipient's USDC token account.")
    const account = recipient.tokenAccount.toLowerCase() as Hex
    if (!BYTES32.test(account) || account === ZERO32) throw new BridgeError('invalid_recipient', 'The Solana token account is not a public key.')
    if (recipient.createAccountFor?.toLowerCase() === account) throw new BridgeError('invalid_recipient', 'The account owner and the token account must differ.')
    return { mintRecipient: account, hookData: recipient.createAccountFor ? forwardHookWithAccount(recipient.createAccountFor) : FORWARD_HOOK, destinationCaller: ZERO32 }
  }
  if (domain === SUI_DOMAIN) {
    // An EVM address left-padded is a well-formed Sui address nobody holds the key to.
    if (typeof recipient === 'string' || recipient.kind !== 'sui') throw new BridgeError('invalid_recipient', 'A transfer to Sui needs a Sui address.')
    const address = recipient.address.toLowerCase() as Hex
    if (!BYTES32.test(address) || address.startsWith(`0x${'00'.repeat(12)}`)) throw new BridgeError('invalid_recipient', 'The recipient is not a full Sui address.')
    return { mintRecipient: address, hookData: '0x', destinationCaller: ZERO32 }
  }
  if (domain === APTOS_DOMAIN) throw new BridgeError('invalid_request', 'Circle transfers into Aptos are not built here.')
  if (typeof recipient !== 'string' || !isAddress(recipient, { strict: false }) || /^0x0{40}$/.test(recipient)) throw new BridgeError('invalid_recipient', 'The recipient must be a 0x address.')
  return { mintRecipient: `0x${'00'.repeat(12)}${recipient.slice(2).toLowerCase()}`, hookData: NO_FORWARD_DOMAINS.includes(domain) ? '0x' : FORWARD_HOOK, destinationCaller: ZERO32 }
}

/** The forwarder's hook: 32 bytes ending in the length, then a Stellar address as text (56 characters, or 69 for M…). */
function checkStellarHook(hook: Hex): void {
  const bad = () => new BridgeError('invalid_recipient', 'The Stellar hook does not carry one address.')
  if (!/^0x([0-9a-fA-F]{2})+$/.test(hook)) throw bad()
  const b = Uint8Array.from(hook.slice(2).match(/../g)!, (x) => parseInt(x, 16))
  const length = b.length - 32
  if ((length !== 56 && length !== 69) || new DataView(b.buffer).getUint32(28) !== length) throw bad()
  if (!/^([GC][A-Z2-7]{55}|M[A-Z2-7]{68})$/.test(String.fromCharCode(...b.slice(32)))) throw bad()
}

export interface BurnInput {
  /** 6-decimal units. */
  amount: bigint
  domain: number
  recipient: BurnRecipient
  /** USDC on the chain it leaves. */
  burnToken: string
  /** The most Circle may keep, delivery and speed together. Circle keeps all of it. */
  maxFee: bigint
  finality: Finality
}

export function burnData(b: BurnInput): Hex {
  if (b.amount <= 0n) throw new BridgeError('invalid_amount', 'The amount must be more than zero.')
  if (b.maxFee < 0n || b.maxFee >= b.amount) throw new BridgeError('invalid_amount', 'The fee must be less than the amount.')
  if (b.finality !== 1000 && b.finality !== 2000) throw new BridgeError('invalid_request', 'The speed must be fast or standard.')
  const { mintRecipient, hookData, destinationCaller } = recipientAndHook(b.recipient, b.domain)
  const args = [b.amount, b.domain, mintRecipient, getAddress(b.burnToken), destinationCaller, b.maxFee, b.finality] as const
  // Circle's contract refuses an empty hook, so a chain it does not deliver to takes the plain burn.
  return hookData === '0x' ? encodeFunctionData({ abi: MESSENGER, functionName: 'depositForBurn', args }) : encodeFunctionData({ abi: MESSENGER, functionName: 'depositForBurnWithHook', args: [...args, hookData] })
}

/** Approval for exactly this transfer, never more. */
export const approveData = (spender: string, amount: bigint): Hex => encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [getAddress(spender), amount] })
/** The mint anyone may submit once Circle has signed: the recipient and amount are fixed inside the message. */
export const receiveData = (message: Hex, attestation: Hex): Hex => encodeFunctionData({ abi: TRANSMITTER, functionName: 'receiveMessage', args: [message, attestation] })

export interface FeePlan {
  /** What Circle keeps to deliver it, and for the fast speed. */
  deliveryFee: bigint
  speedFee: bigint
  maxFee: bigint
  received: bigint
}

/**
 * What a transfer costs, or why it is refused. Circle keeps all of `maxFee` whatever delivery really cost, and nothing on chain
 * bounds it, so it is bounded here: a cap for each destination, and a tenth of the amount.
 */
export function planFee(p: { amount: bigint; deliveryFee: bigint; speedBps: number; cap: bigint; to: string }): FeePlan {
  if (p.amount <= 0n) throw new BridgeError('invalid_amount', 'The amount must be more than zero.')
  if (p.deliveryFee > p.cap) throw new BridgeError('invalid_request', `Circle's delivery fee to ${p.to} is unusually high right now. Try again shortly.`)
  const ppm = BigInt(Math.ceil(p.speedBps * 100))
  const speedFee = (p.amount * ppm + 999_999n) / 1_000_000n
  const maxFee = p.deliveryFee + speedFee
  if (maxFee * 10n > p.amount) {
    const cents = (maxFee * 10n * 105n) / 100n / 10_000n + 1n
    throw new BridgeError('invalid_amount', `Fees would take more than a tenth of this. Send at least ${cents / 100n}.${String(cents % 100n).padStart(2, '0')} USDC to ${p.to}.`)
  }
  return { deliveryFee: p.deliveryFee, speedFee, maxFee, received: p.amount - maxFee }
}

/**
 * Klyro on Base (EVM). A passkey owns a Coinbase Smart Wallet (open source, ERC-4337, P-256
 * owners), whose factory is deployed at the same address on Base and Base Sepolia, so the
 * wallet address is the same on both and is known before deployment (CREATE2).
 *
 * This module derives the address and reads balances, so people can receive on Base. Sending
 * needs a bundler and gas (a funded paymaster, or ETH in the wallet); this deployment has
 * neither configured, so send is not offered.
 */
import { keccak_256 } from '@noble/hashes/sha3.js'
import { p256 } from '@noble/curves/nist.js'
import type { Ctx } from '../configuration/context'

export const CB_FACTORY = '0x0BA5ED0c6AA8c49038F819E587E2633c4A9F428a'
/** The wallet code the factory points new wallets at: Coinbase Smart Wallet, the same address on every network. */
export const CB_IMPLEMENTATION = '0x000100abaad02f1cfC8Bbe32bD5a564817339E72'
/**
 * factory.initCodeHash(): the ERC-1967 proxy to implementation 0x000100abaad02f1cfc8bbe32bd5a564817339e72.
 * Read from the factory on Base, Base Sepolia, Ethereum, Arbitrum, Optimism, Polygon, Avalanche and BNB
 * on 2026-12-10: the same on all eight, so the address is the same on every one of them.
 */
export const CB_INIT_CODE_HASH = '5153041b4b8e36c84ca233b2fb610f85b8831b5e56a365618f507f8784fe034e'
export const NETS = {
  base: { name: 'Base', rpc: 'https://base-rpc.publicnode.com', usdc: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', explorer: 'https://basescan.org/address/' },
  'base-sepolia': { name: 'Base Sepolia', rpc: 'https://sepolia.base.org', usdc: '0x036cbd53842c5426634e7929541ec2318f3dcf7e', explorer: 'https://sepolia.basescan.org/address/' },
} as const

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex')
export const word = (v: bigint | number) => BigInt(v).toString(16).padStart(64, '0')
const selector = (sig: string) => hex(keccak_256(new TextEncoder().encode(sig)).slice(0, 4))

/** The owner bytes Coinbase Smart Wallet uses for a passkey: abi.encode(x, y). */
export function passkeyOwner(publicKey: Uint8Array) {
  const u = p256.Point.fromHex(hex(publicKey)).toBytes(false)
  return hex(u.slice(1, 33)) + hex(u.slice(33))
}

/** Calldata for factory.getAddress(bytes[] owners, uint256 nonce) with one passkey owner, nonce 0. */
export function getAddressCalldata(publicKey: Uint8Array) {
  const owner = passkeyOwner(publicKey) // 64 bytes
  return '0x' + selector('getAddress(bytes[],uint256)') + word(0x40) + word(0) + word(1) + word(0x20) + word(64) + owner
}

/**
 * The passkey's Coinbase Smart Wallet address, computed offline: CREATE2 from the factory with
 * salt = keccak256(abi.encode(owners, nonce)), as the factory's getAddress does. Lower case, as eth_call
 * returns it.
 */
export function smartWalletAddress(publicKey: Uint8Array) {
  const salt = keccak_256(Buffer.from(getAddressCalldata(publicKey).slice(10), 'hex')) // abi.encode(owners, 0)
  const h = keccak_256(Buffer.concat([Buffer.from([0xff]), Buffer.from(CB_FACTORY.slice(2), 'hex'), salt, Buffer.from(CB_INIT_CODE_HASH, 'hex')]))
  return '0x' + hex(h.slice(12))
}

export async function rpc(ctx: Ctx, url: string, method: string, params: unknown[]) {
  const r = await ctx.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(10_000) })
  const j = (await r.json()) as { result?: string; error?: { message: string } }
  if (j.error) throw new Error(j.error.message)
  return j.result!
}

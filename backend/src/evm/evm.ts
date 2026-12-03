/**
 * Klyro on Base (EVM). A passkey owns a Coinbase Smart Wallet (open source, ERC-4337, P-256
 * owners), whose factory is deployed at the same address on Base and Base Sepolia, so the
 * wallet address is the same on both and is known before deployment (CREATE2).
 *
 * This module derives the address and reads balances, so people can receive on Base. Sending
 * needs a bundler and gas (a funded paymaster, or ETH in the wallet); this deployment has
 * neither configured, so send is not offered.
 */
import { Router } from '../http/router'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { p256 } from '@noble/curves/nist.js'
import { z } from 'zod'
import type { Ctx, Env } from '../context'
import { query } from '../lib/http'
import { rateLimit } from '../lib/ratelimit'
import { decodeB64 } from '../lib/encoding'

export const CB_FACTORY = '0x0BA5ED0c6AA8c49038F819E587E2633c4A9F428a'
const NETS = {
  base: { name: 'Base', rpc: 'https://base-rpc.publicnode.com', usdc: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', explorer: 'https://basescan.org/address/' },
  'base-sepolia': { name: 'Base Sepolia', rpc: 'https://sepolia.base.org', usdc: '0x036cbd53842c5426634e7929541ec2318f3dcf7e', explorer: 'https://sepolia.basescan.org/address/' },
} as const

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex')
const word = (v: bigint | number) => BigInt(v).toString(16).padStart(64, '0')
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

async function rpc(ctx: Ctx, url: string, method: string, params: unknown[]) {
  const r = await ctx.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(10_000) })
  const j = (await r.json()) as { result?: string; error?: { message: string } }
  if (j.error) throw new Error(j.error.message)
  return j.result!
}

export function evmRoutes(ctx: Ctx) {
  const r = new Router<Env>()
  r.get('/account', async (c) => {
    await rateLimit(ctx.redis, `evm:${c.get('ipHash')}`, 60, 60)
    const q = query(c, z.object({ publicKey: z.string().min(40).max(100) }))
    const data = getAddressCalldata(decodeB64(q.publicKey))
    const out = await Promise.all(
      (Object.keys(NETS) as (keyof typeof NETS)[]).map(async (k) => {
        const n = NETS[k]
        try {
          const res = await rpc(ctx, n.rpc, 'eth_call', [{ to: CB_FACTORY, data }, 'latest'])
          const address = '0x' + res.slice(-40)
          const [code, eth, usdc] = await Promise.all([
            rpc(ctx, n.rpc, 'eth_getCode', [address, 'latest']),
            rpc(ctx, n.rpc, 'eth_getBalance', [address, 'latest']),
            rpc(ctx, n.rpc, 'eth_call', [{ to: n.usdc, data: '0x70a08231' + word(BigInt(address)) }, 'latest']),
          ])
          return { network: k, name: n.name, address, deployed: code !== '0x', balances: { ETH: (Number(BigInt(eth)) / 1e18).toString(), USDC: (Number(BigInt(usdc === '0x' ? 0 : usdc)) / 1e6).toString() }, explorer: n.explorer + address }
        } catch (e) {
          return { network: k, name: n.name, error: (e as Error).message.slice(0, 120) }
        }
      }),
    )
    return c.json({ wallet: 'Coinbase Smart Wallet', factory: CB_FACTORY, networks: out, canSend: false })
  })
  return r
}

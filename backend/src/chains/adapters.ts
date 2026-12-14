/**
 * Every chain Klyro runs, as adapters over the existing code (docs/MULTICHAIN_PLAN.md §3.2). Profiles say
 * what is true today, not the target in §6: where a rule is enforced, and how far it was tested.
 *
 *   verified 'testnet'   covered by a test that runs on a public test network (test/stellar/e2e.test.ts,
 *                        test/stellar/sui.test.ts on Sui devnet)
 *   verified 'local'     covered only by contract tests on a local chain (Starknet snforge, Solana validator)
 *   verified 'live'      checked against the live network (address derivation, 2026-12-10)
 *
 * A new chain is a new adapter here, with its own profile and tests (§3.3).
 */
import type { Ctx } from '../configuration/context'
import { NETS, rpc, smartWalletAddress, word } from '../gateway/evm'
import { EXTRA_CHAINS, EVM, extraBalances, type ExtraChain } from '../gateway/chains'
import { accountAddress as starknetAddress, bytesToBig, point } from '../gateway/starknet'
import { readSmartAccount } from '../gateway/solana/solana'
import { balances as suiBalances, suiAddress, suiNet } from '../gateway/sui'
import { balancesOf as starknetBalances, isDeployed as starknetDeployed } from '../service/starknet/core'
import { starknetNet } from '../service/starknet/net'
import { accountAddressOffline, rpIdHash, server, uncompressed } from '../service/stellar/core'
import { stellarNet } from '../service/stellar/net'
import { balancesOf as stellarBalances, readAccount as readStellar } from '../service/stellar/state'
import { readAccount as readStarknet } from '../service/starknet/state'
import type { ChainAdapter, Profile } from './types'

const NONE = { pqSigning: 'none' } as const

function stellar(ctx: Ctx): ChainAdapter | null {
  const n = stellarNet(ctx)
  if (!n) return null
  const profile: Profile = {
    chain: 'stellar',
    network: n.name,
    name: 'Stellar',
    controller: 'programmable_passkey',
    capabilities: {
      derive: 'onchain', deploy: 'onchain', send: 'onchain', simulate: 'onchain', sponsor: 'relayer', tokens: 'onchain',
      multi_device: 'onchain', recovery: 'onchain', limits: 'onchain', allowlist: 'onchain', lock: 'onchain', sessions: 'onchain', batch: 'onchain', joint_sign: 'onchain',
    },
    verified: {
      derive: 'live', deploy: 'testnet', send: 'testnet', simulate: 'testnet', sponsor: 'testnet', tokens: 'testnet',
      multi_device: 'testnet', recovery: 'testnet', limits: 'testnet', allowlist: 'testnet', lock: 'testnet', sessions: 'testnet', batch: 'testnet', joint_sign: 'local',
    },
    ...NONE,
  }
  return {
    chain: 'stellar',
    network: n.name,
    profile,
    derive: (key, rpId) => accountAddressOffline(n, key, rpId),
    async deployed(address) {
      try {
        await server(n).getContractInstance(address)
        return true
      } catch (e) {
        // The SDK says 'Could not obtain contract instance' for a contract that does not exist yet.
        if (/not found|could not obtain contract instance/i.test((e as Error).message)) return false
        throw e
      }
    },
    balances: (address) => stellarBalances(n, address),
    async keys(address) {
      const s = await readStellar(n, address)
      return s.exists ? s.passkeys.map((k) => Buffer.from(k, 'base64')) : null
    },
  }
}

function starknet(ctx: Ctx): ChainAdapter | null {
  const n = starknetNet(ctx)
  if (!n) return null
  const profile: Profile = {
    chain: 'starknet',
    network: n.name,
    name: 'Starknet',
    controller: 'programmable_passkey',
    capabilities: {
      derive: 'onchain', deploy: 'onchain', send: 'onchain', simulate: 'onchain', sponsor: 'relayer', tokens: 'onchain',
      multi_device: 'onchain', recovery: 'onchain', limits: 'onchain', allowlist: 'onchain', lock: 'onchain', sessions: 'onchain', batch: 'onchain', joint_sign: 'onchain',
    },
    // The contracts are tested with snforge; no deployment on a public network yet (§1.2).
    verified: {
      derive: 'local', deploy: 'local', send: 'local', simulate: 'unverified', sponsor: 'unverified', tokens: 'local',
      multi_device: 'local', recovery: 'local', limits: 'local', allowlist: 'local', lock: 'local', sessions: 'local', batch: 'local', joint_sign: 'local',
    },
    ...NONE,
  }
  return {
    chain: 'starknet',
    network: n.name,
    profile,
    derive(key, rpId) {
      const p = point(Buffer.from(uncompressed(key)))
      return starknetAddress(n.factory, n.accountClass, p.x, p.y, bytesToBig(rpIdHash(rpId)))
    },
    deployed: (address) => starknetDeployed(n, address),
    balances: (address) => starknetBalances(n, address),
    async keys(address) {
      const s = await readStarknet(n, address)
      return s.exists ? s.passkeys.map((k) => Buffer.from(k, 'base64')) : null
    },
  }
}

function sui(ctx: Ctx): ChainAdapter | null {
  const n = suiNet(ctx)
  if (!n) return null
  const profile: Profile = {
    chain: 'sui',
    network: n.name,
    name: 'Sui',
    controller: 'native_passkey',
    // One key per address (finding T-2): no second device and no recovery. Klyro's checks before a send
    // are its own; signing elsewhere skips them.
    capabilities: { derive: 'onchain', deploy: 'none', send: 'onchain', simulate: 'onchain', sponsor: 'relayer', tokens: 'onchain', multi_device: 'none', recovery: 'none', limits: 'none', allowlist: 'none', lock: 'none', sessions: 'none', batch: 'none', joint_sign: 'none' },
    verified: { derive: 'testnet', send: 'testnet', simulate: 'testnet', sponsor: 'testnet', tokens: 'testnet' },
    ...NONE,
  }
  return {
    chain: 'sui',
    network: n.name,
    profile,
    derive: (key) => suiAddress(key),
    // A native address: it exists as soon as it is derived.
    deployed: async () => true,
    balances: (address) => suiBalances(n, address),
  }
}

/** Coinbase Smart Wallet on Base and Base Sepolia: receive only. Sending needs a bundler and paymaster (M-7). */
function evm(ctx: Ctx): ChainAdapter[] {
  return (Object.keys(NETS) as (keyof typeof NETS)[]).map((k) => {
    const n = NETS[k]
    const profile: Profile = {
      chain: 'evm',
      network: k,
      name: n.name,
      controller: 'programmable_passkey',
      capabilities: { derive: 'onchain', deploy: 'none', send: 'none', simulate: 'none', sponsor: 'none', tokens: 'onchain', multi_device: 'none', recovery: 'none', limits: 'none', allowlist: 'none', lock: 'none', sessions: 'none', batch: 'none', joint_sign: 'none' },
      verified: { derive: 'live', tokens: 'live' },
      ...NONE,
    }
    return {
      chain: 'evm',
      network: k,
      profile,
      derive: (key) => smartWalletAddress(key),
      deployed: async (address) => (await rpc(ctx, n.rpc, 'eth_getCode', [address, 'latest'])) !== '0x',
      async balances(address) {
        const [eth, usdc] = await Promise.all([rpc(ctx, n.rpc, 'eth_getBalance', [address, 'latest']), rpc(ctx, n.rpc, 'eth_call', [{ to: n.usdc, data: '0x70a08231' + word(BigInt(address)) }, 'latest'])])
        return { ETH: (Number(BigInt(eth)) / 1e18).toString(), USDC: (Number(BigInt(usdc === '0x' ? 0 : usdc)) / 1e6).toString() }
      },
    }
  })
}

/** The earlier Solana program (devnet). Paused after M-3 by decision D-7; rejoins at M-13. */
function solana(ctx: Ctx): ChainAdapter[] {
  return Object.values(ctx.chains).flatMap((c) =>
    c
      ? [
          {
            chain: 'solana',
            network: c.net.name,
            profile: {
              chain: 'solana',
              network: c.net.name,
              name: 'Solana',
              controller: 'programmable_passkey',
              capabilities: { derive: 'onchain', deploy: 'onchain', send: 'onchain', simulate: 'onchain', sponsor: 'relayer', multi_device: 'onchain', recovery: 'onchain', limits: 'onchain', allowlist: 'none', lock: 'none', sessions: 'none', batch: 'none', joint_sign: 'none' },
              verified: { derive: 'local', deploy: 'local', send: 'local', simulate: 'local', sponsor: 'local', multi_device: 'local', recovery: 'local', limits: 'local' },
              ...NONE,
            },
            deployed: async (address: string) => !!(await readSmartAccount(c, address)),
          } satisfies ChainAdapter,
        ]
      : [],
  )
}

/** Chains Klyro reads but cannot sign on: balances of an address the person brings. */
function watch(ctx: Ctx): ChainAdapter[] {
  const names: Record<ExtraChain, string> = { bitcoin: 'Bitcoin', tron: 'Tron', aptos: 'Aptos', ...Object.fromEntries(Object.entries(EVM).map(([k, v]) => [k, v.name])) } as Record<ExtraChain, string>
  return EXTRA_CHAINS.map((c) => ({
    chain: c,
    network: 'mainnet',
    profile: { chain: c, network: 'mainnet', name: names[c], controller: 'watch_only', capabilities: { tokens: 'onchain' }, verified: { tokens: 'unverified' }, ...NONE },
    async balances(address: string) {
      return Object.fromEntries((await extraBalances(ctx, c, address)).map((h) => [h.symbol, String(h.amount)]))
    },
  }))
}

/** Every adapter this deployment runs. Unconfigured chains are left out. */
export function adapters(ctx: Ctx): ChainAdapter[] {
  return [stellar(ctx), starknet(ctx), sui(ctx), ...evm(ctx), ...solana(ctx), ...watch(ctx)].filter((a): a is ChainAdapter => !!a)
}

export function adapter(ctx: Ctx, chain: string, network: string): ChainAdapter | null {
  return adapters(ctx).find((a) => a.chain === chain && a.network === network) ?? null
}

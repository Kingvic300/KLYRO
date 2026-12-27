/**
 * Klyro's settlement wallet on Base: where Paycrest delivers bought USDC and where cashed-out USDC
 * arrives from Stellar before it goes to Paycrest. It holds USDC only in transit, and a little
 * ETH for gas. Stellar mainnet pairs with Base mainnet; Stellar testnet with Base Sepolia.
 *
 * Circle CCTP V2 contracts: https://developers.circle.com/cctp/references/contract-addresses
 */
import { createPublicClient, createWalletClient, encodeFunctionData, http, keccak256, parseAbi, parseAbiParameters, decodeAbiParameters, toEventSelector, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { arbitrum, arbitrumSepolia, avalanche, avalancheFuji, base, baseSepolia, linea, lineaSepolia, mainnet as ethereum, injective, injectiveTestnet, monad, monadTestnet, optimism, optimismSepolia, polygon, polygonAmoy, sepolia, sonic, sonicTestnet, unichain, unichainSepolia, type Chain } from 'viem/chains'
import type { Ctx } from '../configuration/context'

/** Circle CCTP V2 contracts: the same addresses on every EVM chain (one set for mainnets, one for testnets). */
const V2 = {
  mainnet: { tokenMessenger: '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d', messageTransmitter: '0x81D40F21F12A8F0E3252Bccb954D722d4c464B64' },
  testnet: { tokenMessenger: '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA', messageTransmitter: '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275' },
} as const

type Side = { chain: Chain; usdc: Hex; rpc?: string; explorer: string }
/**
 * Every EVM chain a Stellar USDC burn can mint on. Checked on-chain (2026-12-09): each chain's
 * MessageTransmitterV2 reports this `domain`; its TokenMinterV2 maps Stellar USDC to this `usdc`
 * (Circle's native USDC, 6 decimals); and Stellar's TokenMessengerMinter accepts the domain
 * (BNB Chain, domain 17, is refused there with #7106, so it is not listed).
 */
export const EVM_CCTP = {
  ethereum: { name: 'Ethereum', domain: 0, gas: { symbol: 'ETH', gecko: 'ethereum' }, mainnet: { chain: ethereum, usdc: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', rpc: 'https://ethereum-rpc.publicnode.com', explorer: 'https://etherscan.io' }, testnet: { chain: sepolia, usdc: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', rpc: 'https://ethereum-sepolia-rpc.publicnode.com', explorer: 'https://sepolia.etherscan.io' } },
  avalanche: { name: 'Avalanche', domain: 1, gas: { symbol: 'AVAX', gecko: 'avalanche-2' }, mainnet: { chain: avalanche, usdc: '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E', rpc: 'https://avalanche-c-chain-rpc.publicnode.com', explorer: 'https://snowtrace.io' }, testnet: { chain: avalancheFuji, usdc: '0x5425890298aed601595a70AB815c96711a31Bc65', explorer: 'https://testnet.snowtrace.io' } },
  optimism: { name: 'Optimism', domain: 2, gas: { symbol: 'ETH', gecko: 'ethereum' }, mainnet: { chain: optimism, usdc: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', rpc: 'https://optimism-rpc.publicnode.com', explorer: 'https://optimistic.etherscan.io' }, testnet: { chain: optimismSepolia, usdc: '0x5fd84259d66Cd46123540766Be93DFE6D43130D7', explorer: 'https://sepolia-optimism.etherscan.io' } },
  arbitrum: { name: 'Arbitrum', domain: 3, gas: { symbol: 'ETH', gecko: 'ethereum' }, mainnet: { chain: arbitrum, usdc: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', rpc: 'https://arbitrum-one-rpc.publicnode.com', explorer: 'https://arbiscan.io' }, testnet: { chain: arbitrumSepolia, usdc: '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d', explorer: 'https://sepolia.arbiscan.io' } },
  base: { name: 'Base', domain: 6, gas: { symbol: 'ETH', gecko: 'ethereum' }, mainnet: { chain: base, usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', explorer: 'https://basescan.org' }, testnet: { chain: baseSepolia, usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', explorer: 'https://sepolia.basescan.org' } },
  polygon: { name: 'Polygon', domain: 7, gas: { symbol: 'POL', gecko: 'polygon-ecosystem-token' }, mainnet: { chain: polygon, usdc: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', rpc: 'https://polygon-bor-rpc.publicnode.com', explorer: 'https://polygonscan.com' }, testnet: { chain: polygonAmoy, usdc: '0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582', rpc: 'https://polygon-amoy-bor-rpc.publicnode.com', explorer: 'https://amoy.polygonscan.com' } },
  unichain: { name: 'Unichain', domain: 10, gas: { symbol: 'ETH', gecko: 'ethereum' }, mainnet: { chain: unichain, usdc: '0x078D782b760474a361dDA0AF3839290b0EF57AD6', explorer: 'https://uniscan.xyz' }, testnet: { chain: unichainSepolia, usdc: '0x31d0220469e10c4E71834a79b1f276d740d3768F', explorer: 'https://sepolia.uniscan.xyz' } },
  linea: { name: 'Linea', domain: 11, gas: { symbol: 'ETH', gecko: 'ethereum' }, mainnet: { chain: linea, usdc: '0x176211869cA2b568f2A7D4EE941E073a821EE1ff', explorer: 'https://lineascan.build' }, testnet: { chain: lineaSepolia, usdc: '0xFEce4462D57bD51A6A552365A011b95f0E16d9B7', explorer: 'https://sepolia.lineascan.build' } },
  sonic: { name: 'Sonic', domain: 13, gas: { symbol: 'S', gecko: 'sonic-3' }, mainnet: { chain: sonic, usdc: '0x29219dd400f2Bf60E5a23d13Be72B486D4038894', explorer: 'https://sonicscan.org' }, testnet: { chain: sonicTestnet, usdc: '0x0BA304580ee7c9a980CF72e55f5Ed2E9fd30Bc51', explorer: 'https://testnet.sonicscan.org' } },
  // Checked on-chain the same way on 2026-12-26.
  monad: { name: 'Monad', domain: 15, gas: { symbol: 'MON', gecko: 'monad' }, mainnet: { chain: monad, usdc: '0x754704Bc059F8C67012fEd69BC8A327a5aafb603', rpc: 'https://rpc.monad.xyz', explorer: 'https://monadscan.com' }, testnet: { chain: monadTestnet, usdc: '0x534b2f3A21130d7a60830c2Df862319e593943A3', explorer: 'https://testnet.monadscan.com' } },
  // Checked on-chain the same way on 2026-12-27. Its USDC runs Circle's compliance hook: mints there used 350k to 561k gas, and Injective
  // charges the whole gas limit, refunding nothing.
  injective: { name: 'Injective', domain: 29, gas: { symbol: 'INJ', gecko: 'injective-protocol' }, mintGas: 750_000n, mainnet: { chain: injective, usdc: '0xa00C59fF5a080D2b954d0c75e46E22a0c371235a', explorer: 'https://blockscout.injective.network' }, testnet: { chain: injectiveTestnet, usdc: '0x0C382e685bbeeFE5d3d9C29e29E341fEE8E84C5d', explorer: 'https://testnet.blockscout.injective.network' } },
} as const satisfies Record<string, { name: string; domain: number; gas: { symbol: string; gecko: string }; /** Gas a mint takes there, when it is more than usual. */ mintGas?: bigint; mainnet: Side; testnet: Side }>
export type EvmChain = keyof typeof EVM_CCTP
export const EVM_CHAINS = Object.keys(EVM_CCTP) as EvmChain[]
/** Gas a receiveMessage takes on `chain`, with headroom: what the network fee is priced on. */
export const mintGasOn = (chain: EvmChain) => (EVM_CCTP[chain] as { mintGas?: bigint }).mintGas ?? 250_000n

/** Base's side, for the code written for Base alone. */
export const BASE_CCTP = {
  mainnet: { ...EVM_CCTP.base.mainnet, ...V2.mainnet },
  testnet: { ...EVM_CCTP.base.testnet, ...V2.testnet },
}

const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function transfer(address to, uint256 amount) returns (bool)', 'function allowance(address owner, address spender) view returns (uint256)', 'function approve(address spender, uint256 amount) returns (bool)'])
const MESSENGER = parseAbi(['function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)'])
const TRANSMITTER = parseAbi(['function receiveMessage(bytes message, bytes attestation) returns (bool)', 'function usedNonces(bytes32) view returns (uint256)'])

/** KyberSwap's router reports what each swap paid out. */
const SWAPPED = toEventSelector('Swapped(address,address,address,address,uint256,uint256)')
/** And LI.FI's contract, on Injective. */
const LIFI_SWAPPED = toEventSelector('LiFiGenericSwapCompleted(bytes32,string,string,address,address,address,uint256,uint256)')

/** A signed transaction, kept so it can be looked up or sent again, never replaced by a second one. */
export interface Pending {
  hash: Hex
  raw: Hex
  nonce: number
  at: number
}

export type BaseWallet = ReturnType<typeof build>
export type EvmWallet = BaseWallet

const cached = new Map<EvmChain, { key: string; w: BaseWallet | null }>()

/** Klyro's relayer on `chain` (the same key on every EVM chain), or null when no key is configured. */
export function evmWallet(ctx: Ctx, chain: EvmChain) {
  const pk = baseKey(ctx)
  const key = `${ctx.cfg.STELLAR_NETWORK}|${rpcOverride(ctx, chain) ?? ''}|${ctx.cfg.BASE_RELAYER_KEY ? 'relayer' : pk ? 'settlement' : ''}`
  const hit = cached.get(chain)
  if (hit?.key === key) return hit.w
  const w = pk ? build(ctx, chain) : null
  cached.set(chain, { key, w })
  return w
}

/** The settlement wallet on Base, or null when no key is configured. */
export function baseWallet(ctx: Ctx) {
  return evmWallet(ctx, 'base')
}

/** An RPC set for one chain: BASE_RPC_URL for Base, CCTP_RPC_URLS (`chain=url,…`) for any. */
function rpcOverride(ctx: Ctx, chain: EvmChain) {
  const listed = (ctx.cfg.CCTP_RPC_URLS ?? '')
    .split(',')
    .map((x) => x.trim().split('='))
    .find(([k]) => k === chain)?.[1]
  return listed || (chain === 'base' ? ctx.cfg.BASE_RPC_URL : undefined)
}

/**
 * A Base call that never left Klyro: the simulation reverted (or the RPC refused it) before the
 * transaction was signed and sent. Safe to retry; anything else may have gone out.
 */
/** The Base key: the relayer's, else the (dormant) Paycrest settlement wallet's. */
const baseKey = (ctx: Ctx) => ctx.cfg.BASE_RELAYER_KEY ?? ctx.cfg.PAYCREST_BASE_SETTLEMENT_KEY

export class NotSent extends Error {
  readonly notSent = true
}
export const notSent = (e: unknown) => !!(e as { notSent?: boolean })?.notSent

/** A wallet on `chain` for a key that is not the relayer's: one Klyro makes for a single account's deposits (service/cctp/injective-in.ts). */
export const evmWalletFor = (ctx: Ctx, chain: EvmChain, key: Hex) => build(ctx, chain, key)

function build(ctx: Ctx, id: EvmChain = 'base', key = baseKey(ctx) as Hex) {
  const net = ctx.cfg.STELLAR_NETWORK === 'mainnet' ? 'mainnet' : 'testnet'
  const side: Side = EVM_CCTP[id][net]
  const c = { ...side, ...V2[net] }
  const transport = http(rpcOverride(ctx, id) ?? side.rpc ?? c.chain.rpcUrls.default.http[0], { timeout: 30_000, retryCount: 2 })
  const account = privateKeyToAccount(key)
  const pub = createPublicClient({ chain: c.chain, transport })
  const wallet = createWalletClient({ chain: c.chain, transport, account })

  // One transaction at a time from this key, so nonces never collide.
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(f: () => Promise<T>) => {
    const run = queue.then(f, f)
    queue = run.catch(() => {})
    return run
  }
  /** Sends a contract call and waits for it; throws when it reverts. */
  const write = (req: Parameters<typeof wallet.writeContract>[0]) =>
    serial(async () => {
      const sim = await pub.simulateContract({ ...(req as any), account }).catch((e: Error) => {
        throw new NotSent(e.message)
      })
      const { request } = sim
      // Where a token's own checks use a varying amount of gas (Injective), an exact estimate can fall short.
      const roomy = 'mintGas' in EVM_CCTP[id] ? { gas: ((await pub.estimateContractGas({ ...(req as any), account }).catch((e: Error) => {
        throw new NotSent(e.message)
      })) * 13n) / 10n } : {}
      const hash = await wallet.writeContract({ ...(request as any), ...roomy })
      const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 })
      if (r.status !== 'success') throw new Error(`Base transaction ${hash} reverted`)
      return hash
    })

  const allowed = (spender: Hex) => pub.readContract({ address: c.usdc, abi: ERC20, functionName: 'allowance', args: [account.address, spender] })
  /** Lets `spender` take `units` of this wallet's USDC, unless it already can. */
  const allow = async (spender: Hex, units: bigint, approve = units) => {
    if ((await allowed(spender)) >= units) return
    await write({ address: c.usdc, abi: ERC20, functionName: 'approve', args: [spender, approve] } as any)
    // Public RPCs balance across nodes: wait until the node we simulate on sees the approval, or the
    // next call's simulation reverts with "transfer amount exceeds allowance".
    for (let i = 0; i < 15; i++) {
      if ((await allowed(spender).catch(() => 0n)) >= units) break
      await new Promise((r) => setTimeout(r, 2_000))
    }
  }
  type Burn = { units: bigint; domain: number; mintRecipient: Hex; destinationCaller: Hex; maxFee: bigint; minFinality: number; hookData: Hex }
  const burnArgs = (p: Burn) => [p.units, p.domain, p.mintRecipient, c.usdc, p.destinationCaller, p.maxFee, p.minFinality, p.hookData] as const

  return {
    net,
    chain: id,
    contracts: c,
    address: account.address,
    explorerTx: (hash: string) => `${side.explorer}/tx/${hash}`,
    ethBalance: () => pub.getBalance({ address: account.address }),
    /** Current gas price on this chain, in wei. */
    gasPrice: () => pub.getGasPrice(),
    usdcBalance: () => pub.readContract({ address: c.usdc, abi: ERC20, functionName: 'balanceOf', args: [account.address] }),
    /** The transfer below as a call, for `sendSaved`. */
    transferCall: (to: Hex, units: bigint) => ({ to: c.usdc as Hex, data: encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [to, units] }) }),
    /** USDC (6-decimal units) to `to`. */
    transferUsdc: (to: Hex, units: bigint) => write({ address: c.usdc, abi: ERC20, functionName: 'transfer', args: [to, units] } as any),
    /** Burns USDC on Base for minting on another CCTP domain. Approves the messenger first when needed. */
    burn: async (p: Burn) => {
      await allow(c.tokenMessenger, p.units, 2n ** 255n)
      return write({ address: c.tokenMessenger, abi: MESSENGER, functionName: 'depositForBurnWithHook', args: burnArgs(p) } as any)
    },
    allow,
    /** The burn above as a call, for `sendSaved`. Needs `allow(contracts.tokenMessenger, units)` first. */
    burnCall: (p: Burn) => ({ to: c.tokenMessenger as Hex, data: encodeFunctionData({ abi: MESSENGER, functionName: 'depositForBurnWithHook', args: burnArgs(p) }) }),
    /**
     * Sends a call that must never happen twice. `save` stores the signed transaction before it is broadcast; if it throws,
     * nothing is sent. What became of it is `fateOf`'s to say. Throws NotSent when the call would revert.
     */
    sendSaved: (call: { to: Hex; data: Hex; value?: bigint }, save: (p: Pending) => Promise<void>) =>
      serial(async () => {
        const gas = await pub.estimateGas({ account, ...call }).catch((e: Error) => {
          throw new NotSent(e.message)
        })
        const nonce = await pub.getTransactionCount({ address: account.address, blockTag: 'pending' })
        const req = await wallet.prepareTransactionRequest({ ...call, account, chain: c.chain, nonce, gas: (gas * ('mintGas' in EVM_CCTP[id] ? 13n : 12n)) / 10n } as any)
        const raw = (await wallet.signTransaction(req as any)) as Hex
        const p: Pending = { hash: keccak256(raw), raw, nonce, at: Date.now() }
        await save(p)
        await pub.sendRawTransaction({ serializedTransaction: raw })
        await pub.waitForTransactionReceipt({ hash: p.hash, timeout: 60_000 }).catch(() => null)
        return p
      }),
    /**
     * What became of a saved transaction. 'dead' only when it reverted, or when another transaction certainly took its place
     * (its nonce is used and, five minutes on, no node has it). Otherwise it is sent again (the same one) and is still 'unknown'.
     */
    fateOf: async (p: Pending): Promise<{ state: 'sent' | 'dead' | 'unknown'; paidOut?: bigint }> => {
      const look = () => pub.getTransactionReceipt({ hash: p.hash }).catch((e: Error) => {
        if (e.name === 'TransactionReceiptNotFoundError') return null
        throw e
      })
      const used = await pub.getTransactionCount({ address: account.address })
      const r = await look()
      if (r?.status === 'reverted') return { state: 'dead' }
      if (r) {
        const log = r.logs.find((l) => l.topics[0] === SWAPPED)
        let paidOut: bigint | undefined
        try {
          if (log) paidOut = decodeAbiParameters(parseAbiParameters('address, address, address, address, uint256, uint256'), log.data)[5]
          const lifi = r.logs.find((l) => l.topics[0] === LIFI_SWAPPED)
          if (lifi) paidOut = decodeAbiParameters(parseAbiParameters('string, string, address, address, address, uint256, uint256'), lifi.data)[6]
        } catch {
          // Only for showing: the least agreed to is shown instead.
        }
        return { state: 'sent', paidOut }
      }
      if (used > p.nonce) return { state: Date.now() - p.at > 300_000 ? 'dead' : 'unknown' }
      await pub.sendRawTransaction({ serializedTransaction: p.raw }).catch(() => null)
      return { state: 'unknown' }
    },
    /** Completes a CCTP transfer into this chain (mints to the message's mintRecipient). */
    receive: (message: Hex, attestation: Hex) => write({ address: c.messageTransmitter, abi: TRANSMITTER, functionName: 'receiveMessage', args: [message, attestation] } as any),
    /** True once a CCTP nonce has been received on this chain. */
    nonceUsed: async (nonce: Hex) => (await pub.readContract({ address: c.messageTransmitter, abi: TRANSMITTER, functionName: 'usedNonces', args: [nonce] })) > 0n,
  }
}

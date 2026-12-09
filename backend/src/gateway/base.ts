/**
 * Klyro's settlement wallet on Base: where Paycrest delivers bought USDC and where cashed-out USDC
 * arrives from Stellar before it goes to Paycrest. It holds USDC only in transit, and a little
 * ETH for gas. Stellar mainnet pairs with Base mainnet; Stellar testnet with Base Sepolia.
 *
 * Circle CCTP V2 contracts: https://developers.circle.com/cctp/references/contract-addresses
 */
import { createPublicClient, createWalletClient, http, parseAbi, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { base, baseSepolia } from 'viem/chains'
import type { Ctx } from '../configuration/context'

export const BASE_CCTP = {
  mainnet: {
    chain: base,
    usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    tokenMessenger: '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d',
    messageTransmitter: '0x81D40F21F12A8F0E3252Bccb954D722d4c464B64',
  },
  testnet: {
    chain: baseSepolia,
    usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    tokenMessenger: '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA',
    messageTransmitter: '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275',
  },
} as const satisfies Record<string, { chain: unknown; usdc: Hex; tokenMessenger: Hex; messageTransmitter: Hex }>

const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function transfer(address to, uint256 amount) returns (bool)', 'function allowance(address owner, address spender) view returns (uint256)', 'function approve(address spender, uint256 amount) returns (bool)'])
const MESSENGER = parseAbi(['function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)'])
const TRANSMITTER = parseAbi(['function receiveMessage(bytes message, bytes attestation) returns (bool)', 'function usedNonces(bytes32) view returns (uint256)'])

export type BaseWallet = ReturnType<typeof build>

let cached: { key: string; w: ReturnType<typeof build> | null } | null = null

/** The settlement wallet, or null when no key is configured. */
export function baseWallet(ctx: Ctx) {
  const pk = baseKey(ctx)
  const key = `${ctx.cfg.STELLAR_NETWORK}|${ctx.cfg.BASE_RPC_URL ?? ''}|${ctx.cfg.BASE_RELAYER_KEY ? 'relayer' : pk ? 'settlement' : ''}`
  if (cached?.key !== key) cached = { key, w: pk ? build(ctx) : null }
  return cached.w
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

function build(ctx: Ctx) {
  const net = ctx.cfg.STELLAR_NETWORK === 'mainnet' ? 'mainnet' : 'testnet'
  const c = BASE_CCTP[net]
  const transport = http(ctx.cfg.BASE_RPC_URL ?? c.chain.rpcUrls.default.http[0], { timeout: 30_000, retryCount: 2 })
  const account = privateKeyToAccount(baseKey(ctx) as Hex)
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
      const hash = await wallet.writeContract(request as any)
      const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 })
      if (r.status !== 'success') throw new Error(`Base transaction ${hash} reverted`)
      return hash
    })

  return {
    net,
    contracts: c,
    address: account.address,
    explorerTx: (hash: string) => `https://${net === 'mainnet' ? '' : 'sepolia.'}basescan.org/tx/${hash}`,
    ethBalance: () => pub.getBalance({ address: account.address }),
    usdcBalance: () => pub.readContract({ address: c.usdc, abi: ERC20, functionName: 'balanceOf', args: [account.address] }),
    /** USDC (6-decimal units) to `to`. */
    transferUsdc: (to: Hex, units: bigint) => write({ address: c.usdc, abi: ERC20, functionName: 'transfer', args: [to, units] } as any),
    /** Burns USDC on Base for minting on another CCTP domain. Approves the messenger first when needed. */
    burn: async (p: { units: bigint; domain: number; mintRecipient: Hex; destinationCaller: Hex; maxFee: bigint; minFinality: number; hookData: Hex }) => {
      const allowance = await pub.readContract({ address: c.usdc, abi: ERC20, functionName: 'allowance', args: [account.address, c.tokenMessenger] })
      if (allowance < p.units) {
        await write({ address: c.usdc, abi: ERC20, functionName: 'approve', args: [c.tokenMessenger, 2n ** 255n] } as any)
        // Base's public RPC balances across nodes: wait until the node we simulate on sees the
        // approval, or the burn's simulation reverts with "transfer amount exceeds allowance".
        for (let i = 0; i < 15; i++) {
          const seen = await pub.readContract({ address: c.usdc, abi: ERC20, functionName: 'allowance', args: [account.address, c.tokenMessenger] }).catch(() => 0n)
          if (seen >= p.units) break
          await new Promise((r) => setTimeout(r, 2_000))
        }
      }
      return write({ address: c.tokenMessenger, abi: MESSENGER, functionName: 'depositForBurnWithHook', args: [p.units, p.domain, p.mintRecipient, c.usdc, p.destinationCaller, p.maxFee, p.minFinality, p.hookData] } as any)
    },
    /** Completes a CCTP transfer into Base (mints to the message's mintRecipient). */
    receive: (message: Hex, attestation: Hex) => write({ address: c.messageTransmitter, abi: TRANSMITTER, functionName: 'receiveMessage', args: [message, attestation] } as any),
    /** True once a CCTP nonce has been received on Base. */
    nonceUsed: async (nonce: Hex) => (await pub.readContract({ address: c.messageTransmitter, abi: TRANSMITTER, functionName: 'usedNonces', args: [nonce] })) > 0n,
  }
}

/**
 * The Starknet network this deployment serves, built once from config. Null when Starknet is off.
 *
 * Klyro's relayer (a normal Starknet account) is the sender of every transaction and pays its STRK
 * fee; the user's Klyro account only checks the passkey's signature over the calls (execute_signed).
 * So users never hold STRK for fees.
 */
import { Account, RpcProvider, shortString } from 'starknet'
import type { Ctx } from '../../configuration/context'
import { normalize } from '../../gateway/starknet'

export interface SnToken {
  symbol: string
  name: string
  contract: string
  decimals: number
  /** CoinGecko id, for prices. */
  coin: string
}

export interface StarknetDeployment {
  name: 'sepolia' | 'mainnet'
  chainId: string
  provider: RpcProvider
  relayer: Account
  relayerAddress: string
  factory: string
  accountClass: string
  tokens: Record<string, SnToken>
  denylist: Set<string>
  maxFeeFri: bigint
}

const STRK = '0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d'
const ETH = '0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7'
/** Circle's native USDC on Starknet. */
const USDC = { sepolia: '0x0512feac6339ff7889822cb5aa2a86c848e9d392bb0e3e237c008674feed8343', mainnet: '0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb' }
const RPC = { sepolia: 'https://starknet-sepolia-rpc.publicnode.com', mainnet: 'https://starknet-rpc.publicnode.com' }

let cached: { key: string; net: StarknetDeployment | null } | null = null

export function starknetNet(ctx: Ctx): StarknetDeployment | null {
  const c = ctx.cfg
  const key = `${c.STARKNET_ENABLED}|${c.STARKNET_NETWORK}|${c.STARKNET_FACTORY}|${c.STARKNET_ACCOUNT_CLASS}|${c.STARKNET_RPC_URL}|${c.STARKNET_RELAYER_ADDRESS}`
  if (cached?.key === key) return cached.net
  let net: StarknetDeployment | null = null
  if (c.STARKNET_ENABLED && c.STARKNET_FACTORY && c.STARKNET_ACCOUNT_CLASS && c.STARKNET_RELAYER_ADDRESS && c.STARKNET_RELAYER_KEY) {
    const name = c.STARKNET_NETWORK
    const provider = new RpcProvider({ nodeUrl: c.STARKNET_RPC_URL ?? RPC[name] })
    net = {
      name,
      chainId: shortString.encodeShortString(name === 'mainnet' ? 'SN_MAIN' : 'SN_SEPOLIA'),
      provider,
      relayer: new Account({ provider, address: c.STARKNET_RELAYER_ADDRESS, signer: c.STARKNET_RELAYER_KEY }),
      relayerAddress: normalize(c.STARKNET_RELAYER_ADDRESS),
      factory: normalize(c.STARKNET_FACTORY),
      accountClass: normalize(c.STARKNET_ACCOUNT_CLASS),
      tokens: {
        STRK: { symbol: 'STRK', name: 'Starknet', contract: normalize(STRK), decimals: 18, coin: 'starknet' },
        ETH: { symbol: 'ETH', name: 'Ether', contract: normalize(ETH), decimals: 18, coin: 'ethereum' },
        USDC: { symbol: 'USDC', name: 'USD Coin', contract: normalize(c.STARKNET_USDC ?? USDC[name]), decimals: 6, coin: 'usd-coin' },
      },
      denylist: new Set(c.STARKNET_DENYLIST.map((a) => normalize(a))),
      maxFeeFri: c.STARKNET_MAX_FEE_FRI,
    }
  }
  cached = { key, net }
  return net
}

/** A token by symbol or contract address; unknown contracts get a short name and 18 decimals. */
export function tokenOf(n: StarknetDeployment, s: string): SnToken {
  const t = n.tokens[s.toUpperCase()]
  if (t) return t
  const a = normalize(s)
  return Object.values(n.tokens).find((x) => x.contract === a) ?? { symbol: `${a.slice(0, 6)}…${a.slice(-4)}`, name: 'Token', contract: a, decimals: 18, coin: '' }
}

export const explorerTx = (n: StarknetDeployment, hash: string) => `https://${n.name === 'mainnet' ? '' : 'sepolia.'}voyager.online/tx/${hash}`
export const explorerAddress = (n: StarknetDeployment, a: string) => `https://${n.name === 'mainnet' ? '' : 'sepolia.'}voyager.online/contract/${a}`

/**
 * The assets Klyro prices, built from the token tables the app already uses (src/gateway/chains.ts, evm-wallet.ts, sui.ts),
 * plus each chain's own coin. An asset is its network and address; the ticker is only a label. A CoinGecko id is set by hand
 * where the contract is exactly that coin, and left empty everywhere else, so an unknown token is shown as "no price", never
 * given a lookalike's.
 */
import { EVM } from '../gateway/chains'
import { SUI_USDC } from '../gateway/sui'

export type Kind = 'native' | 'stablecoin' | 'wrapped' | 'bridged' | 'token'
export interface AssetSeed {
  network: string
  address: string
  name: string
  symbol: string
  decimals: number
  isNative: boolean
  kind: Kind
  coingeckoId: string | null
  issuer: string | null
  verification: 'verified' | 'unverified' | 'unsupported'
}

/**
 * Klyro's network ids against GeckoTerminal's. A network is listed only if GeckoTerminal's own /networks answered with it
 * (checked 2026-12-16); `null` means it has no on-chain market data there (Bitcoin has no pools). The service re-checks this
 * against the live list before relying on it.
 */
export const NETWORKS: Record<string, { name: string; gecko: string | null }> = {
  bitcoin: { name: 'Bitcoin', gecko: null },
  ethereum: { name: 'Ethereum', gecko: 'eth' },
  base: { name: 'Base', gecko: 'base' },
  arbitrum: { name: 'Arbitrum One', gecko: 'arbitrum' },
  optimism: { name: 'Optimism', gecko: 'optimism' },
  polygon: { name: 'Polygon PoS', gecko: 'polygon_pos' },
  avalanche: { name: 'Avalanche C-Chain', gecko: 'avax' },
  bnb: { name: 'BNB Smart Chain', gecko: 'bsc' },
  monad: { name: 'Monad', gecko: 'monad' },
  solana: { name: 'Solana', gecko: 'solana' },
  stellar: { name: 'Stellar', gecko: 'stellar' },
  sui: { name: 'Sui', gecko: 'sui-network' },
  starknet: { name: 'Starknet', gecko: 'starknet-alpha' },
  tron: { name: 'Tron', gecko: 'tron' },
  aptos: { name: 'Aptos', gecko: 'aptos' },
}

const lc = (a: string) => a.toLowerCase()
const native = (network: string, name: string, symbol: string, decimals: number, coingeckoId: string): AssetSeed => ({ network, address: 'native', name, symbol, decimals, isNative: true, kind: 'native', coingeckoId, issuer: null, verification: 'verified' })
const usdc = (network: string, address: string, decimals = 6, name = 'USD Coin'): AssetSeed => ({ network, address, name, symbol: 'USDC', decimals, isNative: false, kind: 'stablecoin', coingeckoId: 'usd-coin', issuer: 'Circle', verification: 'verified' })

export function seedAssets(): AssetSeed[] {
  const out: AssetSeed[] = [
    native('bitcoin', 'Bitcoin', 'BTC', 8, 'bitcoin'),
    native('ethereum', 'Ether', 'ETH', 18, 'ethereum'),
    native('base', 'Ether', 'ETH', 18, 'ethereum'),
    native('solana', 'Solana', 'SOL', 9, 'solana'),
    native('stellar', 'Stellar Lumens', 'XLM', 7, 'stellar'),
    native('sui', 'Sui', 'SUI', 9, 'sui'),
    // Starknet's two fee tokens: their addresses are the chain's own, the same on every Starknet network's mainnet.
    { network: 'starknet', address: '0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d', name: 'Starknet Token', symbol: 'STRK', decimals: 18, isNative: false, kind: 'token', coingeckoId: 'starknet', issuer: null, verification: 'verified' },
    { network: 'starknet', address: '0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7', name: 'Ether', symbol: 'ETH', decimals: 18, isNative: false, kind: 'wrapped', coingeckoId: 'ethereum', issuer: null, verification: 'verified' },
    usdc('ethereum', '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'),
    usdc('base', '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'),
    usdc('solana', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'),
    usdc('stellar', 'USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN', 7),
    usdc('sui', SUI_USDC.mainnet),
    { network: 'solana', address: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', name: 'Tether USD', symbol: 'USDT', decimals: 6, isNative: false, kind: 'stablecoin', coingeckoId: 'tether', issuer: 'Tether', verification: 'verified' },
  ]
  // Every other EVM network Klyro reads: its own coin and Circle's USDC, read from the table the balance code uses.
  for (const [id, e] of Object.entries(EVM)) {
    out.push(native(id, e.name, e.native.symbol, 18, e.native.gecko))
    // BNB Chain's USDC has 18 decimals; the table already says so, and a wrong decimals value would misstate every balance.
    out.push(usdc(id, lc(e.usdc.address), e.usdc.decimals))
  }
  return out
}

export const assetId = (network: string, address: string) => `${network}:${address === 'native' ? 'native' : address.startsWith('0x') ? lc(address) : address}`

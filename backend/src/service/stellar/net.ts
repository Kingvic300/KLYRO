/** The Stellar network this deployment serves, built once from config. Null when Stellar is off. */
import { Asset, Keypair, Networks } from '@stellar/stellar-sdk'
import type { Ctx } from '../../configuration/context'
import { nativeSac, type StellarNet } from './core'

export interface StellarDeployment extends StellarNet {
  name: 'testnet' | 'mainnet'
  xlmSac: string
  usdcSac: string
  usdcIssuer: string
  denylist: Set<string>
  /** Soroswap router, the AMM a Klyro account swaps XLM and USDC through. */
  swapRouter: string
  /** Klyro's email guardian, when email recovery is on. */
  emailGuardian: Keypair | null
}

const CIRCLE_USDC = {
  testnet: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  mainnet: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
}
/** Soroswap routers (github.com/soroswap/core, public/*.contracts.json). */
const SOROSWAP = { testnet: 'CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD', mainnet: 'CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH' }
const RPC = { testnet: 'https://soroban-testnet.stellar.org', mainnet: 'https://mainnet.sorobanrpc.com' }

let cached: { key: string; net: StellarDeployment | null } | null = null

export function stellarNet(ctx: Ctx): StellarDeployment | null {
  const c = ctx.cfg
  const key = `${c.STELLAR_NETWORK}|${c.STELLAR_FACTORY_ID}|${c.STELLAR_RPC_URL}|${c.STELLAR_EMAIL_GUARDIAN_SECRET ? 'eg' : ''}`
  if (cached?.key === key) return cached.net
  let net: StellarDeployment | null = null
  if (c.STELLAR_FACTORY_ID && c.STELLAR_PAYMASTER_SECRET) {
    const name = c.STELLAR_NETWORK
    const passphrase = name === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET
    const usdcIssuer = c.STELLAR_USDC_ISSUER ?? CIRCLE_USDC[name]
    net = {
      name,
      rpcUrl: c.STELLAR_RPC_URL ?? RPC[name],
      passphrase,
      factoryId: c.STELLAR_FACTORY_ID,
      paymaster: Keypair.fromSecret(c.STELLAR_PAYMASTER_SECRET),
      xlmSac: nativeSac(passphrase),
      usdcIssuer,
      usdcSac: new Asset('USDC', usdcIssuer).contractId(passphrase),
      denylist: new Set(c.STELLAR_DENYLIST),
      emailGuardian: c.STELLAR_EMAIL_GUARDIAN_SECRET && c.EMAIL_PROVIDER !== 'none' ? Keypair.fromSecret(c.STELLAR_EMAIL_GUARDIAN_SECRET) : null,
      swapRouter: c.STELLAR_SWAP_ROUTER ?? SOROSWAP[name],
    }
  }
  cached = { key, net }
  return net
}

/** Tokens the app knows by name. Every Stellar Asset Contract uses 7 decimals. */
export function tokens(n: StellarDeployment) {
  return {
    XLM: { symbol: 'XLM', name: 'Stellar Lumens', contract: n.xlmSac, decimals: 7 },
    USDC: { symbol: 'USDC', name: 'USD Coin', contract: n.usdcSac, decimals: 7 },
  } as const
}
export type TokenSymbol = keyof ReturnType<typeof tokens>

export function tokenBySymbolOrContract(n: StellarDeployment, s: string) {
  const t = tokens(n)
  if (s in t) return t[s as TokenSymbol]
  return Object.values(t).find((x) => x.contract === s) ?? null
}

export const explorerTx = (n: StellarDeployment, hash: string) => `https://stellar.expert/explorer/${n.name === 'mainnet' ? 'public' : 'testnet'}/tx/${hash}`

import { btc, ensureSignedIn, evmWallet, myAddress } from './stellar'

/** The bridge's chain key to the wallet's EVM network id: every one shares the wallet's one address. */
const EVM_ID: Record<string, string> = { eth: 'ethereum', base: 'base', monad: 'monad', arb: 'arbitrum', op: 'optimism', pol: 'polygon', avax: 'avalanche', injective: 'injective' }

/**
 * Where a swap into a token on another chain lands: the wallet's own address there. Solana and Sui come from the
 * wallet; Ethereum, Base and Monad share one smart-wallet address; Bitcoin is the address the account registered.
 * 'needBtc': Bitcoin is on but no wallet exists yet. null: no own address on that chain, so the person types one.
 */
export async function ownAddressFor(chain: string, mine: { solana?: string | null; sui?: string | null; starknet?: string | null }): Promise<{ to: string; chain: string } | 'needBtc' | null> {
  const c = chain.toLowerCase()
  if (/^sol/.test(c)) return mine.solana ? { to: mine.solana, chain: 'sol' } : null
  if (c === 'sui') return mine.sui ? { to: mine.sui, chain: 'sui' } : null
  if (c === 'starknet') return mine.starknet ? { to: mine.starknet, chain: 'starknet' } : null
  if (!(c in EVM_ID) && c !== 'btc') return null
  const me = myAddress()
  if (!me) return null
  await ensureSignedIn().catch(() => {})
  if (c === 'btc') {
    const w = await btc.get(me).catch(() => null)
    if (w?.enabled && !w.address) return 'needBtc'
    return w?.address ? { to: w.address, chain: 'btc' } : null
  }
  // Only a network the wallet can really spend on: an address on a network Klyro doesn't run would strand the money.
  const h = await evmWallet.home(me).catch(() => null)
  const id = EVM_ID[c]
  const net = h?.networks.find((x) => x.id === id)
  // A balance lookup that failed on a flaky RPC doesn't change the address, so only 'is the network on' matters here.
  return h?.address && net ? { to: h.address, chain: c } : null
}

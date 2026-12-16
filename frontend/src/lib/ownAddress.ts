import { btc, ensureSignedIn, evmWallet, myAddress } from './stellar'

/**
 * Where a swap into a token on another chain lands: the wallet's own address there. Solana and Sui come from the
 * wallet; Ethereum, Base and Monad share one smart-wallet address; Bitcoin is the address the account registered.
 * 'needBtc': Bitcoin is on but no wallet exists yet. null: no own address on that chain, so the person types one.
 */
export async function ownAddressFor(chain: string, mine: { solana?: string | null; sui?: string | null }): Promise<{ to: string; chain: string } | 'needBtc' | null> {
  const c = chain.toLowerCase()
  if (/^sol/.test(c)) return mine.solana ? { to: mine.solana, chain: 'sol' } : null
  if (c === 'sui') return mine.sui ? { to: mine.sui, chain: 'sui' } : null
  if (c !== 'eth' && c !== 'base' && c !== 'monad' && c !== 'btc') return null
  const me = myAddress()
  if (!me) return null
  await ensureSignedIn().catch(() => {})
  if (c === 'btc') {
    const w = await btc.get(me).catch(() => null)
    if (w?.enabled && !w.address) return 'needBtc'
    return w?.address ? { to: w.address, chain: 'btc' } : null
  }
  const h = await evmWallet.home(me).catch(() => null)
  return h?.address ? { to: h.address, chain: c } : null
}

/**
 * Paying a plain address from someone else's wallet: what its scanner should read, and links that open it with the
 * payment filled in. Only formats the wallet makers document. An EVM token request is never put in the QR code: a
 * wallet that can't read one may take the token's own contract for the receiver, and the money is lost.
 */
import type { PayAddress, PayNetwork } from './ids'

const USDC_ISSUER = (n: PayNetwork) => n.tokens.USDC
const decimals = (network: PayNetwork, asset: string) => (asset === 'USDC' || asset === 'USDT' ? 6 : network.id === 'sui' ? 9 : 18)

/** "1.5" → integer units as a string; null when it is not a positive amount the coin can carry. */
export function baseUnits(amount: string, places: number): string | null {
  if (!/^\d+(\.\d+)?$/.test(amount)) return null
  const [w, f = ''] = amount.split('.') as [string, string?]
  if (f.length > places) return null
  const n = BigInt(w + f.padEnd(places, '0'))
  return n > 0n ? n.toString() : null
}

/** What the QR code holds: Stellar's own request (address and memo together), BIP-21 for Bitcoin, the bare address elsewhere. */
export function scanText(network: PayNetwork, asset: string, to: PayAddress): string {
  if (network.id === 'stellar' && to.deposit) {
    const q = new URLSearchParams({ destination: to.deposit.address, memo: to.deposit.memo, memo_type: 'MEMO_ID' })
    if (asset !== 'XLM') (q.set('asset_code', asset), q.set('asset_issuer', USDC_ISSUER(network) ?? ''))
    return `web+stellar:pay?${q}`
  }
  if (network.id === 'bitcoin') return `bitcoin:${to.address}`
  return to.address
}

/** The wallet that can be opened with this payment filled in. It needs an amount. */
export function walletFor(network: PayNetwork): string | null {
  if (network.chainId) return 'MetaMask'
  if (network.id === 'sui') return 'Slush'
  return null
}

export function walletLink(network: PayNetwork, asset: string, to: string, amount: string): string | null {
  const units = baseUnits(amount.trim(), decimals(network, asset))
  if (!units) return null
  const token = network.tokens[asset]
  if (network.chainId) {
    // docs.metamask.io, "Use deeplinks".
    if (token) return `https://link.metamask.io/send/${token}@${network.chainId}/transfer?address=${to}&uint256=${units}`
    // A dollar with no contract must never open as that many of the network's own coin.
    return asset === 'USDC' || asset === 'USDT' ? null : `https://link.metamask.io/send/${to}@${network.chainId}?value=${units}`
  }
  // sdk.mystenlabs.com, "Slush deep linking": the nonce marks one payment.
  if (network.id === 'sui' && token) return `https://my.slush.app/pay?${new URLSearchParams({ receiver: to, amount: units, coinType: token, nonce: crypto.randomUUID() })}`
  return null
}

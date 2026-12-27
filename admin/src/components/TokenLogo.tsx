/** Token and network logos for the console, the same files the wallet uses. */
import { useState } from 'react'
import { cx } from './ui'

/**
 * Token and network logos, bundled in /public/tokens (96px webp, from CoinGecko, 2026-12-11) so no
 * third party sees who loads them. Unknown tokens fall back to a coloured circle with the symbol.
 */
const TOKEN_FILE: Record<string, string> = {
  USDC: 'usdc', USDT: 'usdt', XLM: 'xlm', SUI: 'sui', ETH: 'eth', BTC: 'btc', SOL: 'sol', MON: 'mon',
  STRK: 'strk', BNB: 'bnb', POL: 'pol', AVAX: 'avax', TRX: 'trx', APT: 'apt', GNOT: 'gnot', INJ: 'inj',
}
const NETWORK_FILE: Record<string, string> = {
  stellar: 'xlm', sui: 'sui', ethereum: 'eth', base: 'base', monad: 'mon', solana: 'sol', starknet: 'strk',
  arbitrum: 'arbitrum', optimism: 'optimism', polygon: 'pol', avalanche: 'avax', bnb: 'bnb', tron: 'trx',
  aptos: 'apt', bitcoin: 'btc', gno: 'gnot', injective: 'inj',
}
/** A token's home network: no badge is drawn for it there (SUI on Sui). */
const HOME: Record<string, string> = { XLM: 'stellar', SUI: 'sui', ETH: 'ethereum', SOL: 'solana', MON: 'monad', STRK: 'starknet', BTC: 'bitcoin', BNB: 'bnb', POL: 'polygon', AVAX: 'avalanche', TRX: 'tron', APT: 'aptos', GNOT: 'gno', INJ: 'injective' }
/** Brand colours, for fallbacks and accents. */
export const TOKEN_COLOR: Record<string, string> = {
  USDC: '#2775ca', USDT: '#26a17b', XLM: '#1d1d1b', SUI: '#4da2ff', ETH: '#627eea', BTC: '#f7931a', SOL: '#9945ff',
  MON: '#836ef9', STRK: '#ec796b', BNB: '#f0b90b', POL: '#8247e5', AVAX: '#e84142', TRX: '#eb0029', APT: '#06f7f7', GNOT: '#111111', INJ: '#0082fa',
}

const networkKey = (n: string) => n.toLowerCase().replace(/^on /, '').replace(/ (one|pos|smart chain|c-chain)$/, '').trim()
export const hasTokenLogo = (symbol: string) => symbol.toUpperCase() in TOKEN_FILE

export function TokenLogo({ symbol, network, className }: { symbol: string; /** e.g. 'Stellar', 'sui', 'on Base' */ network?: string | null; className?: string }) {
  const sym = symbol.toUpperCase()
  const [broken, setBroken] = useState(false)
  const file = TOKEN_FILE[sym]
  const net = network ? networkKey(network) : undefined
  const badge = net && NETWORK_FILE[net] && HOME[sym] !== net ? NETWORK_FILE[net] : undefined
  return (
    <span className={cx('relative inline-grid shrink-0', className ?? 'size-8')}>
      {file && !broken ? (
        <img src={`/tokens/${file}.webp`} alt="" draggable={false} onError={() => setBroken(true)} className="size-full rounded-full object-cover" />
      ) : (
        <span className="grid size-full place-items-center rounded-full font-display text-xs font-bold text-white" style={{ background: TOKEN_COLOR[sym] ?? 'var(--k-fg, #222)' }}>
          {sym.slice(0, 4)}
        </span>
      )}
      {badge && <img src={`/tokens/${badge}.webp`} alt="" draggable={false} className="absolute -right-0.5 -bottom-0.5 size-[42%] rounded-full object-cover ring-2 ring-panel" />}
    </span>
  )
}

/** A network's own logo (Base, Arbitrum, Stellar…), or its initial when there is none bundled. */
export function NetworkLogo({ network, className }: { network: string; className?: string }) {
  const file = NETWORK_FILE[networkKey(network)]
  const [broken, setBroken] = useState(false)
  return (
    <span className={cx('inline-grid shrink-0', className ?? 'size-8')}>
      {file && !broken ? (
        <img src={`/tokens/${file}.webp`} alt="" draggable={false} onError={() => setBroken(true)} className="size-full rounded-full object-cover" />
      ) : (
        <span className="grid size-full place-items-center rounded-full bg-raise font-display text-xs font-bold text-dim">{network.charAt(0).toUpperCase()}</span>
      )}
    </span>
  )
}

/** A coin by logo and name. */
export function Coin({ symbol, network }: { symbol: string; network?: string }) {
  return (
    <span className="inline-flex items-center gap-2 font-semibold">
      <TokenLogo symbol={symbol} network={network} className="size-6" />
      {symbol}
    </span>
  )
}

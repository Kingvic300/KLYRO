import { useEffect, useState } from 'react'
import { motion } from 'motion/react'
import { Coins, RefreshCw } from 'lucide-react'
import { BalanceEye, Money } from '../../components/Privacy'
import { AnimatedNumber, Empty, PageHead, Panel, cx } from '../../components/ui'
import { short } from '../../lib/bytes'
import { usePortfolio } from '../../lib/hooks'
import { DEVNET_TOKENS, USDC_MINT, fmtSol, fmtUsd, getTokenBalances, type TokenBalance } from '../../lib/solana'
import { useStore } from '../../lib/store'

export default function Tokens() {
  const account = useStore((s) => s.account)!
  const { lamports, price } = usePortfolio(account.vault)
  const [tokens, setTokens] = useState<TokenBalance[] | null>(null)
  const [err, setErr] = useState('')
  const [spin, setSpin] = useState(0)

  useEffect(() => {
    let live = true
    getTokenBalances(account.vault)
      .then((t) => live && (setTokens(t), setErr('')))
      .catch((e) => live && setErr(e instanceof Error ? e.message : 'RPC error'))
    return () => {
      live = false
    }
  }, [account.vault, spin])

  const rows = [
    { key: 'sol', symbol: 'SOL', name: 'Solana', amount: lamports === null ? null : lamports / 1e9, mint: 'native' },
    ...(tokens ?? []).map((t) => ({ key: t.account, symbol: DEVNET_TOKENS[t.mint]?.symbol ?? short(t.mint, 4), name: DEVNET_TOKENS[t.mint]?.name ?? 'SPL token', amount: t.amount, mint: t.mint })),
  ]

  return (
    <>
      <PageHead
        title="Tokens"
        actions={
          <span className="flex gap-2"><BalanceEye className="size-10" /><button onClick={() => setSpin((n) => n + 1)} className="grid size-10 place-items-center rounded-full border border-line bg-panel text-dim hover:text-fg" aria-label="Refresh">
            <RefreshCw className="size-4" style={{ transform: `rotate(${spin * 360}deg)`, transition: 'transform 0.6s ease' }} />
          </button></span>
        }
      >
        Balances held by your vault on devnet, read straight from the chain.
      </PageHead>
      <Panel>
        {err && <p className="border-b border-line px-5 py-3 text-sm text-warn">RPC: {err}</p>}
        {rows.length === 1 && tokens?.length === 0 && lamports === 0 ? (
          <Empty icon={<Coins className="size-5" />} title="No tokens yet">
            Airdrop SOL on Overview, or get devnet USDC from faucet.circle.com.
          </Empty>
        ) : (
          <ul className="divide-y divide-line">
            {rows.map((r, i) => (
              <motion.li key={r.key} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.05 }} className="flex items-center gap-4 px-5 py-4">
                <span className={cx('grid size-11 shrink-0 place-items-center rounded-full font-display text-sm font-bold', i === 0 ? 'bg-fg text-ink' : 'bg-acid text-on-acid')}>{r.symbol.slice(0, 4)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold">{r.symbol}</span>
                  <span className="block truncate text-sm text-dim">{r.name}{r.mint !== 'native' && ` · ${short(r.mint, 4)}`}</span>
                </span>
                <span className="text-right">
                <span className="block font-display text-xl font-semibold tabular-nums"><Money dots='••••'>
                  {r.amount === null ? '—' : r.symbol === 'SOL' ? <AnimatedNumber value={r.amount * 1e9} format={(n) => fmtSol(Math.round(n))} /> : <AnimatedNumber value={r.amount} format={(n) => n.toLocaleString(undefined, { maximumFractionDigits: 4 })} />}</Money>
                </span>
                <span className="block text-sm text-dim">
                  <Money dots='•••• USDC'>{r.amount === null ? '' : r.symbol === 'SOL' ? (price ? `${fmtUsd(r.amount * price)} USDC` : '') : r.mint === USDC_MINT ? `${fmtUsd(r.amount)} USDC` : ''}</Money>
                </span>
                </span>
              </motion.li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  )
}

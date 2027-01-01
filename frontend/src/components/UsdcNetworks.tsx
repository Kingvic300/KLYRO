/** The wallet's USDC (or another coin) on each network, and the list that shows it. */
import { useEffect, useMemo, useState } from 'react'
import { Panel, Skeleton, cx } from './ui'
import { NetworkLogo, TokenLogo } from './TokenLogo'
import { useStellarState } from './StellarGate'
import { useStarknetState } from './StarknetState'
import { useSuiHome } from './SuiSend'
import { evmWallet, myAddress } from '../lib/stellar'

export interface NetworkAmount {
  network: string
  amount: number
}

/**
 * One coin in this wallet, USDC unless another is asked for, by network: Stellar, Starknet, Sui, and each EVM network the wallet is on. The total is
 * the sum of these, so it is one number that always agrees with the rows under it. Networks holding none are left out.
 */
export function useUsdcNetworks(coin = 'USDC'): { rows: NetworkAmount[] | null; total: number } {
  const st = useStellarState().state
  const sn = useStarknetState().state
  const sui = useSuiHome().home
  const me = myAddress()
  const [evm, setEvm] = useState<NetworkAmount[] | null>(null)
  useEffect(() => {
    if (!me) return
    let live = true
    const read = () =>
      evmWallet
        .config()
        .then(async (c) => {
          if (!c.enabled) return live && setEvm([])
          const h = await evmWallet.home(me)
          if (live) setEvm(h.networks.map((n) => ({ network: n.name, amount: Number(n.balances?.[coin] ?? 0) })))
        })
        .catch(() => live && setEvm((old) => old ?? []))
    read()
    const t = setInterval(read, 60_000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [me, coin])
  return useMemo(() => {
    if (!st) return { rows: null, total: 0 }
    const suiAmount = Number(sui?.balances?.[coin] ?? 0) + (sui?.earlier ?? []).reduce((a, e) => a + Number(e.balances?.[coin] ?? 0), 0)
    const all: NetworkAmount[] = [
      { network: 'Stellar', amount: Number(st.balances?.[coin] ?? 0) },
      { network: 'Starknet', amount: Number(sn?.balances?.[coin] ?? 0) },
      { network: 'Sui', amount: suiAmount },
      ...(evm ?? []),
    ]
    const rows = all.filter((r) => r.amount > 0).sort((a, b) => b.amount - a.amount)
    return { rows, total: rows.reduce((a, r) => a + r.amount, 0) }
  }, [st, sn, sui, evm, coin])
}

const usd = (n: number) => n.toLocaleString(undefined, { style: 'currency', currency: 'USD' })

/** One USDC total with where it is. */
export function UsdcByNetwork({ className }: { className?: string }) {
  const { rows, total } = useUsdcNetworks()
  return (
    <Panel label="Dollars (USDC)" className={className}>
      <div className="space-y-4 p-5">
        {rows === null ? (
          <Skeleton className="h-16" />
        ) : (
          <>
            <div className="flex items-center gap-3">
              <TokenLogo symbol="USDC" className="size-10" />
              <div className="min-w-0">
                <p className="font-display text-2xl font-semibold tabular-nums [overflow-wrap:anywhere]">{usd(total)}</p>
                <p className="text-sm text-dim">{rows.length > 1 ? `Across ${rows.length} networks` : rows.length === 1 ? `On ${rows[0].network}` : 'No USDC yet'}</p>
              </div>
            </div>
            {rows.length > 0 && (
              <ul className="divide-y divide-line rounded-2xl bg-raise/60">
                {rows.map((r) => (
                  <li key={r.network} className="flex items-center gap-3 px-3.5 py-2.5">
                    <NetworkLogo network={r.network} className="size-6" />
                    <span className="min-w-0 flex-1 truncate text-sm font-medium">{r.network}</span>
                    <span className={cx('text-sm tabular-nums')}>{usd(r.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
            {rows.length > 1 && <p className="text-xs text-dim">Send picks which of these pays, and shows you before you approve. Each payment comes from one network.</p>}
          </>
        )}
      </div>
    </Panel>
  )
}

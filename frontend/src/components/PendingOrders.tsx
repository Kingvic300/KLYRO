/**
 * Money on its way, pinned on Home until it lands: naira purchases, sends to other chains and coins coming in
 * from other chains. Each row says where it has got to and opens the page that follows it. Gone once it is done.
 */
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'
import { bridge, buy, crossChain, myAddress, receiveCrypto, short } from '../lib/stellar'
import { Spin } from './Spin'
import { TokenLogo } from './TokenLogo'

interface Row {
  id: string
  symbol: string
  network: string
  title: string
  where: string
  to: string
  at: number
}

/** Older than this, an open order is shown as needing a look rather than as moving. */
const SLOW_MS = 2 * 3600_000

export async function pendingOrders(wallet: string): Promise<Row[]> {
  const [b, x, r, c] = await Promise.allSettled([buy.list(wallet), bridge.list(wallet), receiveCrypto.list(wallet), crossChain.list(wallet)])
  const rows: Row[] = []
  if (b.status === 'fulfilled')
    for (const o of b.value.items)
      if (o.stage === 'PROCESSING' || o.stage === 'SETTLING')
        rows.push({ id: o.id, symbol: o.to.symbol, network: o.to.chainName, title: `Buying ${o.to.symbol} for ₦${Number(o.amountNgn).toLocaleString('en-NG')}`, where: o.stage === 'PROCESSING' ? 'Your naira arrived, buying now' : `On its way to ${o.to.chainName}`, to: '/app/buy', at: Date.parse(o.createdAt) })
  if (x.status === 'fulfilled')
    for (const o of x.value.items)
      if (['deposited', 'processing', 'incomplete', 'refunding'].includes(o.status))
        rows.push({ id: o.id, symbol: o.to.symbol, network: o.to.chainName, title: `${o.amount} ${o.asset} to ${o.to.chainName}`, where: o.status === 'refunding' ? 'Coming back to you' : o.status === 'incomplete' ? 'Less arrived than expected' : 'Crossing to the other network', to: '/app/cross-chain', at: Date.parse(o.createdAt) })
  if (r.status === 'fulfilled')
    for (const o of r.value.items)
      if (['deposited', 'processing', 'received', 'incomplete', 'requires_attention'].includes(o.status))
        rows.push({ id: o.id, symbol: o.from.symbol, network: o.from.chainName, title: `${o.flexible ? '' : `${o.amount} `}${o.from.symbol} ${o.payTo ? `on ${o.from.chainName} to ${short(o.payTo)}` : `from ${o.from.chainName}`}`, where: o.status === 'received' ? (o.payTo && !o.paidBack ? 'Paying them' : 'Adding it to your balance') : o.status === 'requires_attention' ? 'Klyro is checking this one' : 'Swapping to USDC', to: o.payTo ? `/app/pay?follow=${o.id}` : '/app/receive', at: Date.parse(o.createdAt) })
  if (c.status === 'fulfilled')
    for (const o of c.value.items)
      if (o.swap && ['paid', 'burned', 'attested'].includes(o.status))
        rows.push({ id: o.id, symbol: o.swap.asset, network: o.toName, title: `${o.amount} USDC to ${o.swap.asset} on ${o.toName}`, where: o.swap.state === 'swapping' ? `Swapping to ${o.swap.asset}` : o.swap.state ? 'Coming back to you' : `Moving to ${o.toName}`, to: `/app/swap?follow=${o.id}`, at: Date.parse(o.createdAt) })
  return rows.sort((a, b) => b.at - a.at)
}

export function PendingOrders() {
  const [rows, setRows] = useState<Row[]>([])
  useEffect(() => {
    const wallet = myAddress()
    if (!wallet) return
    let live = true
    const run = () => pendingOrders(wallet).then((r) => live && setRows(r), () => {})
    void run()
    const t = setInterval(() => !document.hidden && void run(), 20_000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [])
  if (!rows.length) return null
  return (
    <div>
      <p className="text-sm text-dim">On its way</p>
      <ul className="mt-2 divide-y divide-line overflow-hidden rounded-2xl bg-raise/60">
        {rows.map((r) => {
          const slow = Date.now() - r.at > SLOW_MS
          return (
            <li key={r.id}>
              <Link to={r.to} className="flex items-center gap-3 px-3.5 py-2.5 transition-colors hover:bg-raise">
                <TokenLogo symbol={r.symbol} network={r.network} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{r.title}</span>
                  <span className={slow ? 'block text-xs text-warn' : 'flex items-center gap-1.5 text-xs text-dim'}>
                    {slow ? `Taking longer than usual. ${r.where}.` : <><Spin className="size-3" /> {r.where}</>}
                  </span>
                </span>
                <ChevronRight className="size-4 text-faint" />
              </Link>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

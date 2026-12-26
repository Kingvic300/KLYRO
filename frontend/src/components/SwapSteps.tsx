/** Where a swap between networks is: its steps, and the usual wait. `BridgedOut` follows one that leaves for another chain. */
import { useEffect, useState } from 'react'
import { CheckCircle2, Circle } from 'lucide-react'
import { bridge, evmWallet, myAddress, type BridgeOrder, type EvmBurn } from '../lib/stellar'
import { bridgeWait } from '../lib/wait'
import { NotifyMe } from './NotifyMe'
import { Spin } from './Spin'
import { TokenLogo } from './TokenLogo'
import { Button, Panel } from './ui'

/** `at`: the step happening now. */
export function SwapSteps({ steps, at, wait }: { steps: string[]; at: number; wait: string }) {
  return (
    <div className="rounded-xl bg-raise/60 px-3.5 py-3">
      <ol className="space-y-2.5" aria-live="polite">
        {steps.map((t, i) => (
          <li key={t} className={i > at ? 'flex items-center gap-2 text-dim' : 'flex items-center gap-2 font-medium'}>
            {i < at ? <CheckCircle2 className="size-4 shrink-0 text-mint" /> : i === at ? <Spin className="size-4 shrink-0" /> : <Circle className="size-4 shrink-0" />} {t}
          </li>
        ))}
      </ol>
      <p className="mt-3 text-dim">Usually {wait} in all. You can leave this page.</p>
      <div className="mt-3">
        <NotifyMe />
      </div>
    </div>
  )
}

const OVER = ['success', 'refunded', 'failed', 'expired']

/** A swap into a token on another chain, after it was paid. */
export function BridgedOut({ first, onDone }: { first: BridgeOrder; onDone: () => void }) {
  const [order, setOrder] = useState(first)
  const over = OVER.includes(order.status)
  useEffect(() => {
    const wallet = myAddress()
    if (over || !wallet) return
    const t = setInterval(() => bridge.get(wallet, first.id).then((r) => setOrder(r.order), () => {}), 5_000)
    return () => clearInterval(t)
  }, [over, first.id])
  const { symbol, chainName, chain } = order.to
  return (
    <Panel label={`${order.asset} to ${symbol}`}>
      <div className="space-y-4 p-5 text-sm">
        <p className="flex items-center gap-3 font-medium">
          <TokenLogo symbol={symbol} network={chainName} className="size-9" /> {order.amount} {order.asset} to about {order.expectedOut} {symbol} on {chainName}
        </p>
        {order.status === 'success' ? (
          <p className="flex items-center gap-2 rounded-xl bg-mint/10 px-3.5 py-3 font-medium text-mint">
            <CheckCircle2 className="size-5 shrink-0" /> Your {symbol} is on {chainName}.
          </p>
        ) : order.status === 'refunding' || over ? (
          <p className="rounded-xl bg-warn/10 px-3.5 py-3 text-warn">
            {order.status === 'refunded' ? `The swap did not finish. Your ${order.asset} came back.` : order.status === 'refunding' ? `The swap did not finish. Your ${order.asset} is coming back.` : (order.error ?? 'The swap did not go through.')}
          </p>
        ) : order.status === 'incomplete' ? (
          <p className="rounded-xl bg-warn/10 px-3.5 py-3 text-warn">Less arrived at the bridge than expected. It finishes or refunds by itself.</p>
        ) : (
          <SwapSteps steps={[`${order.asset} sent`, `Swapping to ${symbol}`, `Arriving on ${chainName}`]} at={order.status === 'awaiting_deposit' ? 0 : 1} wait={bridgeWait(chain)} />
        )}
        <Button className="w-full" onClick={onDone}>
          New swap
        </Button>
      </div>
    </Panel>
  )
}

/** USDC on its way to the Klyro balance through Circle, after the swap or send on `network` was confirmed. */
export function CircleIn({ hash, symbol, network, onDone }: { hash: string; symbol: string; network: string; onDone: () => void }) {
  const [burn, setBurn] = useState<EvmBurn | null>(null)
  const over = burn?.status === 'minted' || burn?.status === 'failed'
  useEffect(() => {
    const wallet = myAddress()
    if (over || !wallet) return
    const look = () => evmWallet.burns(wallet).then((r) => setBurn(r.items.find((b) => b.burnTx === hash) ?? null), () => {})
    void look()
    const t = setInterval(look, 4_000)
    return () => clearInterval(t)
  }, [over, hash])
  return (
    <Panel label={symbol === 'USDC' ? `USDC from ${network}` : `${symbol} to USDC`}>
      <div className="space-y-4 p-5 text-sm">
        {burn?.status === 'minted' ? (
          <p className="flex items-center gap-2 rounded-xl bg-mint/10 px-3.5 py-3 font-medium text-mint">
            <CheckCircle2 className="size-5 shrink-0" /> {burn.received ?? burn.amount} USDC is in your balance.
          </p>
        ) : burn?.status === 'failed' ? (
          <p className="rounded-xl bg-warn/10 px-3.5 py-3 text-warn">{burn.note}</p>
        ) : (
          <SwapSteps steps={[symbol === 'USDC' ? `USDC sent from ${network}` : `${symbol} swapped to USDC on ${network}`, 'Circle is confirming it', 'Adding it to your balance']} at={burn?.status === 'minting' ? 2 : 1} wait="about a minute" />
        )}
        <Button className="w-full" onClick={onDone}>
          New swap
        </Button>
      </div>
    </Panel>
  )
}

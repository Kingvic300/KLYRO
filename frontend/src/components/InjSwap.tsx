/**
 * INJ into USDC in Klyro. Klyro holds no INJ for people, so this shows the account's own address on Injective: INJ sent there from
 * any wallet or exchange is swapped and lands in the balance. The page follows it; Klyro finishes it with the page closed.
 */
import { Approx } from './Money'
import { useEffect, useState } from 'react'
import { ArrowDownUp, CheckCircle2 } from 'lucide-react'
import { crossChain, myAddress, type InjectiveIn } from '../lib/stellar'
import { QrCode } from './QrCode'
import { SwapSteps } from './SwapSteps'
import { TokenLogo } from './TokenLogo'
import { CopyText, Panel, SkeletonPanel } from './ui'

const show = (n: number, places = 2) => n.toLocaleString(undefined, { maximumFractionDigits: places })

export function InjSwap({ onPick }: { onPick: () => void }) {
  const wallet = myAddress()!
  const [d, setD] = useState<InjectiveIn | null>(null)
  const [error, setError] = useState('')
  const [try_, setTry] = useState('')
  useEffect(() => {
    let live = true
    const look = () => crossChain.injective(wallet).then((r) => live && (setD(r), setError('')), (e: Error) => live && setError(e.message))
    void look()
    const t = setInterval(look, 8_000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [wallet])

  const change = (
    <button type="button" onClick={onPick} className="inline-flex items-center gap-1.5 text-sm font-medium text-dim hover:text-fg">
      <ArrowDownUp className="size-4" /> Pay with something else
    </button>
  )
  if (!d)
    return error ? (
      <Panel label="INJ to USDC">
        <div className="space-y-4 p-5">
          <p className="rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">{error}</p>
          {change}
        </div>
      </Panel>
    ) : (
      <SkeletonPanel />
    )

  const rate = Number(d.usdcPerInj ?? 0)
  const inj = Number(try_)
  const gross = Math.max(0, inj - Number(d.gasKeptInj)) * rate
  const get = gross - (gross * d.fees.bps) / 10_000 - d.fees.flatUsdc
  const enough = inj >= Number(d.minInj)
  const open = d.swaps.filter((s) => s.stage !== 'done')
  const done = d.swaps.filter((s) => s.stage === 'done').slice(0, 3)
  return (
    <div className="grid gap-5 xl:grid-cols-[1.4fr_1fr]">
      <Panel label="INJ to USDC" aside={<TokenLogo symbol="INJ" network="Injective" className="size-7" />}>
        <div className="space-y-5 p-5">
          {open.map((s) => (
            <div key={s.id} className="space-y-2">
              <p className="font-medium">{s.inj} INJ arrived</p>
              <SwapSteps steps={['INJ arrived', 'Swapping to USDC', 'Moving to your Klyro balance']} at={s.stage === 'swapping' ? 1 : 2} wait="a few minutes" />
              {s.note && <p className="rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">{s.note}</p>}
            </div>
          ))}
          <p className="text-sm text-dim">Send INJ to this address from any wallet or exchange. It becomes USDC in your Klyro balance by itself, usually in a few minutes.</p>
          <div className="flex flex-col items-center gap-4">
            <QrCode url={d.address} scanLine={false} />
            <CopyText value={d.address} display={d.address} className="max-w-full text-center text-sm [overflow-wrap:anywhere]" />
            <details className="w-full text-center text-sm text-dim">
              <summary className="cursor-pointer hover:text-fg">My wallet wants an address that starts with 0x</summary>
              <CopyText value={d.evmAddress} display={d.evmAddress} className="mt-2 max-w-full text-sm [overflow-wrap:anywhere]" />
            </details>
          </div>
          <p className="rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">
            Only send INJ, on the Injective network, and at least {d.minInj} INJ. No memo is needed. All of it is swapped, so don't send INJ you want to keep.
          </p>
          {done.map((s) => (
            <p key={s.id} className="flex items-center gap-2 text-sm">
              <CheckCircle2 className="size-4 shrink-0 text-mint" /> {s.inj} INJ became {s.usdc ? show(Number(s.usdc)) : ''} USDC in your balance.
            </p>
          ))}
          {change}
        </div>
      </Panel>
      <Panel label="What you would get">
        <div className="space-y-3 p-5 text-sm">
          <label className="block">
            <span className="text-dim">If you send</span>
            <span className="mt-1.5 flex h-12 items-center gap-2 rounded-xl border border-line bg-raise px-3.5 focus-within:border-line-strong">
              <input inputMode="decimal" value={try_} onChange={(e) => setTry(e.target.value.replace(/[^\d.]/g, ''))} placeholder="5" aria-label="Amount of INJ" className="min-w-0 flex-1 bg-transparent outline-none" />
              <span className="text-dim">INJ</span>
            </span>
          </label>
          <div className="flex justify-between gap-3">
            <span className="text-dim">You get about</span>
            <span className="font-semibold tabular-nums">{!rate ? 'No price right now' : !try_ ? '—' : !enough ? `Send at least ${d.minInj} INJ` : `${show(get)} USDC`} {enough && <Approx amount={get} symbol="USDC" className="block text-right font-normal" />}</span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-dim">Rate now</span>
            <span className="tabular-nums">{rate ? `1 INJ = ${show(rate, 4)} USDC` : '—'}</span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-dim">Klyro's fee</span>
            <span className="tabular-nums">{d.fees.bps / 100}% + {d.fees.flatUsdc} USDC</span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-dim">Network fees</span>
            <span className="tabular-nums">up to {d.gasKeptInj} INJ</span>
          </div>
          <p className="text-xs text-dim">You get the price at the moment your INJ arrives. If it is more than 2% below the market then, Klyro waits for a fair one.</p>
        </div>
      </Panel>
    </div>
  )
}

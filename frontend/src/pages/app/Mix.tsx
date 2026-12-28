/**
 * My Mix: choose how much of your money is in dollars, Bitcoin and other coins, see how far it has moved, and bring it back
 * with ordinary swaps. Every step opens Swap filled in; nothing is sent from this page. The choice is kept on this device.
 */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Check, Clock, Minus, Plus } from 'lucide-react'
import { planOf, useMixMoney, type MixMoney } from '../../components/MixMoney'
import { Money } from '../../components/Privacy'
import { SignInPrompt, StellarGate } from '../../components/StellarGate'
import { TokenLogo } from '../../components/TokenLogo'
import { toast } from '../../components/Toast'
import { Button, PageHead, Panel, SkeletonPanel, cx } from '../../components/ui'
import { ngnWhole, usd as usdFmt } from '../../lib/format'
import { COINS, dollars, forgetStep, PRESETS, savedMix, saveMix, stepOpened, stillMoving, type Mix as Shares, type Plan, type Step } from '../../lib/mix'
import { myAddress } from '../../lib/stellar'
import { useNgnRate } from '../../lib/worth'

const nameOf = (s: string) => COINS.find((c) => c.symbol === s)?.name ?? s
const same = (a: Shares, b: Shares) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort())

export default function Mix() {
  return (
    <>
      <PageHead title="My Mix">Choose how your money is split between dollars and coins. When prices move it, Klyro shows the swaps that bring it back. You approve each one.</PageHead>
      <StellarGate>
        <Inner />
      </StellarGate>
    </>
  )
}

function Inner() {
  const wallet = myAddress()!
  const money = useMixMoney()
  const [mix, setMix] = useState(() => savedMix(wallet))
  const [editing, setEditing] = useState(!mix)
  if (money.needsSignIn) return <Panel><SignInPrompt onSignIn={money.signIn} what="your mix" /></Panel>
  if (!money.data)
    return money.error ? (
      <Panel>
        <div className="space-y-4 p-5">
          <p className="text-sm text-warn">{money.error}</p>
          <Button onClick={() => void money.reload()}>Try again</Button>
        </div>
      </Panel>
    ) : (
      <SkeletonPanel />
    )
  if (editing || !mix)
    return (
      <Choose
        money={money.data}
        first={mix}
        onCancel={mix ? () => setEditing(false) : undefined}
        onSave={(m) => {
          saveMix(wallet, m)
          setMix(m)
          setEditing(false)
          toast.success('Mix saved', 'On this device.')
        }}
      />
    )
  return <Now wallet={wallet} money={money.data} mix={mix} onChange={() => setEditing(true)} reload={() => void money.reload()} onStop={() => (saveMix(wallet, null), setMix(null), setEditing(true))} />
}

/* ------------------------------------------------------------------ choosing */

/** Shares as one bar, in the order of COINS. */
function Bar({ parts, label }: { parts: { symbol: string; share: number }[]; label: string }) {
  const shown = parts.filter((p) => p.share > 0)
  return (
    <div className="flex h-3 gap-[2px] overflow-hidden rounded-full bg-raise" role="img" aria-label={`${label}: ${shown.map((p) => `${nameOf(p.symbol)} ${Math.round(p.share)}%`).join(', ')}`}>
      {shown.map((p) => <span key={p.symbol} style={{ width: `${p.share}%`, background: TONE[p.symbol] }} />)}
    </div>
  )
}
const TONE: Record<string, string> = { USDC: '#2775ca', BTC: '#f7931a', ETH: '#627eea', XLM: 'var(--k-fg)', SUI: '#4da2ff', MON: '#836ef9', INJ: '#00b2ff' }
const partsOf = (m: Shares) => COINS.map((c) => ({ symbol: c.symbol, share: c.symbol === 'USDC' ? dollars(m) : (m[c.symbol] ?? 0) }))

function Choose({ money, first, onSave, onCancel }: { money: MixMoney; first: Shares | null; onSave: (m: Shares) => void; onCancel?: () => void }) {
  const [mix, setMix] = useState<Shares>(first ?? PRESETS[1]!.mix)
  const rest = dollars(mix)
  const set = (s: string, n: number) => {
    const { [s]: _, ...others } = mix
    setMix(n > 0 ? { ...others, [s]: n } : others)
  }
  const presets = PRESETS.filter((p) => Object.keys(p.mix).every((s) => money.coins.includes(s)))
  // A coin chosen before and switched off since stays, so it can be taken out.
  const coins = COINS.filter((c) => c.symbol !== 'USDC' && (money.coins.includes(c.symbol) || mix[c.symbol]))
  return (
    <Panel label="How should your money be split?">
      <div className="space-y-6 p-5">
        <div role="radiogroup" aria-label="Ready-made mixes" className="grid gap-2 sm:grid-cols-3">
          {presets.map((p) => {
            const on = same(p.mix, mix)
            return (
              <button key={p.id} type="button" role="radio" aria-checked={on} onClick={() => setMix(p.mix)} className={cx('space-y-3 rounded-2xl border p-4 text-left', on ? 'border-acid bg-acid/10' : 'border-line hover:border-line-strong')}>
                <span className="flex items-center justify-between gap-2 font-medium">{p.name}{on && <Check className="size-4 text-acid-ink" aria-hidden />}</span>
                <Bar parts={partsOf(p.mix)} label={p.name} />
              </button>
            )
          })}
        </div>
        <ul className="divide-y divide-line">
          <li className="flex items-center gap-3 py-3">
            <TokenLogo symbol="USDC" className="size-9" />
            <span className="min-w-0 flex-1"><span className="block text-sm font-medium">Dollars</span><span className="block text-xs text-dim">Whatever is left</span></span>
            <span className="font-display text-lg font-semibold tabular-nums" aria-live="polite">{rest}%</span>
          </li>
          {coins.map((c) => {
            const n = mix[c.symbol] ?? 0
            return (
              <li key={c.symbol} className="flex items-center gap-3 py-3">
                <TokenLogo symbol={c.symbol} className="size-9" />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{c.name}</span>
                <button type="button" disabled={!n} onClick={() => set(c.symbol, n - 5)} aria-label={`Less ${c.name}`} className="grid size-11 place-items-center rounded-full border border-line hover:border-line-strong disabled:opacity-40"><Minus className="size-4" /></button>
                <span className="w-12 text-center font-display text-lg font-semibold tabular-nums">{n}%</span>
                <button type="button" disabled={rest < 5} onClick={() => set(c.symbol, n + 5)} aria-label={`More ${c.name}`} className="grid size-11 place-items-center rounded-full border border-line hover:border-line-strong disabled:opacity-40"><Plus className="size-4" /></button>
              </li>
            )
          })}
        </ul>
        <p className="text-sm text-dim">Coins go up and down, and you can lose money. This is your choice, not advice from Klyro.</p>
        <div className="flex gap-2">
          <Button variant="primary" className="h-12 flex-1" onClick={() => onSave(mix)}>Save my mix</Button>
          {onCancel && <Button className="h-12" onClick={onCancel}>Cancel</Button>}
        </div>
      </div>
    </Panel>
  )
}

/* ------------------------------------------------------------------ how it is now */

function Now({ wallet, money, mix, onChange, onStop, reload }: { wallet: string; money: MixMoney; mix: Shares; onChange: () => void; onStop: () => void; reload: () => void }) {
  const rate = useNgnRate()
  const [, redraw] = useState(0)
  const show = (n: number) => (rate ? ngnWhole(n * rate) : usdFmt(n))
  const plan = planOf(money, mix)
  const actions = (
    <div className="flex gap-2">
      <Button onClick={onChange}>Change my mix</Button>
      <Button variant="quiet" onClick={onStop}>Stop using it</Button>
    </div>
  )
  if (!plan)
    return (
      <Panel label="My mix">
        <div className="space-y-4 p-5">
          <p className="text-sm text-warn">{money.unread.length ? `Could not read your money on ${money.unread.join(' and ')}.` : 'A price is missing right now.'} Klyro needs all of it to work this out.</p>
          <div className="flex flex-wrap gap-2"><Button variant="primary" onClick={reload}>Try again</Button>{actions}</div>
        </div>
      </Panel>
    )
  const moving = money.moving.length > 0
  const maybe = !moving && stillMoving(wallet, plan.total)
  return (
    <div className="grid items-start gap-5 lg:grid-cols-2">
      <Panel label="My mix">
        <div className="space-y-5 p-5">
          <div className="space-y-2 text-xs text-dim">
            <p>Now</p>
            <Bar parts={plan.rows.map((r) => ({ symbol: r.symbol, share: r.now }))} label="Now" />
            <p className="pt-1">You chose</p>
            <Bar parts={partsOf(mix)} label="You chose" />
          </div>
          <ul className="divide-y divide-line">
            {plan.rows.map((r) => (
              <li key={r.symbol} className="flex items-center gap-3 py-3">
                <TokenLogo symbol={r.symbol} className="size-9" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{nameOf(r.symbol)}</span>
                  <span className="block text-xs text-dim"><Money>{show(r.usd)}</Money></span>
                </span>
                <span className="text-right text-sm tabular-nums"><span className="block font-semibold">{Math.round(r.now)}%</span><span className="block text-xs text-dim">of {r.want}%</span></span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-dim">Counts Stellar, Sui, Bitcoin, Base, Monad and Injective. GNOT and coins in other wallets you added are left out.</p>
          {actions}
        </div>
      </Panel>
      {moving || maybe ? (
        <Panel label="Money on its way">
          <div className="space-y-4 p-5 text-sm">
            <p className="flex items-start gap-2"><Clock className="mt-0.5 size-4 shrink-0 text-warn" /> {moving ? 'The next step shows here once this lands.' : 'You have less than when you opened the last step, so a swap may still be on its way.'}</p>
            {moving && <ul className="space-y-1 text-dim">{money.moving.map((t, i) => <li key={`${t}${i}`}>{t}</li>)}</ul>}
            {maybe && <Button onClick={() => (forgetStep(wallet), redraw((n) => n + 1))}>Nothing is on its way</Button>}
          </div>
        </Panel>
      ) : (
        <Steps plan={plan} show={show} onOpen={() => stepOpened(wallet, plan.total)} />
      )}
    </div>
  )
}

function Steps({ plan, show, onOpen }: { plan: Plan; show: (n: number) => string; onOpen: () => void }) {
  if (!plan.steps.length)
    return (
      <Panel label="Nothing to do">
        <p className="flex items-start gap-2 p-5 text-sm">
          <Check className="mt-0.5 size-4 shrink-0 text-mint" />
          {plan.total < 10 ? 'There is too little to split: the fees would take a big part of it. Add money first.' : plan.off < 5 ? 'Your money is close to your mix. A swap now would mostly go on fees.' : 'Your mix is off, but no swap can fix it now. Each one would be under $5, or your dollars are on Sui or Injective, which My Mix cannot use yet.'}
        </p>
      </Panel>
    )
  const said = (s: Step) => (s.kind === 'sell' ? `Swap ${nameOf(s.symbol)} to dollars` : s.kind === 'move' ? `Bring dollars from ${s.network} to your Klyro balance` : `Swap dollars to ${nameOf(s.symbol)}`)
  const first = plan.steps.findIndex((s) => !s.waits)
  return (
    <Panel label={plan.steps.length === 1 ? '1 swap brings it back' : `${plan.steps.length} steps bring it back`}>
      <ol className="divide-y divide-line">
        {plan.steps.map((s, i) => (
          <li key={`${s.kind}${s.symbol}${s.network}`} className="flex flex-wrap items-center gap-x-3 gap-y-3 p-5">
            <TokenLogo symbol={s.symbol} network={s.network} className="size-10" />
            <span className="min-w-0 flex-1 basis-40">
              <span className="block text-sm font-medium">{said(s)}</span>
              <span className="block text-xs text-dim"><Money>{`${s.amount} ${s.pays}, about ${show(s.usd)}`}</Money></span>
            </span>
            {s.waits ? (
              <span className="text-xs text-dim">After the steps above</span>
            ) : (
              <Link to={s.to} onClick={onOpen} className={cx('inline-flex h-11 items-center gap-1.5 rounded-full px-4 text-sm font-semibold', i === first ? 'bg-acid text-on-acid' : 'border border-line hover:border-line-strong')}>
                Open swap <ArrowRight className="size-4" />
              </Link>
            )}
          </li>
        ))}
      </ol>
      <p className="border-t border-line p-5 text-xs text-dim">Do them one at a time. Swap shows the price and every fee before you approve. Some take a few minutes to land, and Bitcoin longer.</p>
    </Panel>
  )
}

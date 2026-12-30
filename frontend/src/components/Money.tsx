/**
 * Money in naira, everywhere. `AmountField` is typed in naira and gives the coin amount that is really sent, shown under it;
 * `useMoney` and `Approx` write a coin amount in naira. The coin stays in sight, because it is what gets signed. With no
 * naira rate (offline, or a coin with no market price) they fall back to the coin.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUpDown } from 'lucide-react'
import { setState, useStore } from '../lib/store'
import { decimalsFor, nairaOf, toCoin } from '../lib/amount'
import { ngn, ngnWhole } from '../lib/format'
import { useWorth } from '../lib/worth'
import { Keypad, touchScreen } from './Keypad'
import { TokenLogo } from './TokenLogo'
import { cx } from './ui'

/** Naira for one of each coin (`USD`: a dollar). Null until known. */
export function usePer(...symbols: string[]) {
  const w = useWorth(Object.fromEntries(['USDC', 'XLM', ...symbols].filter((s) => s !== 'USD').map((s) => [s, 1])))
  return (symbol: string) => {
    if (symbol === 'USD') return w.rate
    const p = w.rows.find((r) => r.symbol === symbol)?.price
    return p && w.rate ? p * w.rate : null
  }
}

const plain = (n: number | string) => (typeof n === 'string' && n !== '' ? n.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') : String(n))
const coinText = (n: number | string, symbol: string) => (symbol === 'USD' ? `$${plain(n)}` : `${plain(n)} ${symbol}`)
/** Whole naira from ₦100 up, kobo below. */
const nairaText = (n: number) => (n >= 100 ? ngnWhole(n) : ngn(n))

/** "₦7,500 (5 USDC)", or "5 USDC" with no rate. */
export function useMoney(...symbols: string[]) {
  const per = usePer(...symbols)
  return (amount: number | string, symbol: string) => {
    const p = per(symbol)
    return p !== null && Number(amount) > 0 ? `${nairaText(Number(amount) * p)} (${coinText(amount, symbol)})` : coinText(amount, symbol)
  }
}

/** The same on two lines: naira, and the coin small under it. */
export function Money({ amount, symbol, about, className }: { amount: number | string; symbol: string; about?: boolean; className?: string }) {
  const p = usePer(symbol)(symbol)
  const coin = `${about ? 'About ' : ''}${coinText(amount, symbol)}`
  if (p === null || !(Number(amount) > 0)) return <span className={cx('tabular-nums', className)}>{coin}</span>
  return (
    <span className={cx('tabular-nums', className)}>
      {about ? 'About ' : ''}
      {nairaText(Number(amount) * p)}
      <span className="block font-sans text-xs font-normal text-dim">{coinText(amount, symbol)}</span>
    </span>
  )
}

/** "≈ ₦7,500", for beside a coin amount. Nothing with no rate. */
export function Approx({ amount, symbol, className }: { amount: number | string; symbol: string; className?: string }) {
  const p = usePer(symbol)(symbol)
  return p !== null && Number(amount) > 0 ? <span className={cx('text-xs text-dim tabular-nums', className)}>≈ {nairaText(Number(amount) * p)}</span> : null
}

interface AmountProps {
  /** The coin that is sent, or `USD`. */
  asset: string
  /** Always the coin amount. */
  value: string
  onChange: (coin: string) => void
}

function useAmount({ asset, value, onChange }: AmountProps) {
  const per = usePer(asset)(asset)
  const wants = useStore((s) => s.amountUnit) === 'NGN'
  // Typed before the rate came: that number is coins, and stays coins.
  const [asCoin, setAsCoin] = useState(false)
  const naira = wants && per !== null && !asCoin
  // What was typed, and the coin amount it gave. An amount set from outside (Max, a reset) no longer matches, and is shown converted.
  const [typed, setTyped] = useState({ text: '', coin: '' })
  const enter = (text: string) => {
    const v = text.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1')
    if (!naira) {
      if (wants && per === null) setAsCoin(true)
      return onChange(v)
    }
    const coin = toCoin(v, per, asset)
    setTyped({ text: v, coin })
    onChange(coin)
  }
  const mine = typed.text !== '' && typed.coin === value
  // Another coin: the same naira, never the old coin's number.
  const last = useRef(asset)
  useEffect(() => {
    if (last.current === asset) return
    last.current = asset
    if (!wants || asCoin || !mine) return
    const coin = per === null ? '' : toCoin(typed.text, per, asset)
    setTyped(per === null ? { text: '', coin: '' } : { text: typed.text, coin })
    onChange(coin)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset])
  const name = asset === 'USD' ? 'dollars' : asset
  const text = !naira ? value : mine ? typed.text : nairaOf(value, per)
  return {
    per,
    naira,
    name,
    text,
    enter,
    /** The other side of the amount: what is really sent, or its worth. */
    other: per === null ? '' : Number(value) > 0 ? (naira ? `= ${coinText(value, asset)}` : `≈ ${nairaText(Number(value) * per)}`) : naira && Number(text) > 0 ? 'Too small to send' : `1 ${asset === 'USD' ? 'dollar' : asset} = ${ngn(per)}`,
    flip: () => {
      setAsCoin(false)
      setState((s) => ({ ...s, amountUnit: naira ? 'asset' : 'NGN' }))
    },
  }
}

const Flip = ({ a }: { a: ReturnType<typeof useAmount> }) => (
  <button type="button" onClick={a.flip} className="flex items-center gap-1 rounded-full border border-line px-2.5 py-1 hover:text-fg">
    <ArrowUpDown className="size-3" /> Type in {a.naira ? a.name : 'naira'}
  </button>
)

/** An amount typed in naira, in a form. */
export function AmountField({ label, hint, picker, className, placeholder, readOnly, autoFocus, ...amount }: AmountProps & {
  label: string
  hint?: ReactNode
  /** Chooses the coin, inside the box. */
  picker?: ReactNode
  className?: string
  /** In the coin. */
  placeholder?: string
  readOnly?: boolean
  autoFocus?: boolean
}) {
  const { asset } = amount
  const a = useAmount(amount)
  const sign = a.naira ? '₦' : asset === 'USD' ? '$' : ''
  return (
    <div className={className}>
      <span className="micro mb-1.5 block">{label}</span>
      <span className="flex items-center rounded-xl border border-line-strong bg-ink transition-[border-color,box-shadow] focus-within:border-acid-ink focus-within:shadow-[0_0_0_4px_color-mix(in_oklab,var(--k-accent)_15%,transparent)]">
        {sign && <span className="shrink-0 pl-3.5 text-[14px] text-dim">{sign}</span>}
        <input
          inputMode="decimal"
          aria-label={`${label}, in ${a.naira ? 'naira' : a.name}`}
          value={a.text}
          readOnly={readOnly}
          autoFocus={autoFocus}
          placeholder={a.naira ? (Number(placeholder) > 0 ? nairaOf(placeholder!, a.per!) : '0') : (placeholder ?? '0.00')}
          onChange={(e) => a.enter(e.target.value)}
          className={cx('h-11 w-full min-w-0 bg-transparent text-[14px] text-fg placeholder:text-faint focus:outline-none', sign ? 'pr-3.5 pl-1.5' : 'px-3.5')}
        />
        {picker ? <span className="shrink-0 pr-2">{picker}</span> : !sign ? <span className="shrink-0 pr-3.5 font-mono text-xs text-dim">{asset}</span> : null}
      </span>
      {a.per !== null && (
        <span className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-dim">
          <span className="tabular-nums">{a.other}</span>
          {!readOnly && <Flip a={a} />}
        </span>
      )}
      {hint && <span className="mt-1.5 block text-xs text-dim">{hint}</span>}
    </div>
  )
}

/** Quick amounts in a coin, worth about ₦1,000 to ₦50,000. */
const quickCoins = (per: number | null, asset: string) => {
  const dollars = asset === 'USDC' || asset === 'USD'
  if (dollars || per === null) return dollars ? ['5', '10', '20', '50'] : []
  return [2_000, 5_000, 10_000, 50_000].map((n) => String(Number((n / per).toPrecision(1)))).filter((v, i, l) => l.indexOf(v) === i && !v.includes('e'))
}

/**
 * The amount on every Send screen, on every network: a big number in naira, quick amounts, a number pad on computers, and
 * under it the coin that is really sent.
 */
export function AmountPad({ picker, have, most, ...amount }: AmountProps & {
  /** Chooses the coin. */
  picker?: ReactNode
  /** The balance, and what Max puts in when the network fee has to stay behind. */
  have?: number | string | null
  most?: string
}) {
  const { asset, onChange } = amount
  const [touch] = useState(touchScreen)
  const a = useAmount(amount)
  const quick = a.naira ? [1000, 5000, 10000, 20000].map((n) => ({ label: `₦${n / 1000}k`, value: String(n) })) : quickCoins(a.per, asset).map((v) => ({ label: Number(v).toLocaleString(undefined, { maximumFractionDigits: 8 }), value: v }))
  const max = most ?? (have == null ? '' : String(have))
  return (
    <div className="space-y-4">
      <div className="flex items-end gap-3">
        {a.naira && <span className="mb-1 font-display text-5xl font-semibold text-dim">₦</span>}
        <input
          data-amount
          inputMode="decimal"
          aria-label={a.naira ? 'Amount in naira' : `Amount in ${asset}`}
          value={a.text}
          onChange={(e) => a.enter(e.target.value)}
          placeholder={a.naira ? '0' : '0.00'}
          className="w-full min-w-0 bg-transparent font-display text-5xl font-semibold tracking-tight placeholder:text-faint focus:outline-none"
        />
        {picker ?? (
          <span className="mb-2 flex shrink-0 items-center gap-1.5 text-sm font-medium">
            <TokenLogo symbol={asset} className="size-6" /> {asset}
          </span>
        )}
      </div>
      <Keypad pad={!touch} value={a.text} onChange={a.enter} decimals={a.naira ? 0 : a.per !== null ? decimalsFor(a.per, asset) : 6} quick={quick} />
      {a.per !== null && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-dim">
          <span className="tabular-nums">{a.other}</span>
          <Flip a={a} />
        </div>
      )}
      {have != null && (
        <p className="text-xs text-dim">
          Balance {a.per !== null && Number(have) > 0 ? `${nairaText(Number(have) * a.per)} (${+Number(have).toFixed(6)} ${asset})` : `${+Number(have).toFixed(6)} ${asset}`}
          {Number(max) > 0 && (
            <button type="button" className="ml-2 text-acid-ink" onClick={() => onChange(max)}>
              Max
            </button>
          )}
        </p>
      )}
    </div>
  )
}

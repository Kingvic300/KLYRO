import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowDownUp, ArrowRightLeft, ChevronDown, Loader2 } from 'lucide-react'
import { MainnetNotice } from '../../components/Notice'
import { Button, PageHead, Panel, Segmented, cx, ease } from '../../components/ui'
import { SWAP_TOKENS, fmtUsd, getSwapQuote, type SwapQuote } from '../../lib/solana'
import { stellarSwap, type Asset, type SwapQuoteStellar } from '../../lib/stellar'
import { StellarGate, useStellarState } from '../../components/StellarGate'
import { reviewStellar } from '../../components/StellarReview'
import { toast } from '../../components/Toast'

type Sym = (typeof SWAP_TOKENS)[number]['symbol']
const tok = (s: Sym) => SWAP_TOKENS.find((t) => t.symbol === s)!
const TONE: Record<Sym, string> = { SOL: 'bg-fg text-ink', USDC: 'bg-acid text-on-acid', USDT: 'bg-mint text-white', JUP: 'bg-[#2b9d8f] text-white', BONK: 'bg-[#f2a33a] text-white' }
const REFRESH = 15

function Coin({ s, size = 'size-8' }: { s: Sym; size?: string }) {
  return <span className={cx('grid shrink-0 place-items-center rounded-full font-display text-[10px] font-bold', size, TONE[s])}>{s.slice(0, 4)}</span>
}

function TokenPicker({ value, onChange, other }: { value: Sym; onChange: (s: Sym) => void; other: Sym }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="relative shrink-0">
      <button onClick={() => setOpen(!open)} className="flex h-12 items-center gap-2 rounded-full border border-line bg-panel py-1 pr-3 pl-1.5 font-display font-semibold text-fg shadow-[var(--k-shadow)] hover:border-line-strong" aria-expanded={open}>
        <Coin s={value} />
        {value}
        <ChevronDown className={cx('size-4 text-dim transition-transform', open && 'rotate-180')} />
      </button>
      <AnimatePresence>
        {open && (
          <>
            <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
            <motion.ul
              initial={{ opacity: 0, y: -6, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -6, scale: 0.96 }}
              transition={{ duration: 0.16, ease }}
              style={{ transformOrigin: 'top right' }}
              className="card absolute top-14 right-0 z-40 w-52 p-1.5 text-fg"
            >
              {SWAP_TOKENS.map((t) => (
                <li key={t.symbol}>
                  <button
                    disabled={t.symbol === other}
                    onClick={() => (onChange(t.symbol), setOpen(false))}
                    className={cx('flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left hover:bg-raise disabled:opacity-30', t.symbol === value && 'bg-raise')}
                  >
                    <Coin s={t.symbol} />
                    <span className="font-medium">{t.symbol}</span>
                  </button>
                </li>
              ))}
            </motion.ul>
          </>
        )}
      </AnimatePresence>
    </div>
  )
}

type Chain = 'stellar' | 'solana' | 'cross'

export default function Swap() {
  const [chain, setChain] = useState<Chain>('stellar')
  return (
    <>
      <PageHead title="Swap">Swap on each chain Klyro supports, or move tokens from one chain to another.</PageHead>
      <div className="mb-5">
        <Segmented
          value={chain}
          onChange={setChain}
          options={[
            { value: 'stellar', label: 'Stellar' },
            { value: 'solana', label: 'Solana' },
            { value: 'cross', label: 'Across chains' },
          ]}
        />
      </div>
      {chain === 'stellar' ? (
        <StellarGate>
          <StellarSwap />
        </StellarGate>
      ) : chain === 'solana' ? (
        <SolanaSwap />
      ) : (
        <Panel label="Across chains" aside={<ArrowRightLeft className="size-3.5 text-dim" />}>
          <div className="space-y-3 p-5 text-sm">
            <p className="text-dim">
              Send USDC or XLM from your Klyro account and receive USDC, USDT, ETH, SOL, SUI or STRK on Ethereum, Base, Arbitrum, Solana, Sui or Starknet. It runs through NEAR Intents, on Stellar mainnet.
            </p>
            <Link to="/app/networks" className="inline-flex h-10 items-center gap-2 rounded-full bg-fg px-4 font-medium text-ink">
              Open the bridge <ArrowRightLeft className="size-4" />
            </Link>
          </div>
        </Panel>
      )}
    </>
  )
}

const STELLAR_TONE: Record<Asset, string> = { XLM: 'bg-fg text-ink', USDC: 'bg-acid text-on-acid' }

function Side({ label, asset, value, balance, dark }: { label: string; asset: Asset; value: ReactNode; balance?: string; dark?: boolean }) {
  return (
    <div className={cx('rounded-3xl p-5 sm:p-6', dark ? 'theme-dark bg-panel text-fg' : 'bg-raise')}>
      <div className="flex items-center justify-between gap-3">
        <p className="micro">{label}</p>
        {balance !== undefined && (
          <p className="text-xs text-dim">
            Balance {balance} {asset}
          </p>
        )}
      </div>
      <div className="mt-2 flex items-center gap-3">
        {value}
        <span className="flex h-12 shrink-0 items-center gap-2 rounded-full border border-line bg-panel py-1 pr-4 pl-1.5 font-display font-semibold text-fg shadow-[var(--k-shadow)]">
          <span className={cx('grid size-8 place-items-center rounded-full font-display text-[10px] font-bold', STELLAR_TONE[asset])}>{asset}</span>
          {asset}
        </span>
      </div>
    </div>
  )
}

/** XLM ⇄ USDC from the Klyro account through Soroswap. Limits, lock and allowlist apply. */
function StellarSwap() {
  const { state, reload } = useStellarState()
  const [from, setFrom] = useState<Asset>('XLM')
  const to: Asset = from === 'XLM' ? 'USDC' : 'XLM'
  const [amount, setAmount] = useState('10')
  const [slip, setSlip] = useState(50)
  const [quote, setQuote] = useState<SwapQuoteStellar | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [sending, setSending] = useState(false)
  const [turn, setTurn] = useState(0)
  const [nonce, setNonce] = useState(0)
  const valid = /^\d{1,15}(\.\d{1,7})?$/.test(amount) && Number(amount) > 0

  useEffect(() => {
    if (!valid) return setQuote(null)
    setBusy(true)
    const t = setTimeout(() => {
      stellarSwap
        .quote(from, to, amount, slip)
        .then((q) => (setQuote(q), setErr('')))
        .catch((e: Error) => (setQuote(null), setErr(e.message)))
        .finally(() => setBusy(false))
    }, 350)
    return () => clearTimeout(t)
  }, [amount, from, to, slip, valid, nonce])
  // Prices move: refresh every 15 s.
  useEffect(() => {
    const t = setInterval(() => setNonce((n) => n + 1), 15_000)
    return () => clearInterval(t)
  }, [])

  const have = state?.balances[from]
  const over = have !== undefined && Number(amount) > Number(have)
  const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: n < 1 ? 7 : 4 })

  async function go() {
    if (!quote) return
    setSending(true)
    try {
      // A fresh quote right before signing, so the minimum reflects the current price.
      const q = await stellarSwap.quote(from, to, amount, slip)
      const sent = await reviewStellar({ type: 'swap', from, to, amount, minOut: q.minOut, deadline: q.deadline })
      if (sent) {
        toast.success('Swapped', `${amount} ${from} for at least ${q.minOut} ${to}`)
        reload()
      }
    } catch (e) {
      toast.error('Not swapped', (e as Error).message)
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="grid gap-5 xl:grid-cols-[1.4fr_1fr]">
      <Panel>
        <div className="p-5 sm:p-7">
          <Side
            label="You pay"
            asset={from}
            balance={state?.balances[from]}
            value={
              <input
                value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))}
                inputMode="decimal"
                aria-label={`Amount of ${from}`}
                className="w-full min-w-0 bg-transparent font-display text-6xl font-semibold tracking-tight focus:outline-none"
              />
            }
          />
          <div className="relative z-10 -my-4 flex justify-center">
            <motion.button
              animate={{ rotate: turn * 180 }}
              transition={{ type: 'spring', stiffness: 260, damping: 18 }}
              whileHover={{ scale: 1.08 }}
              onClick={() => (setFrom(to), setAmount(quote ? String(+Number(quote.amountOut).toFixed(4)) : amount), setTurn((n) => n + 1))}
              className="grid size-12 place-items-center rounded-full border-4 border-panel bg-acid text-on-acid"
              aria-label="Flip tokens"
            >
              <ArrowDownUp className="size-5" />
            </motion.button>
          </div>
          <Side
            dark
            label="You receive"
            asset={to}
            balance={state?.balances[to]}
            value={
              <span className={cx('min-w-0 flex-1 truncate font-display text-6xl font-semibold tracking-tight', !quote && 'text-faint')}>
                <AnimatePresence mode="popLayout">
                  <motion.span key={quote?.amountOut ?? 'none'} initial={{ y: 20, opacity: 0, filter: 'blur(6px)' }} animate={{ y: 0, opacity: 1, filter: 'blur(0px)' }} exit={{ y: -20, opacity: 0 }} className="inline-block">
                    {busy && !quote ? <Loader2 className="inline size-10 animate-spin" /> : quote ? fmt(Number(quote.amountOut)) : '0'}
                  </motion.span>
                </AnimatePresence>
              </span>
            }
          />
          {err && <p className="mt-4 rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">{err}</p>}
          {over && <p className="mt-4 rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">You have {have} {from}.</p>}
          <Button variant="primary" disabled={!quote || over || sending} onClick={go} className="mt-6 h-13 w-full text-base">
            {sending ? 'Working…' : 'Review swap'}
          </Button>
          <p className="mt-3 text-center text-xs text-dim">Your passkey signs. Your limits, lock and allowlist apply, and Klyro pays the network fee.</p>
        </div>
      </Panel>
      <Panel label={`Quote · Soroswap on Stellar ${quote?.network === 'mainnet' ? '' : 'testnet'}`}>
        <dl className="divide-y divide-line">
          {[
            ['Rate', quote ? `1 ${from} = ${fmt(quote.price)} ${to}` : '—'],
            ['Minimum received', quote ? `${quote.minOut} ${to}` : '—'],
            ['Route', `${from} → Soroswap pool → ${to}`],
            ['Network fee', 'Paid by Klyro'],
          ].map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-4 px-5 py-3.5">
              <dt className="text-dim">{k}</dt>
              <dd className="text-right font-medium">{v}</dd>
            </div>
          ))}
        </dl>
        <div className="flex items-center justify-between gap-4 border-t border-line px-5 py-3.5">
          <span className="text-dim">Slippage</span>
          <Segmented value={slip} onChange={setSlip} options={[{ value: 50, label: '0.5%' }, { value: 100, label: '1%' }, { value: 300, label: '3%' }]} />
        </div>
      </Panel>
    </div>
  )
}

/** Solana: live Jupiter quotes (mainnet data). Swapping needs a mainnet wallet. */
function SolanaSwap() {
  const [from, setFrom] = useState<Sym>('SOL')
  const [to, setTo] = useState<Sym>('USDC')
  const [amount, setAmount] = useState('1')
  const [slip, setSlip] = useState(50)
  const [quote, setQuote] = useState<SwapQuote | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [turn, setTurn] = useState(0)
  const [left, setLeft] = useState(REFRESH)
  const [nonce, setNonce] = useState(0)

  const raw = useMemo(() => {
    const n = Number(amount)
    return n > 0 ? BigInt(Math.round(n * 10 ** tok(from).decimals)) : 0n
  }, [amount, from])

  useEffect(() => {
    if (!raw || from === to) return setQuote(null)
    setBusy(true)
    const t = setTimeout(() => {
      getSwapQuote(tok(from).mint, tok(to).mint, raw, slip)
        .then((q) => (setQuote(q), setErr(''), setLeft(REFRESH)))
        .catch((e) => (setQuote(null), setErr(e instanceof Error ? e.message : 'Quote failed')))
        .finally(() => setBusy(false))
    }, 350)
    return () => clearTimeout(t)
  }, [raw, from, to, slip, nonce])

  useEffect(() => {
    if (!quote) return
    const t = setInterval(() => setLeft((n) => (n <= 1 ? (setNonce((x) => x + 1), REFRESH) : n - 1)), 1000)
    return () => clearInterval(t)
  }, [quote])

  const out = quote ? Number(quote.outAmount) / 10 ** tok(to).decimals : null
  const min = quote ? (Number(quote.outAmount) * (1 - slip / 10_000)) / 10 ** tok(to).decimals : null
  const inN = Number(amount) || 0
  const rate = out && inN ? out / inN : null
  const impact = quote ? Number(quote.priceImpactPct) * 100 : null
  const route = quote?.routePlan.map((r) => r.swapInfo.label) ?? []
  const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: n < 1 ? 6 : 4 })

  return (
    <>
      <p className="mb-3 text-sm text-dim">Live routes from Jupiter, Solana’s swap aggregator.</p>
      <MainnetNotice what="Swap quotes" />
      <div className="grid gap-5 xl:grid-cols-[1.4fr_1fr]">
        <Panel>
          <div className="p-5 sm:p-7">
            <div className="rounded-3xl bg-raise p-5 sm:p-6">
              <p className="micro">You pay</p>
              <div className="mt-2 flex items-center gap-3">
                <input
                  value={amount}
                  onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))}
                  inputMode="decimal"
                  aria-label={`Amount of ${from}`}
                  className="w-full min-w-0 bg-transparent font-display text-6xl font-semibold tracking-tight focus:outline-none"
                />
                <TokenPicker value={from} onChange={setFrom} other={to} />
              </div>
              <div className="mt-3 flex gap-1.5">
                {[0.25, 1, 5].map((v) => (
                  <button key={v} onClick={() => setAmount(String(from === 'SOL' ? v : v * 100))} className="rounded-full border border-line-strong bg-panel px-3 py-1 text-xs font-medium hover:border-fg">
                    {from === 'SOL' ? v : v * 100} {from}
                  </button>
                ))}
              </div>
            </div>

            <div className="relative z-10 -my-4 flex justify-center">
              <motion.button
                animate={{ rotate: turn * 180 }}
                transition={{ type: 'spring', stiffness: 260, damping: 18 }}
                whileHover={{ scale: 1.08 }}
                onClick={() => (setFrom(to), setTo(from), setAmount(out ? String(+out.toFixed(4)) : amount), setTurn((n) => n + 1))}
                className="grid size-12 place-items-center rounded-full border-4 border-panel bg-acid text-on-acid"
                aria-label="Flip tokens"
              >
                <ArrowDownUp className="size-5" />
              </motion.button>
            </div>

            <div className="theme-dark rounded-3xl bg-panel p-5 text-fg sm:p-6">
              <p className="micro">You receive</p>
              <div className="mt-2 flex items-center gap-3">
                <span className={cx('min-w-0 flex-1 truncate font-display text-6xl font-semibold tracking-tight', !out && 'text-faint')}>
                  <AnimatePresence mode="popLayout">
                    <motion.span key={out ?? 'none'} initial={{ y: 20, opacity: 0, filter: 'blur(6px)' }} animate={{ y: 0, opacity: 1, filter: 'blur(0px)' }} exit={{ y: -20, opacity: 0 }} className="inline-block">
                      {busy && !out ? <Loader2 className="inline size-10 animate-spin" /> : out !== null ? fmt(out) : '0'}
                    </motion.span>
                  </AnimatePresence>
                </span>
                <TokenPicker value={to} onChange={setTo} other={from} />
              </div>
              {min !== null && <p className="mt-3 text-sm text-dim">At least {fmt(min)} {to} after {slip / 100}% slippage</p>}
            </div>

            {err && <p className="mt-4 rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">{err}</p>}
            <Button variant="primary" disabled className="mt-6 h-13 w-full text-base">
              Swapping needs a mainnet wallet
            </Button>
          </div>
        </Panel>

        <div className="space-y-5">
          <Panel
            label="Quote"
            aside={
              quote && (
                <span className="flex items-center gap-2 text-xs text-dim" title="Quote refreshes automatically">
                  <svg viewBox="0 0 20 20" className="size-4 -rotate-90">
                    <circle cx="10" cy="10" r="8" fill="none" stroke="var(--k-line-strong)" strokeWidth="2.5" />
                    <circle cx="10" cy="10" r="8" fill="none" stroke="var(--k-accent-ink)" strokeWidth="2.5" strokeDasharray={50.3} strokeDashoffset={50.3 * (1 - left / REFRESH)} style={{ transition: 'stroke-dashoffset 1s linear' }} />
                  </svg>
                  {left}s
                </span>
              )
            }
          >
            <dl className="divide-y divide-line">
              {[
                ['Rate', rate ? `1 ${from} = ${fmt(rate)} ${to}` : '—'],
                ['Minimum received', min !== null ? `${fmt(min)} ${to}` : '—'],
                ['Price impact', impact !== null ? `${impact < 0.01 ? '<0.01' : impact.toFixed(2)}%` : '—'],
                ['Value', out !== null && to === 'USDC' ? `$${fmtUsd(out)}` : rate && from === 'USDC' ? `$${fmtUsd(inN)}` : '—'],
              ].map(([k, v]) => (
                <div key={k} className="flex items-center justify-between gap-4 px-5 py-3.5">
                  <dt className="text-dim">{k}</dt>
                  <dd className={cx('text-right font-medium', k === 'Price impact' && impact !== null && impact > 1 && 'text-warn')}>{v}</dd>
                </div>
              ))}
            </dl>
            <div className="flex items-center justify-between gap-4 border-t border-line px-5 py-3.5">
              <span className="text-dim">Slippage</span>
              <Segmented value={slip} onChange={setSlip} options={[{ value: 10, label: '0.1%' }, { value: 50, label: '0.5%' }, { value: 100, label: '1%' }]} />
            </div>
          </Panel>

          <Panel label="Route">
            <div className="flex flex-wrap items-center gap-2 p-5">
              {quote ? (
                <>
                  <Coin s={from} />
                  {route.map((r, i) => (
                    <motion.span key={r + i} initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} transition={{ delay: i * 0.08 }} className="flex items-center gap-2">
                      <span className="h-px w-5 bg-line-strong" />
                      <span className="rounded-full bg-raise px-3 py-1 text-sm font-medium">{r}</span>
                    </motion.span>
                  ))}
                  <span className="h-px w-5 bg-line-strong" />
                  <Coin s={to} />
                </>
              ) : (
                <p className="text-sm text-dim">Enter an amount to see how Jupiter routes it.</p>
              )}
            </div>
          </Panel>
        </div>
      </div>
    </>
  )
}

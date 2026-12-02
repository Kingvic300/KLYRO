import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowDownUp, ArrowRightLeft } from 'lucide-react'
import { Button, PageHead, Panel, Segmented, cx, Skeleton } from '../../components/ui'
import { stellarSwap, type Asset, type SwapQuoteStellar } from '../../lib/stellar'
import { StellarGate, useStellarState } from '../../components/StellarGate'
import { reviewStellar } from '../../components/StellarReview'
import { toast } from '../../components/Toast'


type Chain = 'stellar' | 'solana' | 'cross'

function SolanaSoon() {
  return (
    <Panel label="Solana">
      <p className="p-5 text-sm text-dim">Swaps on Solana are coming soon. Swap XLM and USDC on Stellar today.</p>
    </Panel>
  )
}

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
            { value: 'solana', label: 'Solana (soon)' },
            { value: 'cross', label: 'Across chains' },
          ]}
        />
      </div>
      {chain === 'stellar' ? (
        <StellarGate>
          <StellarSwap />
        </StellarGate>
      ) : chain === 'solana' ? (
        <SolanaSoon />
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
                    {busy && !quote ? <Skeleton className="inline-block h-12 w-40 align-middle" /> : quote ? fmt(Number(quote.amountOut)) : '0'}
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


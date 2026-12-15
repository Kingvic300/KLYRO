import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowDownLeft, ArrowUpRight, BadgeCheck, ChevronLeft, ChevronRight, Receipt, ShieldAlert, Zap } from 'lucide-react'
import { StellarGate, useStellarState } from '../../components/StellarGate'
import { PageHead, Panel, Skeleton, cx } from '../../components/ui'
import { CancelScreen, type Cancelling } from '../../components/CancelScreen'
import { bills, cashout, ensureSignedIn, onramp, type BillOrder, type CashoutOrder, type OnrampOrder } from '../../lib/stellar'
import { NAIRA_CHANGED, STAGE_LABEL, billStage, cashoutStage, onrampStage, progress, settled, type Stage } from '../../lib/nairaStatus'
import { BuyFlow, naira } from './BuyNaira'
import { CashOutFlow } from './CashOut'

export type Direction = 'in' | 'out'

/**
 * The naira account: one place to move between naira and dollars. Money in (a bank transfer that
 * becomes USDC) and money out (USDC paid to any Nigerian bank) are two directions of the same
 * account, with one rate strip above them and one activity list beside them.
 */
export default function NairaAccount({ dir }: { dir: Direction }) {
  return (
    <>
      <PageHead title={dir === 'in' ? 'Buy' : 'Cash out'}>
        {dir === 'in'
          ? 'Pay with naira from any Nigerian bank and get dollars or another token in your wallet. Every order shows here until the money has settled.'
          : 'Send dollars to any Nigerian bank account as naira. Every cash-out shows here until the money has settled.'}
      </PageHead>
      <StellarGate>
        <Hub dir={dir} />
      </StellarGate>
    </>
  )
}

function Hub({ dir }: { dir: Direction }) {
  const nav = useNavigate()
  return (
    <div className="space-y-5">
      <RateStrip />
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          <DirectionSwitch dir={dir} onChange={(d) => nav(d === 'in' ? '/app/buy' : '/app/cash-out', { replace: true })} />
          {dir === 'in' ? <BuyFlow /> : <CashOutFlow />}
        </div>
        <div className="min-w-0 space-y-4">
          <NairaActivity />
        </div>
      </div>
    </div>
  )
}

/** Today's prices both ways, the fees, and whether this account can take naira in yet. */
function RateStrip() {
  const { address } = useStellarState()
  const [buy, setBuy] = useState<{ rate: number | null; feeBps: number } | null>(null)
  const [sell, setSell] = useState<{ rate: number | null; feeBps: number } | null>(null)
  const [who, setWho] = useState<Awaited<ReturnType<typeof onramp.customer>>['customer'] | undefined>(undefined)
  useEffect(() => {
    onramp.options().then((o) => setBuy(o.enabled ? o : { rate: null, feeBps: 0 }), () => setBuy({ rate: null, feeBps: 0 }))
    cashout.options().then((o) => setSell(o.enabled ? o : { rate: null, feeBps: 0 }), () => setSell({ rate: null, feeBps: 0 }))
  }, [])
  useEffect(() => {
    if (address) onramp.customer(address).then((r) => setWho(r.customer), () => setWho(null))
  }, [address])

  const cell = (label: string, v: { rate: number | null; feeBps: number } | null, hint: string) => (
    <div className="min-w-0 bg-panel px-4 py-3.5 sm:px-5 sm:py-4">
      <p className="text-xs text-dim">{label}</p>
      {v === null ? (
        <Skeleton className="mt-1.5 h-6 w-28" />
      ) : (
        <p className="mt-0.5 font-display text-xl font-semibold tabular-nums">{v.rate ? naira(v.rate) : '—'}</p>
      )}
      <p className="mt-0.5 truncate text-xs text-faint">{v?.rate ? `${v.feeBps / 100}% fee, ${hint}` : hint}</p>
    </div>
  )
  return (
    <section className="card grid grid-cols-2 gap-px overflow-hidden bg-line sm:grid-cols-3">
      {cell('You buy $1 for', buy, 'naira in')}
      {cell('You sell $1 for', sell, 'naira out')}
      <div className="col-span-2 min-w-0 bg-panel px-4 py-3.5 sm:col-span-1 sm:px-5 sm:py-4">
        <p className="text-xs text-dim">Identity</p>
        {who === undefined ? (
          <Skeleton className="mt-1.5 h-6 w-32" />
        ) : who?.verified ? (
          <>
            <p className="mt-0.5 flex items-center gap-1.5 font-medium">
              <BadgeCheck className="size-4 text-mint" /> NIN verified
            </p>
            <p className="mt-0.5 truncate text-xs text-faint">{who.bankName ? `${who.bankName} ••${who.accountLast4}` : 'Ready for naira in and out'}</p>
          </>
        ) : (
          <>
            <p className="mt-0.5 flex items-center gap-1.5 font-medium">
              <ShieldAlert className="size-4 text-warn" /> Not verified
            </p>
            <p className="mt-0.5 truncate text-xs text-faint">Verify your NIN once to add naira</p>
          </>
        )}
      </div>
    </section>
  )
}

function DirectionSwitch({ dir, onChange }: { dir: Direction; onChange: (d: Direction) => void }) {
  const opt = (d: Direction, Icon: typeof ArrowDownLeft, title: string, sub: string) => {
    const on = d === dir
    return (
      <button
        role="tab"
        aria-selected={on}
        onClick={() => onChange(d)}
        className={cx('flex min-w-0 flex-col items-center gap-2 rounded-xl border p-3 text-center transition-colors sm:flex-row sm:gap-3 sm:p-3.5 sm:text-left', on ? 'border-acid bg-acid/8' : 'border-line hover:border-line-strong')}
      >
        <span className={cx('grid size-9 shrink-0 place-items-center rounded-lg', on ? 'bg-acid text-on-acid' : 'bg-raise text-dim')}>
          <Icon className="size-[18px]" strokeWidth={2} />
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-semibold whitespace-nowrap sm:text-base">{title}</span>
          <span className="hidden truncate text-xs text-dim sm:block">{sub}</span>
        </span>
      </button>
    )
  }
  return (
    <div className="grid grid-cols-3 gap-2">
      <div role="tablist" aria-label="Direction" className="col-span-2 grid grid-cols-2 gap-2">
        {opt('in', ArrowDownLeft, 'Buy', 'Pay with naira')}
        {opt('out', ArrowUpRight, 'Cash out', 'Dollars to your bank')}
      </div>
      {/* Airtime, data and bills: a third way to use naira, up here where it is seen. */}
      <Link to="/app/bills" className="flex min-w-0 flex-col items-center gap-2 rounded-xl border border-line p-3 text-center transition-colors hover:border-line-strong sm:flex-row sm:gap-3 sm:p-3.5 sm:text-left">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-warn/15 text-warn">
          <Zap className="size-[18px]" strokeWidth={2} />
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-semibold whitespace-nowrap sm:text-base">Bills</span>
          <span className="hidden truncate text-xs text-dim sm:block">Airtime, data, power</span>
        </span>
      </Link>
    </div>
  )
}

type Entry = { id: string; kind: 'in' | 'out' | 'bill'; title: string; detail: string; usdc: string; stage: Stage; at: string; error: string | null; cancel?: string }

const fromOnramp = (o: OnrampOrder): Entry => ({ id: `in-${o.id}`, kind: 'in', title: `${naira(o.amountNgn)} from your bank`, detail: 'Bank transfer', usdc: `+${+o.deliverUsdc}`, stage: onrampStage[o.status], at: o.createdAt, error: o.error })
const fromCashout = (o: CashoutOrder): Entry => ({
  id: `out-${o.id}`,
  kind: 'out',
  title: `${naira(o.amountNgn)} to ${o.bank.name} ••${o.bank.accountLast4}`,
  detail: o.bank.accountName,
  usdc: o.status === 'refunded' && o.refund ? `+${+o.refund.amount}` : `−${+o.amountUsdc}`,
  stage: cashoutStage[o.status],
  at: o.createdAt,
  error: o.error,
  cancel: o.status === 'awaiting_deposit' ? o.id : undefined,
})
const fromBill = (o: BillOrder): Entry => ({ id: `bill-${o.id}`, kind: 'bill', title: `${naira(o.amountNgn)} ${o.product}`, detail: o.customerId, usdc: `−${+o.amountUsdc}`, stage: billStage[o.status], at: o.createdAt, error: o.error })

const STAGE_TONE: Record<Stage, string> = {
  pending: 'text-warn',
  processing: 'text-warn',
  completed: 'text-mint',
  refunded: 'text-dim',
  failed: 'text-bad',
  expired: 'text-faint',
}
const when = (d: string) => new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

/** Every naira operation in one list, newest first, each with where it is on Pending → Processing → Completed. */
const PER_PAGE = 4

function NairaActivity() {
  const { address, reload } = useStellarState()
  const [items, setItems] = useState<Entry[] | null>(null)
  // Four at a time, with arrows to page through the rest.
  const [page, setPage] = useState(0)
  const [tick, setTick] = useState(0)
  const [cancelling, setCancelling] = useState<Cancelling | null>(null)
  useEffect(() => {
    const on = () => setTick((n) => n + 1)
    window.addEventListener(NAIRA_CHANGED, on)
    return () => window.removeEventListener(NAIRA_CHANGED, on)
  }, [])
  useEffect(() => {
    if (!address) return
    let live = true
    const none = { items: [] as never[] }
    Promise.all([onramp.list(address).catch(() => none), cashout.list(address, '?limit=20').catch(() => none), bills.list(address).catch(() => none)]).then(([a, b, c]) => {
      if (!live) return
      // A bill that was never paid moved no money, so it is not activity.
      const all = [...a.items.map(fromOnramp), ...b.items.map(fromCashout), ...c.items.filter((o) => o.status !== 'awaiting_payment' && o.status !== 'expired').map(fromBill)].sort((x, y) => Date.parse(y.at) - Date.parse(x.at))
      setItems((old) => {
        // Something just settled: the balance changed too.
        if (old?.some((o) => !settled(o.stage) && all.find((n) => n.id === o.id && settled(n.stage)))) reload()
        return all.slice(0, 25)
      })
    })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, tick])
  const moving = !!items?.some((o) => !settled(o.stage))
  useEffect(() => {
    if (!moving) return
    const t = setInterval(() => setTick((n) => n + 1), 10_000)
    return () => clearInterval(t)
  }, [moving])

  return (
    <Panel label="Naira activity" aside={moving ? <span className="text-xs font-medium text-warn">Updating</span> : undefined}>
      {items === null ? (
        <div className="space-y-3 p-5">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <p className="p-5 text-sm text-dim">Nothing yet. Naira you add, cash-outs and bills all show here, with where each one is until it settles.</p>
      ) : (
        <>
        <ul className="divide-y divide-line">
          {items.slice(Math.min(page, Math.ceil(items.length / PER_PAGE) - 1) * PER_PAGE).slice(0, PER_PAGE).map((o) => {
            const Icon = o.kind === 'in' ? ArrowDownLeft : o.kind === 'out' ? ArrowUpRight : Receipt
            const step = progress(o.stage)
            return (
              <li key={o.id} className="flex items-start gap-3 px-5 py-3.5">
                <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-raise text-dim">
                  <Icon className="size-4" strokeWidth={2} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="truncate text-sm font-medium">{o.title}</p>
                    <p className={cx('shrink-0 font-mono text-xs', o.usdc.startsWith('+') ? 'text-mint' : 'text-dim')}>{o.usdc} USDC</p>
                  </div>
                  <p className="mt-0.5 truncate text-xs text-dim">
                    <span className={cx('font-medium', STAGE_TONE[o.stage])}>{STAGE_LABEL[o.stage]}</span>, {when(o.at)}
                    {o.detail && `, ${o.detail}`}
                  </p>
                  {o.cancel && (
                    <button
                      className="mt-1 text-xs font-medium text-dim hover:text-bad"
                      onClick={() =>
                        setCancelling({
                          title: 'Cancel this cash-out?',
                          what: o.title,
                          note: 'Nothing has been sent yet. Once cancelled it can no longer be paid.',
                          run: async () => {
                            await ensureSignedIn()
                            await cashout.cancel(address!, o.cancel!)
                            setTick((n) => n + 1)
                          },
                        })
                      }
                    >
                      Cancel
                    </button>
                  )}
                  {step > 0 && step < 3 && (
                    <div className="mt-2 grid grid-cols-3 gap-1" aria-label={`Step ${step} of 3`}>
                      {[1, 2, 3].map((i) => (
                        <span key={i} className={cx('h-1 rounded-full', i < step ? 'bg-acid' : i === step ? 'animate-pulse bg-acid/60' : 'bg-raise')} />
                      ))}
                    </div>
                  )}
                  {o.error && <p className={cx('mt-1 text-xs', o.stage === 'failed' ? 'text-bad' : 'text-faint')}>{o.error}</p>}
                </div>
              </li>
            )
          })}
        </ul>
        <Pager page={Math.min(page, Math.ceil(items.length / PER_PAGE) - 1)} total={items.length} onPage={setPage} />
        </>
      )}
      <CancelScreen item={cancelling} onClose={() => setCancelling(null)} />
    </Panel>
  )
}

/** "5–8 of 12" between a back and a next arrow. Nothing when everything fits on one page. */
function Pager({ page, total, onPage }: { page: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.ceil(total / PER_PAGE)
  if (pages <= 1) return null
  const from = page * PER_PAGE + 1
  const to = Math.min(total, from + PER_PAGE - 1)
  const arrow = 'grid size-9 place-items-center rounded-full bg-raise transition-colors hover:bg-line disabled:opacity-40 disabled:hover:bg-raise'
  return (
    <div className="flex items-center justify-between border-t border-line px-5 py-3">
      <button type="button" onClick={() => onPage(page - 1)} disabled={page === 0} className={arrow} aria-label="Newer">
        <ChevronLeft className="size-4" />
      </button>
      <span className="text-xs text-dim tabular-nums">
        {from}–{to} of {total}
      </span>
      <button type="button" onClick={() => onPage(page + 1)} disabled={page >= pages - 1} className={arrow} aria-label="Older">
        <ChevronRight className="size-4" />
      </button>
    </div>
  )
}

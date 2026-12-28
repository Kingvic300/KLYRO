import { useEffect, useState } from 'react'
import { ArrowDownLeft, ArrowUpRight, BadgeCheck, ChevronLeft, ChevronRight, Percent, Receipt, ShieldAlert } from 'lucide-react'
import { StellarGate, useStellarState } from '../../components/StellarGate'
import { PageHead, Panel, Skeleton, cx } from '../../components/ui'
import { CancelScreen, type Cancelling } from '../../components/CancelScreen'
import { cashout, ensureSignedIn, onramp, type CashoutOrder, type OnrampOrder } from '../../lib/stellar'
import { TokenLogo } from '../../components/TokenLogo'
import { NAIRA_CHANGED, STAGE_LABEL, cashoutStage, onrampStage, progress, settled, type Stage } from '../../lib/nairaStatus'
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
  return (
    <div className="space-y-5">
      <RateStrip dir={dir} />
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          {dir === 'in' ? <BuyFlow /> : <CashOutFlow />}
        </div>
        <div className="min-w-0 space-y-4">
          <NairaActivity dir={dir} />
        </div>
      </div>
    </div>
  )
}

/** Today's prices both ways, the fees, and whether this account can take naira in yet. */
function RateStrip({ dir }: { dir: Direction }) {
  const { address } = useStellarState()
  const [buy, setBuy] = useState<{ rate: number | null; feeBps: number } | null>(null)
  const [sell, setSell] = useState<{ rate: number | null; feeBps: number } | null>(null)
  const [who, setWho] = useState<Awaited<ReturnType<typeof onramp.customer>>['customer'] | undefined>(undefined)
  useEffect(() => {
    // Only the price for this page: buying shows what a dollar costs, cashing out what it pays.
    if (dir === 'in') onramp.options().then((o) => setBuy(o.enabled ? o : { rate: null, feeBps: 0 }), () => setBuy({ rate: null, feeBps: 0 }))
    else cashout.options().then((o) => setSell(o.enabled ? o : { rate: null, feeBps: 0 }), () => setSell({ rate: null, feeBps: 0 }))
  }, [dir])
  useEffect(() => {
    if (address) onramp.customer(address).then((r) => setWho(r.customer), () => setWho(null))
  }, [address])

  const v = dir === 'in' ? buy : sell
  const verified = who?.verified
  return (
    <section className="card relative overflow-hidden p-5">
      <div aria-hidden className="pointer-events-none absolute -top-16 -right-10 size-48 rounded-full bg-acid/10 blur-3xl" />
      <div className="relative flex items-center gap-3.5">
        <TokenLogo symbol="USDC" className="size-12" />
        <div className="min-w-0">
          <p className="text-xs font-medium text-dim">{dir === 'in' ? 'You pay for 1 USDC' : 'You get for 1 USDC'}</p>
          {v === null ? (
            <Skeleton className="mt-1.5 h-8 w-36" />
          ) : (
            <p className="font-display text-3xl leading-tight font-semibold tabular-nums">{v.rate ? naira(v.rate) : '—'}</p>
          )}
        </div>
      </div>
      <div className="relative mt-4 flex flex-wrap gap-2">
        {v?.rate ? (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-raise px-3 py-1.5 text-xs font-medium text-dim">
            <Percent className="size-3.5" /> {v.feeBps / 100}% fee, {dir === 'in' ? 'naira in' : 'naira out'}
          </span>
        ) : null}
        {who === undefined ? (
          <Skeleton className="h-7 w-40 rounded-full" />
        ) : verified ? (
          <span className="inline-flex min-w-0 items-center gap-1.5 rounded-full bg-mint/10 px-3 py-1.5 text-xs font-medium text-mint">
            <BadgeCheck className="size-3.5 shrink-0" />
            <span className="truncate">NIN verified{who?.bankName ? ` · ${who.bankName} ••${who.accountLast4}` : ''}</span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-warn/10 px-3 py-1.5 text-xs font-medium text-warn">
            <ShieldAlert className="size-3.5" /> Verify your NIN once to add naira
          </span>
        )}
      </div>
    </section>
  )
}

type Entry = { id: string; kind: 'in' | 'out' | 'bill'; title: string; detail: string; usdc: string; symbol?: string; stage: Stage; at: string; error: string | null; cancel?: string }

const fromOnramp = (o: OnrampOrder): Entry => ({ id: `in-${o.id}`, kind: 'in', title: `${naira(o.amountNgn)} from your bank`, detail: 'Bank transfer', usdc: `+${+o.deliverUsdc}`, stage: onrampStage[o.status], at: o.createdAt, error: o.error })
const fromCashout = (o: CashoutOrder): Entry => ({
  id: `out-${o.id}`,
  kind: 'out',
  title: `${naira(o.amountNgn)} to ${o.bank.name} ••${o.bank.accountLast4}`,
  detail: o.status === 'converting' ? `Turning your ${o.from?.asset} into naira` : o.bank.accountName,
  usdc: o.status === 'refunded' && o.refund ? `+${+o.refund.amount}` : o.from ? `−${+o.from.amount}` : `−${+o.amountUsdc}`,
  symbol: o.from && !(o.status === 'refunded' && o.refund) ? o.from.asset : 'USDC',
  stage: cashoutStage[o.status],
  at: o.createdAt,
  error: o.error,
  cancel: o.status === 'awaiting_deposit' ? o.id : undefined,
})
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

function NairaActivity({ dir }: { dir: Direction }) {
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
    Promise.all([dir === 'in' ? onramp.list(address).catch(() => none) : Promise.resolve(none), dir === 'out' ? cashout.list(address, '?limit=20').catch(() => none) : Promise.resolve(none)]).then(([a, b]) => {
      if (!live) return
      // This page's own orders only: buys here, cash-outs there, and bills on the Bills page.
      const all = [...a.items.map(fromOnramp), ...b.items.map(fromCashout)].sort((x, y) => Date.parse(y.at) - Date.parse(x.at))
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
  }, [address, tick, dir])
  const moving = !!items?.some((o) => !settled(o.stage))
  useEffect(() => {
    if (!moving) return
    const t = setInterval(() => setTick((n) => n + 1), 10_000)
    return () => clearInterval(t)
  }, [moving])

  return (
    <Panel label={dir === 'in' ? 'Buy activity' : 'Cash-out activity'} aside={moving ? <span className="text-xs font-medium text-warn">Updating</span> : undefined}>
      {items === null ? (
        <div className="space-y-3 p-5">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <p className="p-5 text-sm text-dim">{dir === 'in' ? 'Nothing yet. Each purchase shows here, with where it is until it settles.' : 'Nothing yet. Each cash-out shows here, with where it is until it settles.'}</p>
      ) : (
        <>
        <ul className="divide-y divide-line">
          {items.slice(Math.min(page, Math.ceil(items.length / PER_PAGE) - 1) * PER_PAGE).slice(0, PER_PAGE).map((o) => {
            const Icon = o.kind === 'in' ? ArrowDownLeft : o.kind === 'out' ? ArrowUpRight : Receipt
            const step = progress(o.stage)
            return (
              <li key={o.id} className="flex items-start gap-3.5 px-5 py-4">
                <span className="relative mt-0.5 shrink-0">
                  <TokenLogo symbol={o.symbol ?? 'USDC'} className="size-10" />
                  <span
                    className={cx(
                      'absolute -right-1 -bottom-1 grid size-5 place-items-center rounded-full border-2 border-[var(--k-panel)] text-white',
                      o.kind === 'in' ? 'bg-mint' : o.kind === 'out' ? 'bg-fg' : 'bg-dim',
                    )}
                  >
                    <Icon className="size-3" strokeWidth={2.5} />
                  </span>
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="line-clamp-2 text-sm font-semibold [overflow-wrap:anywhere]">{o.title}</p>
                      <p className="mt-0.5 truncate text-xs text-dim">
                        {when(o.at)}
                        {o.detail && ` · ${o.detail}`}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className={cx('text-sm font-semibold tabular-nums', o.usdc.startsWith('+') ? 'text-mint' : 'text-fg')}>
                        {o.usdc} <span className="text-xs font-medium text-dim">{o.symbol ?? 'USDC'}</span>
                      </p>
                      <span className={cx('mt-1 inline-flex items-center gap-1 rounded-full bg-current/10 px-2 py-0.5 text-[11px] font-semibold', STAGE_TONE[o.stage])}>
                        <span className="size-1.5 rounded-full bg-current" />
                        {STAGE_LABEL[o.stage]}
                      </span>
                    </div>
                  </div>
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

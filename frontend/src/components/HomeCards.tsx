/**
 * Small Home cards that each show up only when they have something to say: requests waiting for
 * you, bills due, this month's money in and out and the home-screen install prompt.
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { motion } from 'motion/react'
import { BellRing, ChevronLeft, ChevronRight, Download, PiggyBank, Receipt, Share, Lightbulb, TrendingUp, X } from 'lucide-react'
import { reviewStellar } from './StellarReview'
import { usePrivate } from './StellarGate'
import { toast } from './Toast'
import { Button, Panel, Skeleton, cx } from './ui'
import { nameFor } from '../lib/payees'
import { setState, useStore, type Biller } from '../lib/store'
import { daysUntil, usePeopleExtras } from '../lib/peopleExtras'
import { short, stellar, type MonthKind } from '../lib/stellar'
import { useNgnRate } from '../lib/worth'
import { DISMISSED, PAID_ONCE, canPrompt, installed, isIos, onInstallChange, promptInstall } from '../lib/install'
import { Avatar, Naira } from './Pro'
import { ngnWhole } from '../lib/format'

const naira = ngnWhole

/* ------------------------------------------------------------------ requests for you */

/** "Tolu asked for ₦5,000 · Pay / Decline": requests other Klyro wallets sent to this one. */
export function AsksForYou() {
  const asks = usePrivate((a) => stellar.asksIncoming(a))
  const rate = useNgnRate()
  const address = useStore((s) => s.stellar?.address)
  const [busy, setBusy] = useState<string | null>(null)
  const items = asks.data?.items ?? []
  useEffect(() => {
    const t = setInterval(() => asks.reload(), 30_000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  if (!items.length || !address) return null
  return (
    <Panel className="lg:col-span-3" label={`Asked of you, ${items.length}`} aside={<BellRing className="size-3.5 text-dim" />}>
      <ul className="divide-y divide-line">
        {items.map((r) => {
          const who = r.fromName ? `@${r.fromName}` : (nameFor(r.from) ?? short(r.from))
          const ngn = r.asset === 'USDC' && rate ? ` (${naira(Number(r.amount) * rate)})` : ''
          return (
            <motion.li key={r.id} layout initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
              <Avatar seed={r.from} name={who} />
              <span className="min-w-0 flex-1 basis-48">
                <span className="block text-sm">
                  <span className="font-semibold">{who}</span> asked for{' '}
                  <span className="font-semibold">
                    {+r.amount} {r.asset}
                  </span>
                  <span className="text-dim">{ngn}</span>
                </span>
                {r.memo && <span className="block truncate text-xs text-dim">{r.memo}</span>}
              </span>
              <span className="ml-auto flex gap-2">
                <Button
                  variant="quiet"
                  disabled={busy === r.id}
                  onClick={async () => {
                    setBusy(r.id)
                    try {
                      await stellar.declineAsk(address, r.id)
                      toast.info('Declined', `${who} will see that you said no.`)
                      await asks.reload()
                    } catch (e) {
                      toast.error('Could not decline', (e as Error).message)
                    } finally {
                      setBusy(null)
                    }
                  }}
                >
                  Decline
                </Button>
                <Button
                  variant="primary"
                  disabled={busy === r.id}
                  onClick={async () => {
                    setBusy(r.id)
                    try {
                      const sent = await reviewStellar({ type: 'transfer', asset: r.asset, to: r.from, amount: r.amount }, { requestId: r.id })
                      if (sent) toast.success(`Paid ${who}`, `${+r.amount} ${r.asset}`)
                      await asks.reload()
                    } finally {
                      setBusy(null)
                    }
                  }}
                >
                  Pay
                </Button>
              </span>
            </motion.li>
          )
        })}
      </ul>
    </Panel>
  )
}

/* ------------------------------------------------------------------ bills due */

const DAY = 86_400_000

/** When a saved bill is due, if it has a reminder: TV 3 days before its 30 days run out, the rest on their day of the month. */
export function dueOf(b: Biller, now = Date.now()): { at: number; label: string } | null {
  if (!b.remindDay) return null
  if (b.category === 'tv') {
    if (!b.lastPaidAt) return { at: now, label: 'Renew now' }
    const ends = b.lastPaidAt + 30 * DAY
    if (now < ends - 3 * DAY) return null
    const days = Math.ceil((ends - now) / DAY)
    return { at: ends, label: days > 0 ? `Runs out in ${days} day${days === 1 ? '' : 's'}` : 'Has run out' }
  }
  const d = new Date(now)
  const day = Math.min(b.remindDay, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())
  const thisMonth = new Date(d.getFullYear(), d.getMonth(), day).getTime()
  if (now < thisMonth - DAY) return null // shown from the day before
  if (b.lastPaidAt && b.lastPaidAt >= thisMonth - 3 * DAY) return null // already paid around that date
  return { at: thisMonth, label: now < thisMonth ? 'Due tomorrow' : 'Due today' }
}

export function BillReminders() {
  const billers = useStore((s) => s.billers)
  const nav = useNavigate()
  const [now] = useState(() => Date.now())
  const due = billers.map((b) => ({ b, d: dueOf(b, now) })).filter((x): x is { b: Biller; d: { at: number; label: string } } => !!x.d)
  if (!due.length) return null
  return (
    <Panel className="lg:col-span-3" label="Bills due" aside={<Receipt className="size-3.5 text-dim" />}>
      <ul className="divide-y divide-line">
        {due.map(({ b, d }) => (
          <li key={b.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3">
            <span className="min-w-0 flex-1 basis-48">
              <span className="block text-sm font-medium">{b.label}</span>
              <span className="block text-xs text-dim">
                {b.productName}, {b.customerId}, {d.label}
              </span>
            </span>
            <span className="ml-auto flex items-center gap-3">
              <button onClick={() => setState((s) => ({ ...s, billers: s.billers.map((x) => (x.id === b.id ? { ...x, lastPaidAt: now } : x)) }))} className="text-xs text-dim hover:text-fg">
                Paid already
              </button>
              <Button variant="primary" onClick={() => nav(`/app/bills?biller=${b.id}`)}>
                Pay {naira(b.amountNgn)}
              </Button>
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  )
}

/* ------------------------------------------------------------------ this month */

const KINDS: { k: MonthKind; label: string; tone: string }[] = [
  { k: 'people', label: 'People', tone: 'bg-acid' },
  { k: 'airtime', label: 'Airtime and data', tone: 'bg-[#4da2ff]' },
  { k: 'bills', label: 'Bills', tone: 'bg-[#ec796b]' },
  { k: 'cashout', label: 'Cash out', tone: 'bg-mint' },
  { k: 'other', label: 'Other', tone: 'bg-line-strong' },
]

/**
 * "December: ₦84k in, ₦61k out", with where the money went, month by month. Sits inside the
 * balance card on Home; `compact` drops the footnote for tight spaces.
 */
export function MonthSummary({ className }: { className?: string }) {
  const [offset, setOffset] = useState(0)
  const [first] = useState(() => {
    const d = new Date()
    return { y: d.getUTCFullYear(), m: d.getUTCMonth() }
  })
  const d = new Date(Date.UTC(first.y, first.m - offset, 1))
  const month = d.toISOString().slice(0, 7)
  const sum = usePrivate((a) => stellar.month(a, month), [month])
  const rate = useNgnRate()
  const money = (usd: number) => (rate ? naira(usd * rate) : `$${usd.toFixed(2)}`)
  const s = sum.data
  const name = d.toLocaleDateString(undefined, { month: 'long', year: offset > 10 ? 'numeric' : undefined, timeZone: 'UTC' })
  return (
    <div className={className}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-dim">{offset === 0 ? 'This month' : name}</p>
        <span className="flex items-center gap-1">
          <button onClick={() => setOffset(offset + 1)} disabled={offset >= 11} className="grid size-7 place-items-center rounded-full text-dim hover:bg-raise hover:text-fg disabled:opacity-30" aria-label="Previous month">
            <ChevronLeft className="size-4" />
          </button>
          <button onClick={() => setOffset(offset - 1)} disabled={offset === 0} className="grid size-7 place-items-center rounded-full text-dim hover:bg-raise hover:text-fg disabled:opacity-30" aria-label="Next month">
            <ChevronRight className="size-4" />
          </button>
        </span>
      </div>
      {sum.needsSignIn ? (
        <button onClick={sum.signIn} className="mt-2 text-sm text-dim underline underline-offset-2">
          Confirm it's you to see your month
        </button>
      ) : !s ? (
        <Skeleton className="mt-3 h-24" />
      ) : (
        <>
          <div className="mt-2 grid grid-cols-2 gap-3">
            <Link to="/app/history?filter=in" className="rounded-2xl bg-raise/60 px-3.5 py-3 transition-colors hover:bg-raise">
              <p className="text-xs text-dim">Money in</p>
              <p className="mt-0.5 font-display text-[clamp(1rem,5.4vw,1.25rem)] font-semibold text-mint tabular-nums [overflow-wrap:anywhere]">{rate ? <Naira n={s.inUsd * rate} /> : money(s.inUsd)}</p>
            </Link>
            <Link to="/app/history?filter=out" className="rounded-2xl bg-raise/60 px-3.5 py-3 transition-colors hover:bg-raise">
              <p className="text-xs text-dim">Money out</p>
              <p className="mt-0.5 font-display text-[clamp(1rem,5.4vw,1.25rem)] font-semibold tabular-nums [overflow-wrap:anywhere]">{rate ? <Naira n={s.outUsd * rate} /> : money(s.outUsd)}</p>
            </Link>
          </div>
          {/* Each kind once: its name, count and amount, with a bar for its share of the month's money out. */}
          <ul className="mt-4 space-y-2.5 text-sm">
            {KINDS.filter(({ k }) => s.out[k].count).map(({ k, label, tone }) => (
              <li key={k}>
                <div className="flex items-center gap-2">
                  <span className="flex-1 truncate text-dim">
                    {label} <span className="text-xs text-faint">· {s.out[k].count}</span>
                  </span>
                  <span className="font-medium tabular-nums">{rate ? <Naira n={s.out[k].usd * rate} /> : money(s.out[k].usd)}</span>
                </div>
                <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-raise">
                  <motion.span className={cx('block h-full rounded-full', tone)} initial={{ width: 0 }} animate={{ width: `${s.outUsd ? (s.out[k].usd / s.outUsd) * 100 : 0}%` }} transition={{ duration: 0.6 }} />
                </span>
              </li>
            ))}
            {!s.outUsd && <li className="text-dim">Nothing sent {offset === 0 ? 'this month' : `in ${name}`}.</li>}
          </ul>
          {offset === 0 && <Budget spent={s.outUsd} money={money} />}
          <Link to="/app/spending" className="mt-3 flex w-fit items-center gap-1 text-sm font-medium text-dim hover:text-fg">
            Where your money went <ChevronRight className="size-3.5" />
          </Link>
        </>
      )}
    </div>
  )
}

/**
 * This month's money out against a budget you set. Kept on this device; nothing is blocked, it only
 * shows where you are. Bills and cash-outs count, as they do in the month's money out.
 */
function Budget({ spent, money }: { spent: number; money: (usd: number) => string }) {
  const budget = useStore((st) => st.monthlyBudgetUsd)
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const save = () => {
    const v = Number(text.replace(/[$,\s]/g, ''))
    setState((st) => ({ ...st, monthlyBudgetUsd: v > 0 ? Math.round(v * 100) / 100 : null }))
    setEditing(false)
  }
  if (editing)
    return (
      <form
        className="mt-4 flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <label className="sr-only" htmlFor="budget">
          Monthly budget in dollars
        </label>
        <span className="text-sm text-dim">$</span>
        <input id="budget" autoFocus inputMode="decimal" placeholder="e.g. 200" value={text} onChange={(e) => setText(e.target.value)} className="h-9 w-28 rounded-lg border border-line bg-ink px-2 font-mono text-sm" />
        <Button type="submit" variant="primary" className="h-9 px-4">
          Save
        </Button>
        <Button type="button" className="h-9 px-3" onClick={() => setEditing(false)}>
          Cancel
        </Button>
      </form>
    )
  if (!budget)
    return (
      <button onClick={() => (setText(''), setEditing(true))} className="mt-4 text-sm text-dim underline underline-offset-2 hover:text-fg">
        Set a monthly budget
      </button>
    )
  const used = spent / budget
  const left = budget - spent
  return (
    <div className="mt-4">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="text-dim">
          Budget: {money(spent)} of {money(budget)}
        </span>
        <span className="flex items-center gap-3">
          <span className={cx('font-medium tabular-nums', used > 1 ? 'text-bad' : used >= 0.8 ? 'text-warn' : 'text-mint')}>{left >= 0 ? `${money(left)} left` : `${money(-left)} over`}</span>
          <button onClick={() => (setText(String(budget)), setEditing(true))} className="text-xs text-dim underline underline-offset-2 hover:text-fg">
            Change
          </button>
          <button onClick={() => setState((st) => ({ ...st, monthlyBudgetUsd: null }))} className="text-xs text-dim underline underline-offset-2 hover:text-fg">
            Remove
          </button>
        </span>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-raise" role="progressbar" aria-label="Budget used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(used * 100))}>
        <motion.span className={cx('block h-full rounded-full', used > 1 ? 'bg-bad' : used >= 0.8 ? 'bg-warn' : 'bg-mint')} initial={{ width: 0 }} animate={{ width: `${Math.min(100, used * 100)}%` }} transition={{ duration: 0.6 }} />
      </div>
    </div>
  )
}

/** Saved people with a birthday in the next week: a nudge to send something. Birthdays are kept on this device. */
export function BirthdayCard() {
  const extras = usePeopleExtras()
  const contacts = useStore((st) => st.contacts)
  const soon = contacts
    .filter((c) => c.chain === 'stellar' && extras[c.address]?.birthday)
    .map((c) => ({ c, d: daysUntil(extras[c.address]!.birthday!) }))
    .filter((x) => x.d <= 7)
    .sort((a, b) => a.d - b.d)
  if (!soon.length) return null
  return (
    <Panel className="lg:col-span-3" label="Birthdays">
      <ul className="divide-y divide-line">
        {soon.map(({ c, d }) => (
          <li key={c.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
            <span>
              <span className="font-medium">{c.name}</span> <span className="text-dim">{d === 0 ? 'has a birthday today' : d === 1 ? 'has a birthday tomorrow' : `has a birthday in ${d} days`}</span>
            </span>
            <Link to={`/app/pay?to=${encodeURIComponent(c.address)}`} className="shrink-0 rounded-full bg-raise px-3 py-1.5 text-xs font-medium hover:bg-line">
              Send a gift
            </Link>
          </li>
        ))}
      </ul>
    </Panel>
  )
}

/** The month summary on its own card, for pages without the balance card. */
export function MonthCard() {
  return (
    <Panel className="lg:col-span-2" label="This month">
      <MonthSummary className="p-5" />
    </Panel>
  )
}

/* ------------------------------------------------------------------ install */

/** After the first payment: "Add Klyro to your home screen". */
export function InstallCard() {
  const can = useSyncExternalStore(onInstallChange, canPrompt)
  const [gone, setGone] = useState(() => localStorage.getItem(DISMISSED) === '1' || localStorage.getItem(PAID_ONCE) !== '1' || installed())
  const ios = isIos()
  if (gone || (!can && !ios)) return null
  const dismiss = () => (localStorage.setItem(DISMISSED, '1'), setGone(true))
  return (
    <Panel className="lg:col-span-3">
      <div className="flex flex-wrap items-center gap-4 p-5">
        <img src="/logo/logo-icon-192.png" alt="" className="size-12 rounded-2xl" />
        <span className="min-w-[12rem] flex-1 basis-48">
          <span className="block font-semibold">Add Klyro to your home screen</span>
          <span className="block text-sm text-dim">
            {ios ? (
              <>
                Tap <Share className="inline size-3.5 align-[-2px]" /> Share in Safari, then "Add to Home Screen".
              </>
            ) : (
              'Opens like an app. Press and hold the icon for Pay, Scan and Receive.'
            )}
          </span>
        </span>
        {!ios && (
          <Button variant="primary" onClick={async () => (await promptInstall()) && dismiss()}>
            <Download className="size-4" /> Add to home screen
          </Button>
        )}
        <button onClick={dismiss} className="grid size-8 place-items-center rounded-full text-dim hover:bg-raise hover:text-fg" aria-label="Not now">
          <X className="size-4" />
        </button>
      </div>
    </Panel>
  )
}

/* ------------------------------------------------------------------ insights */

interface Insight {
  id: string
  tone: 'good' | 'warn'
  text: string
  to?: string
  cta?: string
}

const SEEN_INSIGHTS = 'klyro.insights.dismissed'
const monthKey = (offset = 0) => {
  const d = new Date()
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - offset, 1)).toISOString().slice(0, 7)
}

/**
 * One or two things worth knowing, worked out from what the wallet already has: spending running
 * well ahead of last month. Shows nothing when there is nothing to say.
 */
export function InsightsCard() {
  const rate = useNgnRate()
  const now = useSum(monthKey())
  const last = useSum(monthKey(1))
  const [dismissed, setDismissed] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(SEEN_INSIGHTS) ?? '[]')
    } catch {
      return []
    }
  })
  const list: Insight[] = []

  const day = new Date().getUTCDate()
  const daysInMonth = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 0)).getUTCDate()
  if (now && last && last.outUsd > 1 && day >= 5) {
    const money = (u: number) => (rate ? naira(u * rate) : `$${u.toFixed(0)}`)
    if (now.outUsd > last.outUsd)
      list.push({ id: `spend-over-${monthKey()}`, tone: 'warn', text: `You've spent ${money(now.outUsd)} this month, more than all of last month (${money(last.outUsd)}).`, to: '/app/history?filter=out', cta: 'See payments' })
    else {
      const pace = (now.outUsd / day) * daysInMonth
      const more = Math.round((pace / last.outUsd - 1) * 100)
      if (more >= 30) list.push({ id: `spend-pace-${monthKey()}`, tone: 'warn', text: `Spending is on pace to be ${more}% higher than last month.`, to: '/app/history?filter=out', cta: 'See payments' })
    }
  }

  const shown = list.filter((i) => !dismissed.includes(i.id)).slice(0, 3)
  if (!shown.length) return null
  const dismiss = (id: string) => {
    const next = [...dismissed, id].slice(-50)
    localStorage.setItem(SEEN_INSIGHTS, JSON.stringify(next))
    setDismissed(next)
  }
  return (
    <Panel className="lg:col-span-3" label="Worth knowing" aside={<Lightbulb className="size-3.5 text-dim" />}>
      <ul className="divide-y divide-line">
        {shown.map((i) => (
          <motion.li key={i.id} layout initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="flex items-center gap-3 px-5 py-3.5">
            <span className={cx('grid size-9 shrink-0 place-items-center rounded-full', i.tone === 'good' ? 'bg-mint/15 text-mint' : 'bg-warn/15 text-warn')}>
              {i.tone === 'good' ? <PiggyBank className="size-4" /> : <TrendingUp className="size-4" />}
            </span>
            <span className="min-w-0 flex-1 text-sm">{i.text}</span>
            {i.to && (
              <Link to={i.to} className="hidden shrink-0 text-xs font-medium text-dim hover:text-fg sm:block">
                {i.cta}
              </Link>
            )}
            <button onClick={() => dismiss(i.id)} className="grid size-7 shrink-0 place-items-center rounded-full text-faint hover:bg-raise hover:text-fg" aria-label="Dismiss">
              <X className="size-3.5" />
            </button>
          </motion.li>
        ))}
      </ul>
    </Panel>
  )
}

/** One month's totals, or null while loading or signed out (insights then stay quiet). */
function useSum(month: string) {
  return usePrivate((a) => stellar.month(a, month), [month]).data
}

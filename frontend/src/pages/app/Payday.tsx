/**
 * Payday: the last payment that came in, shared out the way its owner set. Drag the bar to choose how much waits for the
 * bank. Shares for people are sent by capped keys the owner approved; the bank share moves only with a cash-out.
 */
import { Busy } from '../../components/Spin'
import { AmountField } from '../../components/Money'
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ArrowUpFromLine, Landmark, Plus, UserRound, Wallet } from 'lucide-react'
import { CancelScreen, type Cancelling } from '../../components/CancelScreen'
import { Modal } from '../../components/Modal'
import { Money } from '../../components/Privacy'
import { SignInPrompt, StellarGate, usePrivate } from '../../components/StellarGate'
import { reviewStellar } from '../../components/StellarReview'
import { toast } from '../../components/Toast'
import { NetworkLogo, TokenLogo } from '../../components/TokenLogo'
import { Button, Field, PageHead, SkeletonPanel, ago, cx } from '../../components/ui'
import { usePayee } from '../../lib/automation'
import { ngnWhole, token } from '../../lib/format'
import { useStore } from '../../lib/store'
import { cashout, cashoutFeeOf, ensureSignedIn, newStellarSessionKey, short, stellar, type Payday, type PaydayPayment } from '../../lib/stellar'
import { successSound } from '../../lib/successSound'

const day = (iso: string) => new Date(iso).toLocaleDateString('en-NG', { day: 'numeric', month: 'short' })
/** Whole dollars stay whole; anything else shows its cents. */
const usdc = (v: string | number) => (Number.isInteger(Number(v)) ? token(Number(v)) : Number(v).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))

/** Each person keeps one shade everywhere on the page. */
const SHADES = ['bg-dim text-panel', 'bg-faint text-panel', 'bg-line-strong text-fg']
const shade = (i: number) => SHADES[i % SHADES.length]!

export default function PaydayPage() {
  return (
    <>
      <PageHead title="Payday">
        Decide once where each payment goes. People get their share by itself, up to a limit your account enforces. The share for your bank waits in your wallet until you approve a cash-out.
      </PageHead>
      <StellarGate>
        <Inner />
      </StellarGate>
    </>
  )
}

function Inner() {
  const address = useStore((s) => s.stellar!.address)
  const q = usePrivate((a) => stellar.payday(a))
  const { reload } = q
  const [cash, setCash] = useState<Awaited<ReturnType<typeof cashout.options>> | null>(null)
  const [adding, setAdding] = useState(false)
  const [cancelling, setCancelling] = useState<Cancelling | null>(null)
  useEffect(() => {
    cashout.options().then(setCash, () => {})
  }, [])
  // Watching for money: a payment shows up here by itself.
  useEffect(() => {
    const t = setInterval(() => !document.hidden && void reload(), 15_000)
    return () => clearInterval(t)
  }, [reload])
  // A payment that lands while the page is open gets the chime.
  const newest = q.data?.payments[0]?.tx
  const seen = useRef<string | undefined | null>(null)
  useEffect(() => {
    if (!q.data) return
    if (seen.current !== null && newest && newest !== seen.current) successSound()
    seen.current = newest
  }, [newest, q.data])

  if (q.needsSignIn) return <SignInPrompt onSignIn={q.signIn} what="your payday" />
  if (!q.data) return <SkeletonPanel rows={4} />
  const d = q.data
  const active = !!d.bank || d.people.length > 0
  return (
    <div className="space-y-5" data-no-motion>
      <Latest d={d} cash={cash} />
      {d.arriving.map((a) => (
        <Arriving key={a.id} a={a} />
      ))}
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <Plan
          key={`${d.bank?.percent ?? 0}`}
          d={d}
          onSaved={reload}
          onAdd={() => setAdding(true)}
          onCancel={setCancelling}
          onCancelAll={
            active
              ? () =>
                  setCancelling({
                    title: 'Cancel your payday split?',
                    what: 'Payday split',
                    note: 'Every share stops now and Klyro deletes the keys that send them. New payments stay whole in your wallet. Money already sent is not affected.',
                    run: async () => {
                      await stellar.cancelPayday(address)
                      reload()
                    },
                  })
              : null
          }
        />
        <Past payments={d.payments.slice(1)} />
      </div>
      <AnimatePresence>{adding && <AddPerson room={100 - (d.bank?.percent ?? 0) - d.people.reduce((n, p) => n + (p.percent ?? 0), 0)} onClose={() => setAdding(false)} onDone={() => (setAdding(false), reload())} />}</AnimatePresence>
      <CancelScreen item={cancelling} onClose={() => setCancelling(null)} />
    </div>
  )
}

/* ------------------------------------------------------------------ the latest payment */

interface Slice {
  key: string
  name: string
  amount: number
  className: string
  note?: string
}

/** How one payment was shared, in the order the bar shows it. */
function slices(p: PaydayPayment, d: Payday): Slice[] {
  const people = p.parts
    .filter((x) => x.status !== 'failed')
    .map((x) => ({ key: x.ruleId, name: x.name ?? short(x.to), amount: Number(x.amount), className: shade(Math.max(0, d.people.findIndex((r) => r.id === x.ruleId))), note: x.status === 'sent' ? 'Sent' : 'Sending' }))
  return [
    { key: 'keep', name: 'Yours to keep', amount: Number(p.keep), className: 'bg-acid text-on-acid' },
    ...people,
    { key: 'bank', name: 'For your bank', amount: Number(p.bank), className: 'bg-fg text-ink' },
  ].filter((s) => s.amount > 0)
}

function Latest({ d, cash }: { d: Payday; cash: { enabled: boolean; rate: number | null; feeBps: number; feeMinUsdc?: number } | null }) {
  const still = useReducedMotion()
  const p = d.payments[0]
  const rate = cash?.rate ?? null
  // Naira that the ready dollars buy once Klyro's cash-out fee is taken, rounded down to a whole ₦100.
  const naira = rate ? Math.floor((Math.min(Number(d.ready) / (1 + cash!.feeBps / 10_000), Number(d.ready) - cashoutFeeOf(0, cash!)) * rate) / 100) * 100 : null
  const canCash = !!cash?.enabled && naira !== null && naira >= 100
  if (!p)
    return (
      <section className="theme-dark rounded-hero bg-panel p-6 text-fg sm:p-9">
        <h2 className="max-w-lg font-display text-3xl font-semibold tracking-tight sm:text-4xl">Your next payment shows up here.</h2>
        <p className="mt-3 max-w-md text-dim">Set your split below, then share your pay link. People can pay it in SOL, BTC, USDT and more, and it arrives as USDC.</p>
        <Link to="/app/id" className="mt-6 inline-flex h-12 items-center rounded-full bg-acid px-6 font-semibold text-on-acid">
          Get your pay link
        </Link>
      </section>
    )
  const parts = slices(p, d)
  return (
    <section className="theme-dark overflow-hidden rounded-hero bg-panel p-5 text-fg sm:p-8">
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-6">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-dim">
            <TokenLogo symbol={p.source?.symbol ?? 'USDC'} network={p.source?.network ?? 'Stellar'} className="size-6" />
            <span className="truncate">
              {p.source ? `Paid in ${p.source.symbol}` : p.fromName ?? (p.from ? `From ${short(p.from)}` : 'Paid to you')}, {ago(new Date(p.at).getTime())}
            </span>
          </p>
          <motion.p key={p.tx} initial={still ? false : { opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} transition={{ type: 'spring', stiffness: 220, damping: 18 }} className="mt-2 origin-left font-display text-6xl font-bold tracking-[-0.045em] tabular-nums sm:text-8xl">
            <Money>{usdc(p.amount)}</Money>
          </motion.p>
          <p className="mt-1 text-dim">
            USDC{rate ? <Money>, about {ngnWhole(Number(p.amount) * rate)}</Money> : ''}
          </p>
        </div>
        {(d.bank || Number(d.ready) > 0) && (
          <div className="w-full sm:w-auto sm:max-w-xs">
            {canCash ? (
              <Link to={`/app/cash-out?ngn=${naira}`} className="flex h-14 items-center justify-center gap-2.5 rounded-full bg-acid px-4 font-semibold whitespace-nowrap text-on-acid sm:px-7 sm:text-lg transition-transform active:scale-[0.97]">
                <ArrowUpFromLine className="size-5" />
                <span>
                  Send <Money dots="₦•••">{ngnWhole(naira!)}</Money> to my bank
                </span>
              </Link>
            ) : (
              <p className="text-dim">{cash && !cash.enabled ? 'Cash-outs are off right now. The money stays in your wallet.' : 'Nothing is waiting for your bank.'}</p>
            )}
            {canCash && <p className="mt-2 text-center text-sm text-dim">You choose the bank and approve it next.</p>}
          </div>
        )}
      </div>
      <Bar key={p.tx} parts={parts} className="mt-7 h-20 sm:h-28" />
      <ul className="mt-5 grid gap-x-8 gap-y-3 sm:grid-cols-2 2xl:grid-cols-4">
        {parts.map((s) => (
          <li key={s.key} className="flex items-center gap-3">
            <span aria-hidden className={cx('size-3.5 shrink-0 rounded-[5px]', s.className)} />
            <span className="min-w-0 flex-1 truncate">
              {s.name}
              {s.note && <span className="text-dim">, {s.note.toLowerCase()}</span>}
            </span>
            <span className="font-medium tabular-nums">
              <Money>{usdc(s.amount)}</Money>
            </span>
          </li>
        ))}
      </ul>
      {p.parts.some((x) => x.status === 'failed') && (
        <p className="mt-4 text-sm text-warn">
          {p.parts
            .filter((x) => x.status === 'failed')
            .map((x) => `${x.name ?? short(x.to)} was not paid: ${x.error ?? 'the payment was refused'}.`)
            .join(' ')}{' '}
          That share is still yours.
        </p>
      )}
    </section>
  )
}

/** One payment as one bar. It fills from the left, then the shares part. */
function Bar({ parts, className }: { parts: Slice[]; className?: string }) {
  const still = useReducedMotion()
  const total = parts.reduce((n, s) => n + s.amount, 0) || 1
  return (
    <motion.div aria-hidden initial={still ? false : { clipPath: 'inset(0 100% 0 0 round 16px)' }} animate={{ clipPath: 'inset(0 0% 0 0 round 16px)' }} transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1] }} className={cx('flex', className)}>
      {parts.map((s, i) => (
        <motion.span
          key={s.key}
          initial={still ? false : { marginLeft: 0 }}
          animate={{ marginLeft: i ? 5 : 0 }}
          transition={{ delay: still ? 0 : 0.65, type: 'spring', stiffness: 260, damping: 16 }}
          style={{ flexGrow: s.amount / total, flexBasis: 0 }}
          className={cx('min-w-1.5 rounded-md first:rounded-l-tile last:rounded-r-tile', s.className)}
        />
      ))}
    </motion.div>
  )
}

/** Another coin on its way in: paid, being changed, then yours. */
function Arriving({ a }: { a: Payday['arriving'][number] }) {
  const at = a.status === 'received' ? 2 : 1
  const steps: { label: string; icon: ReactNode }[] = [
    { label: 'Paid', icon: <TokenLogo symbol={a.symbol} network={a.network} className="size-8" /> },
    { label: 'Changing to USDC', icon: <TokenLogo symbol="USDC" className="size-8" /> },
    { label: 'Yours', icon: <NetworkLogo network="Stellar" className="size-8" /> },
  ]
  return (
    <section className="card p-5" aria-label={`${a.symbol} on its way`}>
      <p className="font-display text-lg font-semibold tracking-tight">
        About <Money>{usdc(a.expected)}</Money> USDC is on its way
      </p>
      <ol className="mt-4 flex items-start">
        {steps.map((s, i) => (
          <li key={s.label} aria-current={i === at ? 'step' : undefined} className={cx('relative flex flex-1 flex-col items-center gap-2 text-center text-sm', i > at ? 'text-faint' : 'text-fg')}>
            {i > 0 && <span aria-hidden className={cx('absolute top-4 right-1/2 left-[-50%] mx-6 h-1 -translate-y-1/2 rounded-full', i <= at ? 'bg-acid' : 'bg-raise', i === at && 'animate-pulse')} />}
            <span className={cx('relative', i > at && 'opacity-40')}>{s.icon}</span>
            {s.label}
          </li>
        ))}
      </ol>
    </section>
  )
}

/* ------------------------------------------------------------------ the split */

function Plan({ d, onSaved, onAdd, onCancel, onCancelAll }: { d: Payday; onSaved: () => void; onAdd: () => void; onCancel: (c: Cancelling) => void; onCancelAll: (() => void) | null }) {
  const address = useStore((s) => s.stellar!.address)
  const people = d.people.reduce((n, p) => n + (p.percent ?? 0), 0)
  const saved = d.bank?.percent ?? 0
  const fresh = !d.bank && !d.people.length
  const max = Math.floor(100 - people)
  const [bank, setBank] = useState(fresh ? 30 : saved)
  const [busy, setBusy] = useState(false)
  const bar = useRef<HTMLDivElement>(null)
  const keep = 100 - people - bank
  const set = (v: number) => setBank(Math.min(max, Math.max(0, Math.round(v))))
  const drag = (e: PointerEvent) => {
    const r = bar.current!.getBoundingClientRect()
    set(((r.right - e.clientX) / r.width) * 100)
  }
  const key = (e: KeyboardEvent) => {
    const by = { ArrowLeft: 1, ArrowUp: 1, ArrowRight: -1, ArrowDown: -1, PageUp: 10, PageDown: -10 }[e.key]
    if (by) set(bank + by)
    else if (e.key === 'Home') set(0)
    else if (e.key === 'End') set(max)
    else return
    e.preventDefault()
  }
  const save = async () => {
    setBusy(true)
    try {
      await ensureSignedIn()
      await stellar.setPayday(address, bank)
      toast.success('Split saved', bank ? `${bank}% of each payment waits for your bank.` : 'Nothing is set aside for your bank.')
      onSaved()
    } catch (e) {
      toast.error('Split not saved', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="card p-5 sm:p-7">
      <h2 className="font-display text-2xl font-semibold tracking-tight">Each payment, shared like this</h2>
      <p className="mt-1 text-dim">Drag the handle to change how much waits for your bank.</p>

      <div ref={bar} className="relative mt-6 flex h-24 touch-pan-y select-none sm:h-28">
        <span style={{ width: `${keep}%` }} className="grid min-w-0 place-content-center overflow-hidden rounded-l-tile rounded-r-md bg-acid text-center text-on-acid">
          {keep >= 14 && <Percent n={keep} label="Keep" />}
        </span>
        {d.people.map((p, i) => (
          <span key={p.id} style={{ width: `${p.percent}%` }} className={cx('ml-1 grid min-w-0 place-content-center overflow-hidden rounded-md text-center', shade(i))}>
            {(p.percent ?? 0) >= 12 && <Percent n={p.percent!} label={p.label ?? short(p.to)} />}
          </span>
        ))}
        <span style={{ width: `${bank}%` }} className="ml-1 grid min-w-0 place-content-center overflow-hidden rounded-l-md rounded-r-tile bg-fg text-center text-ink">
          {bank >= 14 && <Percent n={bank} label="Bank" />}
        </span>
        <button
          type="button"
          role="slider"
          aria-label="Share for your bank"
          aria-valuemin={0}
          aria-valuemax={max}
          aria-valuenow={bank}
          aria-valuetext={`${bank}%`}
          onPointerDown={(e) => (e.currentTarget.setPointerCapture(e.pointerId), drag(e))}
          onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && drag(e)}
          onKeyDown={key}
          style={{ right: `${bank}%` }}
          className="absolute -inset-y-2 grid w-11 translate-x-1/2 cursor-ew-resize touch-none place-items-center"
        >
          <span className="h-full w-3.5 rounded-full border-[3px] border-fg bg-panel shadow-[var(--k-shadow-3)]" />
        </button>
      </div>

      <ul className="mt-6 divide-y divide-line">
        <PlanRow icon={<Wallet />} swatch="bg-acid text-on-acid" name="Yours to keep" note="Stays in your wallet" percent={keep} />
        {d.people.map((p, i) => (
          <PlanRow
            key={p.id}
            icon={<UserRound />}
            swatch={shade(i)}
            name={p.label ?? short(p.to)}
            note={p.lastError || `Sent by itself until ${day(p.endsAt)}`}
            bad={!!p.lastError}
            percent={p.percent ?? 0}
            onCancel={() =>
              onCancel({
                title: `Stop sending to ${p.label ?? short(p.to)}?`,
                what: `${p.percent}% to ${p.label ?? short(p.to)}`,
                note: 'It stops now. You then approve removing its key from your account.',
                run: async () => {
                  await stellar.stopAutomation(address, p.id)
                  await reviewStellar({ type: 'revoke_session', sessionKey: p.sessionKey })
                  onSaved()
                },
              })
            }
          />
        ))}
        <PlanRow icon={<Landmark />} swatch="bg-fg text-ink" name="For your bank" note="Waits until you approve a cash-out" percent={bank} />
      </ul>

      <div className="mt-5 flex flex-wrap gap-2">
        {(fresh || bank !== saved) && (
          <Button variant="primary" className="h-12 px-6" disabled={busy} why={fresh && !bank && 'Drag the handle to set a share for your bank first.'} onClick={save}>
            {busy ? <Busy>Saving…</Busy> : 'Save split'}
          </Button>
        )}
        <Button className="h-12" why={bank !== saved ? 'Save your split first.' : keep < 1 && 'Every part of the payment is taken. Lower your bank share first.'} onClick={onAdd}>
          <Plus className="size-4" /> Add a person
        </Button>
        {onCancelAll && (
          <Button variant="quiet" className="h-12" onClick={onCancelAll}>
            Cancel split
          </Button>
        )}
      </div>
      <p className="mt-4 text-sm text-dim">Only payments from other people are split. Swaps, refunds and dollars you buy stay whole.</p>
    </section>
  )
}

const Percent = ({ n, label }: { n: number; label: string }) => (
  <>
    <span className="font-display text-lg font-bold tracking-tight tabular-nums sm:text-3xl">{Math.round(n * 100) / 100}%</span>
    <span className="truncate px-1 text-xs sm:px-2 sm:text-sm">{label}</span>
  </>
)

function PlanRow({ icon, swatch, name, note, percent, bad, onCancel }: { icon: ReactNode; swatch: string; name: string; note: string; percent: number; bad?: boolean; onCancel?: () => void }) {
  return (
    <li className="flex items-center gap-3 py-3">
      <span className={cx('grid size-10 shrink-0 place-items-center rounded-xl [&_svg]:size-5', swatch)}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{name}</span>
        <span className={cx('block text-sm', bad ? 'text-bad' : 'text-dim')}>{note}</span>
      </span>
      {onCancel && (
        <Button variant="quiet" className="h-10 px-3" onClick={onCancel} aria-label={`Stop sending to ${name}`}>
          Stop
        </Button>
      )}
      <span className="w-14 text-right font-display text-lg font-semibold tabular-nums">{Math.round(percent * 100) / 100}%</span>
    </li>
  )
}

function AddPerson({ room, onClose, onDone }: { room: number; onClose: () => void; onDone: () => void }) {
  const address = useStore((s) => s.stellar!.address)
  const [to, setTo] = useState('')
  const [label, setLabel] = useState('')
  const [percent, setPercent] = useState(Math.min(20, Math.floor(room)))
  const [limit, setLimit] = useState('')
  const [busy, setBusy] = useState(false)
  const { payee, error } = usePayee(to)
  const okLimit = /^\d{1,15}(\.\d{1,7})?$/.test(limit) && Number(limit) > 0
  const why = !payee ? 'Enter who gets this share.' : !okLimit ? 'Enter the most they can be sent.' : null
  const go = async () => {
    if (!payee) return
    const k = newStellarSessionKey()
    const name = label.trim() || payee.name || short(payee.address)
    setBusy(true)
    try {
      const ok = await reviewStellar({ type: 'create_session', sessionKey: k.publicKey, asset: 'USDC', limit, expiresAt: Math.floor(Date.now() / 1000) + 30 * 86_400 - 60, recipient: payee.address, label: `Payday: ${name}` })
      if (!ok) return
      await ensureSignedIn()
      await stellar.createAutomation(address, { kind: 'split_incoming', percent, to: payee.address, asset: 'USDC', label: name.slice(0, 60), sessionSecret: k.secret })
      toast.success('Share added', `${name} gets ${percent}% of each payment.`)
      onDone()
    } catch (e) {
      toast.error('Share not added', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="Add a person" sub="They get a share of each payment you receive." icon={<UserRound />} onClose={onClose}>
      <div className="space-y-4 px-6 pt-2 pb-5">
        <Field
          label="Who"
          placeholder="Klyro ID, phone or Stellar address"
          autoCapitalize="none"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          hint={error ? <span className="text-bad">{error}</span> : payee ? `Sends to ${payee.name ? `${payee.name}, ` : ''}${short(payee.address)}` : undefined}
        />
        <Field label="Name" placeholder="Mum" maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} />
        <label className="block">
          <span className="flex items-baseline justify-between">
            <span className="micro">Share of each payment</span>
            <span className="font-display text-2xl font-semibold tabular-nums">{percent}%</span>
          </span>
          <input type="range" min={1} max={Math.max(1, Math.floor(room))} value={percent} onChange={(e) => setPercent(Number(e.target.value))} className="mt-2 h-11 w-full accent-[var(--k-accent)]" />
        </label>
        <AmountField label="Never more than, in 30 days" asset="USDC" placeholder="200" value={limit} onChange={setLimit} />
        <p className="text-sm text-dim">Your account enforces this limit and pays nobody else with it. The share ends after 30 days unless you add it again. Each one it sends costs a small network fee, added to your next payment.</p>
        <Button variant="primary" className="h-12 w-full" disabled={busy} why={why} onClick={go}>
          {busy ? <Busy>Adding…</Busy> : 'Review and approve'}
        </Button>
      </div>
    </Modal>
  )
}

/* ------------------------------------------------------------------ earlier payments */

function Past({ payments }: { payments: PaydayPayment[] }) {
  if (!payments.length) return null
  return (
    <section className="card p-5 sm:p-7">
      <h2 className="font-display text-2xl font-semibold tracking-tight">Before that</h2>
      <ul className="mt-3 divide-y divide-line">
        {payments.map((p) => {
          const sent = p.parts.filter((x) => x.status !== 'failed').reduce((n, x) => n + Number(x.amount), 0)
          return (
            <li key={p.tx} className="flex items-center gap-3 py-3">
              <TokenLogo symbol={p.source?.symbol ?? 'USDC'} network={p.source?.network} className="size-9" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{p.source ? `Paid in ${p.source.symbol}` : p.fromName ?? (p.from ? short(p.from) : 'Paid to you')}</span>
                <span className="block text-sm text-dim">
                  {day(p.at)}
                  {sent > 0 && <Money>, {usdc(sent)} shared</Money>}
                </span>
              </span>
              <span className="font-display text-lg font-semibold tabular-nums">
                <Money>{usdc(p.amount)}</Money>
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

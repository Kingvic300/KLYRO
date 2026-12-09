import { useEffect, useState } from 'react'
import { CalendarClock, Pause } from 'lucide-react'
import { reviewStellar } from '../../components/StellarReview'
import { SignInPrompt, StellarGate, usePrivate } from '../../components/StellarGate'
import { Button, Empty, Field, PageHead, Panel, until } from '../../components/ui'
import { toast } from '../../components/Toast'
import { useStore } from '../../lib/store'
import { ensureSignedIn, isStellarAddress, looksLikePhone, looksLikeUsername, myAddress, newStellarSessionKey, phones, prettyPhone, short, stellar, usernames, type Asset } from '../../lib/stellar'
import { findContact } from '../../lib/payees'
import { AssetPicker } from '../../components/AssetPicker'

const EVERY = [
  { label: 'Daily', secs: 86_400 },
  { label: 'Weekly', secs: 7 * 86_400 },
  { label: 'Every 2 weeks', secs: 14 * 86_400 },
]

/** "1.5" × 3 → "4.5", exactly: amounts are 7-decimal fixed point, never floats. */
const SCALE = 10_000_000n
function times(amount: string, n: number): string | null {
  const m = /^(\d*)(?:\.(\d{0,7}))?$/.exec(amount.trim())
  if (!m || (!m[1] && !m[2])) return null
  const u = BigInt((m[1] || '0') + (m[2] ?? '').padEnd(7, '0')) * BigInt(n)
  const frac = (u % SCALE).toString().padStart(7, '0').replace(/0+$/, '')
  return `${u / SCALE}${frac ? `.${frac}` : ''}`
}

/** The first payment runs a minute after scheduling; the key stops a minute before the end. */
const FIRST_IN = 60
const END_EARLY = 60
/** Payments that fall inside the key's life: every one of them must fit in its limit. */
const paymentsIn = (days: number, every: number) => Math.max(1, Math.ceil((days * 86_400 - END_EARLY - FIRST_IN) / every))

/** Who to pay: a Stellar address, a saved recipient, an @username or a phone number on Klyro. */
async function resolvePayee(text: string): Promise<{ address: string; name: string | null }> {
  const t = text.trim()
  if (isStellarAddress(t)) return { address: t, name: null }
  const c = findContact(t)
  if (c && isStellarAddress(c.address)) return { address: c.address, name: c.name }
  if (looksLikePhone(t)) {
    const w = await phones.lookup(myAddress()!, t).catch(() => null)
    if (!w) throw new Error(`${prettyPhone(t)} is not on Klyro yet.`)
    return { address: w.address, name: w.name ? `@${w.name}` : prettyPhone(t) }
  }
  if (looksLikeUsername(t)) {
    const u = await usernames.resolve(t).catch(() => null)
    if (!u) throw new Error(`No Klyro user or saved recipient called ${t}.`)
    return { address: u.address, name: `@${u.name}` }
  }
  throw new Error('Enter a Stellar address, an @username, a phone number or a saved recipient.')
}

export default function RecurringPage() {
  return (
    <>
      <PageHead title="Automations">
        Payments that run by themselves: rent, savings, allowances, subscriptions. Each one runs with its own session key that the contract fixes to one recipient and one total, so it can never pay anyone else or more than you approved.
      </PageHead>
      <StellarGate>
        <Inner />
      </StellarGate>
    </>
  )
}

function Inner() {
  const address = useStore((s) => s.stellar!.address)
  const list = usePrivate((a) => stellar.recurring(a))
  const [to, setTo] = useState('')
  const [label, setLabel] = useState('')
  const [amount, setAmount] = useState('')
  const [asset, setAsset] = useState<Asset>('USDC')
  const [every, setEvery] = useState(EVERY[1].secs)
  const [days, setDays] = useState('30')
  const [payee, setPayee] = useState<{ address: string; name: string | null } | null>(null)
  const [payeeError, setPayeeError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const runs = paymentsIn(Number(days) || 1, every)
  const total = Number(amount) > 0 ? times(amount, runs) : null
  // Look the recipient up as it is typed, quietly; the button shows who it will pay.
  useEffect(() => {
    setPayee(null)
    setPayeeError(null)
    const t = to.trim()
    if (!t) return
    let live = true
    const timer = setTimeout(() => resolvePayee(t).then((p) => live && setPayee(p), (e: Error) => live && setPayeeError(e.message)), 400)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [to])

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Panel label="New schedule" aside={<CalendarClock className="size-3.5 text-dim" />}>
        <div className="space-y-4 p-5">
          <Field
            label="Pay"
            placeholder="@username, phone, saved recipient or G…"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            hint={payeeError ? <span className="text-bad">{payeeError}</span> : payee ? `Pays ${payee.name ? `${payee.name} · ` : ''}${short(payee.address)}` : undefined}
          />
          <Field label="Name" placeholder="Rent, Netflix, allowance" value={label} onChange={(e) => setLabel(e.target.value)} />
          <div className="grid grid-cols-[1fr_auto] items-end gap-2">
            <Field label="Amount each time" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} />
            <AssetPicker value={asset} onChange={setAsset} className="mb-1 h-10 px-4" />
          </div>
          <div className="flex flex-wrap gap-2">
            {EVERY.map((e) => (
              <button key={e.secs} onClick={() => setEvery(e.secs)} className={`rounded-full border px-3 py-1.5 text-sm ${every === e.secs ? 'border-acid bg-acid/15 text-acid-ink' : 'border-line text-dim'}`}>
                {e.label}
              </button>
            ))}
          </div>
          <Field label="For how many days (max 30)" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} />
          <p className="text-xs text-dim">
            {runs} payment{runs === 1 ? '' : 's'}, at most {total ?? '0'} {asset} in total. After {days} days the key expires; schedule it again to continue.
          </p>
          <Button
            variant="primary"
            className="w-full"
            disabled={busy || !payee || !total || !(Number(days) >= 1 && Number(days) <= 30)}
            onClick={async () => {
              if (!payee || !total) return
              const k = newStellarSessionKey()
              const now = Math.floor(Date.now() / 1000)
              setBusy(true)
              try {
                const ok = await reviewStellar({
                  type: 'create_session',
                  sessionKey: k.publicKey,
                  asset,
                  limit: total,
                  expiresAt: now + Number(days) * 86_400 - END_EARLY,
                  recipient: payee.address,
                  label: label || payee.name || 'Recurring payment',
                })
                if (!ok) return
                await ensureSignedIn()
                await stellar.schedule(address, { to: payee.address, asset, amount, everySecs: every, firstAt: now + FIRST_IN, label: label || payee.name || undefined, sessionSecret: k.secret })
                toast.success('Scheduled', `First payment in about a minute, then ${EVERY.find((e) => e.secs === every)?.label.toLowerCase()}.`)
                setTo('')
                setAmount('')
                setLabel('')
                list.reload()
              } catch (e) {
                toast.error('Not scheduled', (e as Error).message)
              } finally {
                setBusy(false)
              }
            }}
          >
            {busy ? 'Scheduling…' : 'Review and schedule'}
          </Button>
        </div>
      </Panel>
      <Panel label="Schedules">
        {list.needsSignIn ? (
          <SignInPrompt onSignIn={list.signIn} what="your schedules" />
        ) : !list.data?.items.length ? (
          <Empty icon={<CalendarClock className="size-5" />} title="Nothing scheduled">
            Pay rent, savings or allowances on a schedule. Set one up with the form on this page.
          </Empty>
        ) : (
          <ul className="divide-y divide-line">
            {list.data.items.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 px-5 py-3">
                <div className="min-w-0 text-sm">
                  <p>
                    {r.label ?? short(r.to)} · {r.amount} {r.asset}
                  </p>
                  <p className="text-xs text-dim">
                    {r.active ? `Next ${until(new Date(r.nextAt).getTime())} · ${r.runs} paid` : `Stopped · ${r.runs} paid`}
                    {r.lastError && <span className="text-bad"> · {r.lastError}</span>}
                  </p>
                </div>
                {r.active && (
                  <Button
                    variant="danger"
                    className="h-8 px-3 text-xs"
                    onClick={async () => {
                      await stellar.stopRecurring(address, r.id)
                      await reviewStellar({ type: 'revoke_session', sessionKey: r.sessionKey })
                      list.reload()
                    }}
                  >
                    <Pause className="size-3.5" /> Stop
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  )
}

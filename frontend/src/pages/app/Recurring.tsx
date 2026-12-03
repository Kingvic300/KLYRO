import { useState } from 'react'
import { CalendarClock, Pause } from 'lucide-react'
import { reviewStellar } from '../../components/StellarReview'
import { SignInPrompt, StellarGate, usePrivate } from '../../components/StellarGate'
import { Button, Empty, Field, PageHead, Panel, until } from '../../components/ui'
import { toast } from '../../components/Toast'
import { useStore } from '../../lib/store'
import { ensureSignedIn, isStellarAddress, newStellarSessionKey, short, stellar, type Asset } from '../../lib/stellar'

const EVERY = [
  { label: 'Daily', secs: 86_400 },
  { label: 'Weekly', secs: 7 * 86_400 },
  { label: 'Every 2 weeks', secs: 14 * 86_400 },
]

export default function RecurringPage() {
  return (
    <>
      <PageHead title="Recurring payments">
        Scheduled transfers and subscriptions. Each one runs with its own session key that the contract fixes to one recipient and one total, so it can never pay anyone else or more than you approved.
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
  const runs = Math.max(1, Math.floor((Number(days) * 86_400) / every))
  const total = (Number(amount) || 0) * runs

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Panel label="New schedule" aside={<CalendarClock className="size-3.5 text-dim" />}>
        <div className="space-y-4 p-5">
          <Field label="Pay" placeholder="G… or C…" value={to} onChange={(e) => setTo(e.target.value)} hint={to && !isStellarAddress(to.trim()) ? 'Not a valid Stellar address.' : undefined} />
          <Field label="Name" placeholder="Rent, Netflix, allowance" value={label} onChange={(e) => setLabel(e.target.value)} />
          <div className="grid grid-cols-[1fr_auto] items-end gap-2">
            <Field label="Amount each time" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} />
            <button onClick={() => setAsset(asset === 'USDC' ? 'XLM' : 'USDC')} className="mb-1 h-10 rounded-full border border-line px-4 font-mono text-sm">
              {asset}
            </button>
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
            {runs} payment{runs === 1 ? '' : 's'}, at most {total.toLocaleString()} {asset} in total. After {days} days the key expires; schedule it again to continue.
          </p>
          <Button
            variant="primary"
            className="w-full"
            disabled={!isStellarAddress(to.trim()) || !(Number(amount) > 0) || !(Number(days) >= 1 && Number(days) <= 30)}
            onClick={async () => {
              const k = newStellarSessionKey()
              const ok = await reviewStellar({
                type: 'create_session',
                sessionKey: k.publicKey,
                asset,
                limit: String(total),
                expiresAt: Math.floor(Date.now() / 1000) + Number(days) * 86_400 - 60,
                recipient: to.trim(),
                label: label || 'Recurring payment',
              })
              if (!ok) return
              try {
                await ensureSignedIn()
                await stellar.schedule(address, { to: to.trim(), asset, amount, everySecs: every, label: label || undefined, sessionSecret: k.secret })
                toast.success('Scheduled', `First payment in about a minute, then ${EVERY.find((e) => e.secs === every)?.label.toLowerCase()}.`)
                setTo('')
                setAmount('')
                setLabel('')
                list.reload()
              } catch (e) {
                toast.error('Not scheduled', (e as Error).message)
              }
            }}
          >
            Review and schedule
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

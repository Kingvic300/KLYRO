/** Automations page: scheduled payments and rules. */
import { Busy } from '../../components/Spin'
import { AmountField, useMoney } from '../../components/Money'
import { useState } from 'react'
import { CalendarClock, Pause } from 'lucide-react'
import { reviewStellar } from '../../components/StellarReview'
import { SignInPrompt, StellarGate, usePrivate } from '../../components/StellarGate'
import { Button, Empty, Field, PageHead, Panel, Segmented, until } from '../../components/ui'
import { useSearchParams } from 'react-router-dom'
import { Rules } from './AutomationRules'
import { toast } from '../../components/Toast'
import { CancelScreen, type Cancelling } from '../../components/CancelScreen'
import { useStore } from '../../lib/store'
import { ensureSignedIn, newStellarSessionKey, short, stellar, type Asset } from '../../lib/stellar'
import { times, usePayee } from '../../lib/automation'
import { AssetPicker } from '../../components/AssetPicker'

const EVERY = [
  { label: 'Daily', secs: 86_400 },
  { label: 'Weekly', secs: 7 * 86_400 },
  { label: 'Every 2 weeks', secs: 14 * 86_400 },
]

/** The first payment runs a minute after scheduling; the key stops a minute before the end. */
const FIRST_IN = 60
const END_EARLY = 60
/** Payments that fall inside the key's life: every one of them must fit in its limit. */
const paymentsIn = (days: number, every: number) => Math.max(1, Math.ceil((days * 86_400 - END_EARLY - FIRST_IN) / every))

export default function RecurringPage() {
  return (
    <>
      <PageHead title="Automations">
        Money that moves by itself: split what comes in, keep a balance, pay at a price, or pay on a schedule. Each one runs with its own session key that the contract fixes to one recipient and one total, so it can never pay anyone else or more than you approved.
      </PageHead>
      <StellarGate>
        <Tabs />
      </StellarGate>
    </>
  )
}

/** Rules react to what happens (money in, a balance, a price); schedules run on the calendar. */
function Tabs() {
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') === 'schedules' ? 'schedules' : 'rules'
  return (
    <div className="space-y-5">
      <div className="max-w-sm">
        <Segmented
          value={tab}
          options={[
            { value: 'rules', label: 'Rules' },
            { value: 'schedules', label: 'Schedules' },
          ]}
          onChange={(t) => setParams(t === 'rules' ? {} : { tab: t }, { replace: true })}
        />
      </div>
      {tab === 'rules' ? <Rules /> : <Inner />}
    </div>
  )
}

function Inner() {
  const money = useMoney()
  const address = useStore((s) => s.stellar!.address)
  const list = usePrivate((a) => stellar.recurring(a))
  const [to, setTo] = useState('')
  const [label, setLabel] = useState('')
  const [amount, setAmount] = useState('')
  const [asset, setAsset] = useState<Asset>('USDC')
  const [every, setEvery] = useState(EVERY[1].secs)
  const [days, setDays] = useState('30')
  const { payee, error: payeeError } = usePayee(to)
  const [busy, setBusy] = useState(false)
  const [cancelling, setCancelling] = useState<Cancelling | null>(null)
  const runs = paymentsIn(Number(days) || 1, every)
  const total = Number(amount) > 0 ? times(amount, runs) : null

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Panel label="New schedule" aside={<CalendarClock className="size-3.5 text-dim" />}>
        <div className="space-y-4 p-5">
          <Field
            label="Pay"
            placeholder="Klyro ID, phone or address"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            hint={payeeError ? <span className="text-bad">{payeeError}</span> : payee ? `Pays ${payee.name ? `${payee.name}, ` : ''}${short(payee.address)}` : undefined}
          />
          <Field label="Name" placeholder="Rent, Netflix, allowance" value={label} onChange={(e) => setLabel(e.target.value)} />
          <AmountField label="Amount each time" asset={asset} value={amount} onChange={setAmount} picker={<AssetPicker value={asset} onChange={setAsset} className="px-2.5 py-0.5" />} />
          <div className="flex flex-wrap gap-2">
            {EVERY.map((e) => (
              <button key={e.secs} onClick={() => setEvery(e.secs)} className={`rounded-full border px-3 py-1.5 text-sm ${every === e.secs ? 'border-acid bg-acid/15 text-acid-ink' : 'border-line text-dim'}`}>
                {e.label}
              </button>
            ))}
          </div>
          <Field label="For how many days (max 30)" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} />
          <p className="text-xs text-dim">
            {runs} payment{runs === 1 ? '' : 's'}, at most {money(total ?? '0', asset)} in total. After {days} days the key expires; schedule it again to continue.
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
            {busy ? <Busy>Scheduling…</Busy> : 'Review and schedule'}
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
                    {r.label ?? short(r.to)}, {money(r.amount, r.asset)}
                  </p>
                  <p className="text-xs text-dim">
                    {r.active ? `Next ${until(new Date(r.nextAt).getTime())}, ${r.runs} paid` : `${r.runs && r.nextAt >= r.endsAt ? 'Finished' : 'Stopped'}, ${r.runs} paid`}
                    {r.lastError && <span className="text-bad">, {r.lastError}</span>}
                  </p>
                </div>
                {r.active && (
                  <Button
                    variant="danger"
                    className="h-8 px-3 text-xs"
                    onClick={() =>
                      setCancelling({
                        title: 'Cancel this schedule?',
                        what: `${money(r.amount, r.asset)} to ${r.label ?? short(r.to)}`,
                        note: 'No more payments run. You then approve removing its key with your fingerprint or face.',
                        run: async () => {
                          await stellar.stopRecurring(address, r.id)
                          await reviewStellar({ type: 'revoke_session', sessionKey: r.sessionKey })
                          list.reload()
                        },
                      })
                    }
                  >
                    <Pause className="size-3.5" /> Cancel
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <CancelScreen item={cancelling} onClose={() => setCancelling(null)} />
    </div>
  )
}

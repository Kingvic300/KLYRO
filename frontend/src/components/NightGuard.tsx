/** Night guard: the hours and the total that can leave the wallet in them, and the payments waiting for the morning. */
import { AmountField, useMoney } from './Money'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { MoonStar } from 'lucide-react'
import { ensureSignedIn, short, StellarError, nightGuard, type HeldPayment, type NightSettings } from '../lib/stellar'
import { explainPasskeyError } from '../lib/passkey'
import { confirmed } from '../lib/ids'
import { nameFor } from '../lib/payees'
import { CancelScreen, type Cancelling } from './CancelScreen'
import { SignInPrompt, usePrivate } from './StellarGate'
import { TokenLogo } from './TokenLogo'
import { toast } from './Toast'
import { Button, Field, Panel, SkeletonLines, Toggle } from './ui'

const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const FIRST: NightSettings = { on: false, startMin: 23 * 60, endMin: 6 * 60, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, limitUsd: '50.00' }

export function NightGuardPanel() {
  const q = usePrivate((a) => nightGuard.get(a))
  const go = useNavigate()
  const saved = q.data?.settings ?? FIRST
  const [from, setFrom] = useState(clock(FIRST.startMin))
  const [to, setTo] = useState(clock(FIRST.endMin))
  const [limit, setLimit] = useState('50')
  const [busy, setBusy] = useState(false)
  const [cancelling, setCancelling] = useState<Cancelling | null>(null)
  useEffect(() => {
    setFrom(clock(saved.startMin))
    setTo(clock(saved.endMin))
    setLimit(saved.limitUsd.replace(/\.00$/, ''))
  }, [saved.startMin, saved.endMin, saved.limitUsd])

  const valid = /^\d{1,7}(\.\d{1,2})?$/.test(limit) && !!from && !!to && from !== to
  const typed = (on: boolean): NightSettings => ({ on, startMin: minutes(from), endMin: minutes(to), tz: q.data?.settings?.tz ?? FIRST.tz, limitUsd: limit })
  const changed = valid && (minutes(from) !== saved.startMin || minutes(to) !== saved.endMin || Number(limit) !== Number(saved.limitUsd))

  async function save(next: NightSettings) {
    setBusy(true)
    try {
      const g = await confirmed((address) => nightGuard.set(address, next))
      if (g.pending) toast.info('Saved for the morning', `Your night guard is on now, so this starts at ${timeOf(g.pending.at)}.`)
      else toast.success(next.on ? 'Night guard is on' : 'Night guard is off', next.on ? `From ${clock(next.startMin)} to ${clock(next.endMin)}, up to $${Number(next.limitUsd)} can leave.` : undefined)
      await q.reload()
    } catch (e) {
      toast.error('Not saved', e instanceof StellarError ? e.message : explainPasskeyError(e).title)
    } finally {
      setBusy(false)
    }
  }

  const cancelHeld = (h: HeldPayment) =>
    setCancelling({
      title: 'Cancel this payment?',
      what: `${+h.amount} ${h.asset}`,
      note: 'Nothing has been sent. Klyro will not remind you about it.',
      run: async () => {
        await nightGuard.cancel(h.id)
        await q.reload()
      },
    })

  const g = q.data
  const money = useMoney()
  return (
    <Panel label="Night guard" aside={<MoonStar className="size-3.5 text-dim" />} className="lg:col-span-2">
      <div className="space-y-4 p-5">
        {q.needsSignIn ? (
          <SignInPrompt onSignIn={q.signIn} what="your night guard" />
        ) : !g ? (
          q.error ? <p className="text-sm text-dim">{q.error}</p> : <SkeletonLines lines={3} />
        ) : (
          <>
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-sm">Limit what can leave at night</p>
                <p className="mt-1 max-w-2xl text-xs text-dim">If someone gets into your phone while you sleep, only a small total can go out. New app keys and PINs are refused in those hours too.</p>
              </div>
              <Toggle on={g.settings?.on ?? false} onChange={(on) => !busy && (valid || !on) && save(on ? typed(true) : { ...saved, on: false })} label="Night guard" />
            </div>
            {g.tonight && (
              <p className="rounded-xl bg-raise px-4 py-3 text-sm">
                On until {timeOf(g.tonight.endsAt)}. {money(Number(g.tonight.spentUsd), 'USD')} of {money(Number(saved.limitUsd), 'USD')} has gone out tonight.
              </p>
            )}
            {g.pending && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">
                <span>
                  At {timeOf(g.pending.at)}: {g.pending.on ? `${clock(g.pending.startMin)} to ${clock(g.pending.endMin)}, ${money(Number(g.pending.limitUsd), 'USD')}` : 'night guard turns off'}.
                </span>
                <Button className="h-8 px-3 text-xs" disabled={busy} onClick={() => save(saved)}>
                  Cancel this change
                </Button>
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="From" type="time" value={from} onChange={(e) => setFrom(e.target.value)} />
              <Field label="Until" type="time" value={to} onChange={(e) => setTo(e.target.value)} />
              <AmountField label="Can leave in one night" asset="USD" value={limit} onChange={setLimit} />
            </div>
            {g.settings?.on && (
              <Button variant="primary" className="w-full sm:w-auto" disabled={!changed || busy} onClick={() => save(typed(true))}>
                Save changes
              </Button>
            )}
            {g.held.length > 0 && (
              <ul className="divide-y divide-line rounded-xl border border-line">
                {g.held.map((h) => (
                  <li key={h.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <TokenLogo symbol={h.asset} network="Stellar" className="size-8" />
                    <div className="min-w-0 flex-1 text-sm">
                      <p>
                        {money(+h.amount, h.asset)} to {nameFor(h.to) ?? short(h.to)}
                      </p>
                      <p className="text-xs text-dim">{h.status === 'ready' ? 'Ready to send' : `Waiting until ${timeOf(h.releaseAt)}`}</p>
                    </div>
                    {h.status === 'ready' && (
                      <Button variant="primary" className="h-8 px-3 text-xs" onClick={() => go(`/app/pay?to=${h.to}&amount=${h.amount}&asset=${h.asset}`)}>
                        Review
                      </Button>
                    )}
                    <Button variant="quiet" className="h-8 px-3 text-xs" onClick={() => cancelHeld(h)}>
                      Cancel
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-xs text-dim">
              Covers Stellar, Sui, Base and Monad, not Bitcoin or Gno.land. Klyro checks this, not the account contract. Automations and recurring payments you already set up still run. Changes need your fingerprint or face, and one made during the night starts when it ends.
            </p>
          </>
        )}
      </div>
      <CancelScreen key={cancelling?.what} item={cancelling} onClose={() => setCancelling(null)} />
    </Panel>
  )
}

/** On a payment tonight refuses: keep it for the morning instead. */
export function WaitForMorning({ asset, to, amount, onDone }: { asset: 'XLM' | 'USDC'; to: string; amount: string; onDone: () => void }) {
  const [busy, setBusy] = useState(false)
  async function wait() {
    setBusy(true)
    try {
      await ensureSignedIn()
      const h = await nightGuard.hold({ asset, to, amount })
      toast.success('Waiting for the morning', `Nothing was sent. At ${timeOf(h.releaseAt)} it is ready for you to approve, in Security.`)
      onDone()
    } catch (e) {
      toast.error('Not saved', e instanceof StellarError ? e.message : explainPasskeyError(e).title)
      setBusy(false)
    }
  }
  return (
    <Button variant="primary" className="flex-1" disabled={busy} onClick={wait}>
      <MoonStar className="size-4" /> Keep for the morning
    </Button>
  )
}

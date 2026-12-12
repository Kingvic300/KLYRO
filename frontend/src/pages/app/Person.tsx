import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { motion } from 'motion/react'
import { ArrowLeft, ReceiptText, Send, Split as SplitIcon, UserPlus } from 'lucide-react'
import { StellarGate } from '../../components/StellarGate'
import { Button, CopyText, Panel, SkeletonLines, rise } from '../../components/ui'
import { Avatar, PullToRefresh, haptic } from '../../components/Pro'
import { KlyroEmpty } from '../../components/KlyroEmpty'
import { toast } from '../../components/Toast'
import { HistoryRows, useHistory, useNgnPrices } from './StellarActivity'
import { isStellarAddress, short, usernames } from '../../lib/stellar'
import { nameFor, payLink } from '../../lib/payees'
import { setState, uid, useStore } from '../../lib/store'
import { ngnCompact } from '../../lib/format'

/** Everyone you pay or get paid by: what passed between you, and Pay, Request or Split in one tap. */
export default function Person() {
  return (
    <StellarGate>
      <PersonInner />
    </StellarGate>
  )
}

function PersonInner() {
  const { who = '' } = useParams()
  const nav = useNavigate()
  const contacts = useStore((s) => s.contacts)
  const [address, setAddress] = useState<string | null>(isStellarAddress(who) ? who : null)
  const [handle, setHandle] = useState<string | null>(who.startsWith('@') ? who.slice(1).toLowerCase() : null)
  const [missing, setMissing] = useState(false)
  useEffect(() => {
    let live = true
    if (who.startsWith('@'))
      usernames.resolve(who).then(
        (r) => live && (setAddress(r.address), setHandle(r.name)),
        () => live && setMissing(true),
      )
    else if (isStellarAddress(who)) {
      setAddress(who)
      usernames.of(who).then((r) => live && setHandle(r.name), () => {})
    } else setMissing(true)
    return () => {
      live = false
    }
  }, [who])

  const { rows, tl } = useHistory()
  const price = useNgnPrices()
  const mine = useMemo(() => (address ? rows.filter((r) => r.party === address && r.kind !== 'deposit') : []), [rows, address])
  const totals = useMemo(() => {
    let sent = 0
    let got = 0
    let known = true
    for (const r of mine) {
      if (r.status === 'failed') continue
      const per = price(r.asset)
      const v = r.ngn ?? (r.amount && per ? Number(r.amount) * per : null)
      if (v === null) known = false
      else if (r.dir === 'out') sent += v
      else got += v
    }
    return { sent, got, known }
  }, [mine, price])

  const saved = address ? contacts.find((c) => c.address === address) : undefined
  const name = saved?.name ?? (address ? nameFor(address) : null) ?? (handle ? `@${handle}` : address ? short(address) : who)
  const splitWith = saved?.name ?? (handle ? `@${handle}` : null)
  const requestWho = handle ? `@${handle}` : (saved?.name ?? address ?? '')

  if (missing)
    return (
      <Panel>
        <KlyroEmpty seed={who} title="We couldn't find that person">
          Check the @username, or open them from your contacts or history.
        </KlyroEmpty>
      </Panel>
    )

  const since = mine.length ? mine[mine.length - 1].at : null
  return (
    <PullToRefresh onRefresh={tl.reload}>
      <button onClick={() => nav(-1)} className="mb-4 flex items-center gap-1.5 text-sm text-dim hover:text-fg">
        <ArrowLeft className="size-4" /> Back
      </button>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] xl:items-start">
        <div className="space-y-6 xl:sticky xl:top-24">
          <motion.section variants={rise} className="theme-dark relative overflow-hidden rounded-[28px] bg-panel p-6 text-fg sm:p-8">
            <div className="grid-field pointer-events-none absolute inset-0 opacity-50 [mask-image:radial-gradient(ellipse_at_90%_0%,black,transparent_70%)]" />
            <div className="relative flex flex-col items-center text-center">
              <Avatar seed={address ?? who} name={name} size={88} />
              <h1 className="mt-4 font-display text-3xl font-semibold tracking-tight">{name}</h1>
              {handle && saved && <p className="text-sm text-dim">@{handle}</p>}
              {address && <CopyText value={address} display={short(address)} className="mt-1 text-xs text-dim" />}
              {since && <p className="mt-2 text-xs text-dim">Paying each other since {new Date(since).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</p>}
              <div className="mt-6 grid w-full grid-cols-3 gap-2">
                <ActionLink to={address ? payLink({ to: address }) : '#'} icon={<Send className="size-[18px]" />} label="Send" primary />
                <ActionLink to={`/app/requests?who=${encodeURIComponent(requestWho)}`} icon={<ReceiptText className="size-[18px]" />} label="Request" />
                <ActionLink to={splitWith ? `/app/split?with=${encodeURIComponent(splitWith)}` : '/app/split'} icon={<SplitIcon className="size-[18px]" />} label="Split" />
              </div>
              {!saved && address && (
                <Button
                  variant="quiet"
                  className="mt-3"
                  onClick={() => {
                    haptic('success')
                    setState((s) => ({ ...s, contacts: [{ id: uid(), name: handle ? `@${handle}` : short(address), chain: 'stellar', address, addedAt: Date.now() }, ...s.contacts] }))
                    toast.success('Saved to contacts', 'Rename them any time on the Contacts page.')
                  }}
                >
                  <UserPlus className="size-4" /> Save to contacts
                </Button>
              )}
            </div>
          </motion.section>
          <div className="grid grid-cols-3 gap-3">
            <Total label="You sent" value={totals.sent} known={totals.known} />
            <Total label="You received" value={totals.got} known={totals.known} />
            <Total label={totals.got - totals.sent >= 0 ? 'You are up' : 'You are down'} value={Math.abs(totals.got - totals.sent)} known={totals.known} />
          </div>
        </div>
        <Panel label={mine.length ? `Between you · ${mine.length}` : 'Between you'}>
          <div className="px-4 pb-3">
            {!tl.data && !tl.needsSignIn ? (
              <SkeletonLines lines={5} className="p-2" />
            ) : mine.length === 0 ? (
              <KlyroEmpty seed={address ?? who} title="No payments yet">
                When you pay {name} or they pay you, it shows up here.
              </KlyroEmpty>
            ) : (
              <HistoryRows rows={mine} />
            )}
          </div>
        </Panel>
      </div>
    </PullToRefresh>
  )
}

function ActionLink({ to, icon, label, primary }: { to: string; icon: React.ReactNode; label: string; primary?: boolean }) {
  return (
    <Link to={to} onClick={() => haptic()} className="group flex flex-col items-center gap-1.5 rounded-2xl py-2 text-xs font-medium text-dim hover:text-fg">
      <span className={primary ? 'grid size-12 place-items-center rounded-full bg-acid text-on-acid transition-transform group-active:scale-95' : 'grid size-12 place-items-center rounded-full bg-raise text-fg transition-transform group-active:scale-95'}>{icon}</span>
      {label}
    </Link>
  )
}

function Total({ label, value, known }: { label: string; value: number; known: boolean }) {
  return (
    <div className="min-w-0 rounded-2xl border border-line bg-panel p-3 sm:p-4">
      <p className="text-xs text-dim">{label}</p>
      <p className="mt-1 truncate font-display text-base font-semibold tabular-nums sm:text-lg" title={known ? String(Math.round(value)) : undefined}>{known ? ngnCompact(value) : '—'}</p>
    </div>
  )
}

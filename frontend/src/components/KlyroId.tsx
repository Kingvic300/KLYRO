/**
 * The pieces of a Klyro ID (victor@klyro) shared by its page, Receive and Send: the card with its QR code, picking and
 * checking a name, the networks it takes, and buying a premium one.
 */
import { useEffect, useId, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, AtSign, BadgeCheck, Check, Copy, Crown, Share2 } from 'lucide-react'
import { ids, fullId, type IdNetwork, type MyId, type MyNetwork, type PremiumName } from '../lib/ids'
import { payLink } from '../lib/payees'
import { ensureSignedIn, short, usernames } from '../lib/stellar'
import { Avatar } from './Pro'
import { Modal } from './Modal'
import { QrCode } from './QrCode'
import { Spin } from './Spin'
import { reviewStellar } from './StellarReview'
import { toast } from './Toast'
import { NetworkLogo, TokenLogo } from './TokenLogo'
import { Button, CopyText, Toggle, cx } from './ui'

/** What the QR code and Share carry: opens Send with this ID filled in, in Klyro's scanner or any phone camera. */
export const idLink = (name: string) => `${location.origin}${payLink({ to: fullId(name) })}`

const copy = (text: string, done: string) =>
  navigator.clipboard.writeText(text).then(
    () => toast.success(done, text),
    () => toast.error('Could not copy', 'Your browser blocked clipboard access.'),
  )

/** The name itself, big, with "@klyro" quieter. Shrinks to fit: a name can be 20 characters. */
export function IdName({ name, className }: { name: string; className?: string }) {
  return (
    <span className={cx('font-display font-semibold tracking-tight break-all', name.length > 12 ? 'text-2xl sm:text-3xl' : 'text-3xl sm:text-4xl', className)}>
      {name}
      <span className="text-dim">@klyro</span>
    </span>
  )
}

/** The ID as something to hand over: name, code, copy and share. */
export function IdCard({ name, seed, networks, premium, business, aside }: { name: string; seed: string; networks: IdNetwork[]; premium?: boolean; business?: boolean; aside?: ReactNode }) {
  const id = fullId(name)
  const url = idLink(name)
  const share = () => (navigator.share ? navigator.share({ title: id, text: `Pay me on Klyro: ${id}`, url }).catch(() => {}) : copy(url, 'Link copied'))
  return (
    <section className="theme-dark overflow-hidden rounded-hero bg-panel text-fg">
      <div className="flex flex-col gap-6 p-5 sm:flex-row sm:items-center sm:p-8">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Avatar seed={seed} name={name} size={44} />
            {business && <Badge icon={<BadgeCheck className="size-3.5" />}>Verified business</Badge>}
            {premium && <Badge icon={<Crown className="size-3.5" />}>Premium ID</Badge>}
            {aside && <span className="ml-auto">{aside}</span>}
          </div>
          <h2 className="mt-4">
            <IdName name={name} />
          </h2>
          <p className="mt-2 max-w-sm text-sm text-dim">Give this to anyone on Klyro. They pick the network, and Klyro finds your address on it.</p>
          <div className="mt-4 flex flex-wrap items-center gap-1.5" aria-label={`Takes money on ${networks.map((n) => n.name).join(', ')}`}>
            {networks.map((n) => (
              <span key={n.id} title={n.name}>
                <NetworkLogo network={n.name} className="size-6" />
              </span>
            ))}
          </div>
          <div className="mt-5 flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => copy(id, 'Klyro ID copied')}>
              <Copy className="size-4" /> Copy ID
            </Button>
            <Button onClick={share}>
              <Share2 className="size-4" /> Share
            </Button>
          </div>
        </div>
        <div className="flex flex-col items-center gap-2 self-center">
          <QrCode url={url} />
          <p className="text-xs text-dim">Scan to pay {id}</p>
        </div>
      </div>
    </section>
  )
}

const Badge = ({ icon, children }: { icon: ReactNode; children: ReactNode }) => (
  <span className="inline-flex items-center gap-1 rounded-full bg-raise px-2.5 py-1 text-xs font-medium">
    {icon} {children}
  </span>
)

export interface Quote {
  name: string
  available: boolean
  reason?: string
  tier?: 'standard' | 'premium'
  priceUsdc: string
}

/** A name as it is typed, checked with the server. */
export function useNameCheck(address: string, draft: string) {
  const [quote, setQuote] = useState<Quote | null>(null)
  const [checking, setChecking] = useState(false)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    setQuote(null)
    setProblem('')
    if (draft.length < 3) return setChecking(false)
    setChecking(true)
    let live = true
    const t = setTimeout(
      () =>
        usernames
          .quote(address, draft)
          .then((q) => live && setQuote(q), (e: Error) => live && setProblem(e.message))
          .finally(() => live && setChecking(false)),
      350,
    )
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [address, draft])
  return { quote, checking, problem }
}

/** The name field: "@klyro" is already there, and the line under it says at once whether the name is free. */
export function NameField({ draft, onDraft, quote, checking, problem, autoFocus }: { draft: string; onDraft: (v: string) => void; quote: Quote | null; checking: boolean; problem: string; autoFocus?: boolean }) {
  const hint = useId()
  const ok = quote?.available
  return (
    <div>
      <label className="flex items-center gap-1 rounded-2xl border border-line-strong bg-ink px-4 focus-within:border-acid-ink">
        <span className="sr-only">Pick your Klyro ID</span>
        <input
          autoFocus={autoFocus}
          value={draft}
          onChange={(e) => onDraft(e.target.value.toLowerCase().replace(/^@/, '').replace(/@klyro$/, '').replace(/[^a-z0-9_]/g, ''))}
          placeholder="yourname"
          maxLength={20}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-describedby={hint}
          className="h-14 w-full min-w-0 bg-transparent font-display text-xl font-semibold placeholder:text-faint focus:outline-none sm:text-2xl"
        />
        <span className="shrink-0 font-display text-xl font-semibold text-dim sm:text-2xl">@klyro</span>
      </label>
      <p id={hint} role="status" className={cx('mt-2 flex min-h-5 items-center gap-1.5 text-sm', ok ? 'text-mint' : quote || problem ? 'text-warn' : 'text-dim')}>
        {checking ? (
          <>
            <Spin className="size-3.5" /> Checking…
          </>
        ) : problem ? (
          problem
        ) : quote ? (
          <>
            {ok ? <Check className="size-4 shrink-0" /> : <AlertTriangle className="size-4 shrink-0" />}
            {ok ? (quote.tier === 'premium' ? `Available. Premium, $${+quote.priceUsdc} a year.` : 'Available, and free.') : quote.reason}
          </>
        ) : (
          '3 to 20 letters, digits or _.'
        )}
      </p>
    </div>
  )
}

/** The networks an ID can take money on, each with its logo and what it holds. `onToggle` makes them switches. */
export function NetworkList({ networks, onToggle, busy }: { networks: MyNetwork[]; onToggle: (id: string, on: boolean) => void; busy?: string | null }) {
  return (
    <ul className="divide-y divide-line">
      {networks.map((n) => (
        <li key={n.id} className="flex items-center gap-3 px-5 py-3.5">
          <NetworkLogo network={n.name} className="size-9" />
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-x-2 font-medium">
              {n.name}
              {n.paused && <span className="text-xs font-normal text-warn">Paused for now</span>}
            </p>
            <p className="flex items-center gap-1 text-xs text-dim">
              {n.assets.map((a) => (
                <span key={a} className="inline-flex items-center gap-1">
                  <TokenLogo symbol={a} className="size-3.5" /> {a}
                </span>
              ))}
            </p>
            {n.state === 'ready' && n.address ? (
              <CopyText value={n.address} display={short(n.address)} className="mt-0.5 text-xs" />
            ) : n.state === 'not_set_up' ? (
              <Link to={`/app/receive?net=${n.id === 'bitcoin' ? 'btc' : n.id}`} className="text-xs font-medium underline underline-offset-2">
                Set up your {n.name} address
              </Link>
            ) : (
              <p className="text-xs text-warn">Address not loaded. Reload to try again.</p>
            )}
          </div>
          {n.locked ? <span className="text-xs text-dim">Always on</span> : busy === n.id ? <Spin className="size-5 text-dim" /> : <Toggle on={n.on} label={`Take payments on ${n.name}`} onChange={(v) => onToggle(n.id, v)} />}
        </li>
      ))}
    </ul>
  )
}

const YEARS = [12, 24, 36] as const
const span = (m: number) => `${m / 12} year${m === 12 ? '' : 's'}`

/** Buying (or renewing) a premium ID: price and term first, then the normal payment review. Granted by the server once paid. */
export function PremiumModal({ address, pick, mine, renew, networks, onClose, onDone }: { address: string; pick: PremiumName; mine: MyId['id']; renew?: boolean; networks?: string[]; onClose: () => void; onDone: () => void }) {
  const [months, setMonths] = useState<number>(12)
  const [busy, setBusy] = useState(false)
  const total = +((Number(pick.yearlyUsdc) * months) / 12).toFixed(7)
  async function pay() {
    setBusy(true)
    try {
      await ensureSignedIn()
      const o = await usernames.order(address, pick.name, months, networks)
      // The server sets the price. If it is not the one on this screen, stop before anything is signed.
      if (Number(o.priceUsdc) !== total) {
        await ids.cancelOrder(address, o.orderId).catch(() => {})
        throw new Error(`The price is now $${+o.priceUsdc}. Close this and open it again.`)
      }
      const sent = await reviewStellar(o.action, { requestId: o.requestId })
      if (!sent) {
        // Not paid: call the order off so the name isn't held for half an hour. If it was paid after all, the server refuses.
        await ids.cancelOrder(address, o.orderId).catch(() => {})
        return
      }
      const now = await ids.mine(address)
      if (now.id?.name === pick.name) toast.success(renew ? `${pick.id} renewed` : `${pick.id} is yours`, renew ? `${span(months)} added.` : 'People can pay you by it now.')
      else toast.info('Payment sent', `Klyro is finishing ${pick.id}. If it can't be given to you, your USDC comes back.`)
      onDone()
    } catch (e) {
      toast.error(renew ? 'Not renewed' : 'Not bought', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={renew ? `Renew ${pick.id}` : `Get ${pick.id}`} sub="Premium Klyro ID" icon={<Crown />} onClose={() => !busy && onClose()}>
      <div className="space-y-4 px-6 pt-2 pb-5">
        <div role="radiogroup" aria-label="How long" className="grid grid-cols-3 gap-2">
          {YEARS.map((m) => (
            <button key={m} type="button" role="radio" aria-checked={months === m} onClick={() => setMonths(m)} className={cx('rounded-2xl border p-3 text-center transition-colors', months === m ? 'border-acid-ink bg-acid/10' : 'border-line hover:border-line-strong')}>
              <span className="block text-sm font-medium">{span(m)}</span>
              <span className="block text-xs text-dim tabular-nums">${+((Number(pick.yearlyUsdc) * m) / 12).toFixed(7)}</span>
            </button>
          ))}
        </div>
        <dl className="divide-y divide-line rounded-2xl bg-raise/60 text-sm">
          <Line k="You pay now" v={<span className="inline-flex items-center gap-1.5 font-semibold tabular-nums"><TokenLogo symbol="USDC" className="size-4" /> {total} USDC</span>} />
          <Line k="After that" v={`$${+pick.yearlyUsdc} a year, only if you renew`} />
          <Line k="Network fee" v="Shown before you approve" />
        </dl>
        <ul className="list-disc space-y-1 pl-4 text-xs text-dim">
          <li>You get the name and nothing else: free IDs work the same way and are just as safe.</li>
          <li>It is rented, not owned. If you don't renew, you have 7 days, then others can take it.</li>
          {!renew && mine && <li>It replaces {mine.id}, which still pays you for 90 days.{mine.tier === 'premium' && ' The time left on it is not carried over.'}</li>}
          <li>No refund if you give it up early. If Klyro can't give you the name after you pay, your USDC comes back.</li>
        </ul>
        <div className="flex gap-2">
          <Button className="h-12 flex-1" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" className="h-12 flex-1" disabled={busy} onClick={pay}>
            {busy && <Spin className="size-4" />} Review payment
          </Button>
        </div>
      </div>
    </Modal>
  )
}

const Line = ({ k, v }: { k: string; v: ReactNode }) => (
  <div className="flex items-center justify-between gap-4 px-4 py-2.5">
    <dt className="text-dim">{k}</dt>
    <dd className="text-right">{v}</dd>
  </div>
)

/** On Receive: the ID card, or an invitation to claim one. */
export function ReceiveId({ me, address }: { me: MyId | null; address: string }) {
  if (me?.id?.status === 'active')
    return (
      <IdCard
        name={me.id.name}
        seed={address}
        networks={me.networks.filter((n) => n.on && !n.paused && n.state === 'ready')}
        premium={me.id.tier === 'premium'}
        business={me.business}
        aside={
          <Link to="/app/id" className="inline-flex h-9 items-center rounded-full border border-line px-3.5 text-sm font-medium text-dim hover:text-fg">
            Manage
          </Link>
        }
      />
    )
  if (!me || me.id) return null
  return (
    <Link to="/app/id" className="flex items-center gap-4 rounded-2xl border border-line bg-panel p-4 transition-colors hover:border-line-strong">
      <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-acid text-on-acid">
        <AtSign className="size-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">Get your free Klyro ID</span>
        <span className="block text-sm text-dim">One name, like victor@klyro, instead of a different address for every network.</span>
      </span>
    </Link>
  )
}

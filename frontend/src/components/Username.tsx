import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, AtSign, Check, Loader2 } from 'lucide-react'
import { ensureSignedIn, StellarError, usernames } from '../lib/stellar'
import { useStore } from '../lib/store'
import { reviewStellar } from './StellarReview'
import { toast } from './Toast'
import { Button, CopyText, Field, cx } from './ui'

export interface MyUsername {
  name: string | null
  expiresAt: number | null
  graceDays: number
  priceUsdc: string
}

const cache = new Map<string, MyUsername>()
const DAY = 86_400_000

/** This wallet's Klyro username and when it runs out (undefined while loading). */
export function useMyUsername() {
  const address = useStore((s) => s.stellar?.address)
  const [me, setMe] = useState<MyUsername | undefined>(address ? cache.get(address) : undefined)
  const load = () => {
    if (!address) return Promise.resolve()
    return usernames.of(address).then(
      (r) => {
        const v = { name: r.name, expiresAt: r.expiresAt ? Date.parse(r.expiresAt) : null, graceDays: r.graceDays, priceUsdc: r.priceUsdc }
        cache.set(address, v)
        setMe(v)
      },
      () => {},
    )
  }
  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address])
  return [me, load] as const
}

/** Days until the name runs out (negative once it has: the grace period). */
export const daysLeft = (me: MyUsername) => (me.expiresAt === null ? null : Math.ceil((me.expiresAt - Date.now()) / DAY))

/** Pays for a name (new or renewal) and waits for it to be granted. */
async function buy(address: string, name: string) {
  await ensureSignedIn()
  const o = await usernames.order(address, name)
  const sent = await reviewStellar(o.action, { requestId: o.requestId })
  if (!sent) return null
  return o
}

/** Buy, renew or change the @username people can pay this wallet by. */
export function UsernameEditor() {
  const address = useStore((s) => s.stellar?.address)
  const [me, reload] = useMyUsername()
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [quote, setQuote] = useState<{ name: string; available: boolean; reason?: string } | null>(null)

  // Checks the name as it is typed.
  useEffect(() => {
    if (!editing || !address || draft.length < 3) return setQuote(null)
    const t = setTimeout(
      () =>
        usernames.quote(address, draft).then(
          (q) => setQuote({ name: q.name, available: q.available, reason: q.reason }),
          () => setQuote(null),
        ),
      350,
    )
    return () => clearTimeout(t)
  }, [draft, editing, address])

  if (!address) return null
  const price = me?.priceUsdc ?? '10'
  const left = me ? daysLeft(me) : null
  const due = left !== null && left <= 30

  async function pay(name: string) {
    setBusy(true)
    try {
      const o = await buy(address!, name)
      if (!o) return
      await reload()
      setEditing(false)
      setDraft('')
      toast.success(o.kind === 'renew' ? `@${o.name} renewed` : `You are @${o.name}`, o.kind === 'renew' ? 'Another year added.' : 'People can pay you by typing that name in Pay.')
    } catch (e) {
      toast.error('Username not bought', e instanceof StellarError ? e.message : (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="px-5 py-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-raise text-dim">
          <AtSign className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">Username</span>
          <span className="block text-sm text-dim">
            {me === undefined ? (
              'Loading…'
            ) : me.name ? (
              <>
                <CopyText value={`@${me.name}`} display={`@${me.name}`} />
                <span className={cx('block', due && 'text-warn')}>
                  {left! < 0 ? `Expired. Renew within ${me.graceDays + left!} days to keep it.` : `Renews ${new Date(me.expiresAt!).toLocaleDateString()} · $${price}/year`}
                </span>
              </>
            ) : (
              `Let people pay you by name instead of your address. $${price}/year.`
            )}
          </span>
        </span>
        {me && !editing && (
          <span className="flex gap-2">
            {me.name && (
              <Button variant={due ? 'primary' : 'quiet'} disabled={busy} onClick={() => pay(me.name!)}>
                {busy && <Loader2 className="size-4 animate-spin" />} Renew
              </Button>
            )}
            <Button variant={me.name ? 'quiet' : 'primary'} onClick={() => setEditing(true)}>
              {me.name ? 'Change' : 'Get one'}
            </Button>
          </span>
        )}
      </div>
      {editing && (
        <form
          className="mt-3 space-y-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (quote?.available) pay(quote.name)
          }}
        >
          <div className="flex items-end gap-2">
            <Field className="flex-1" label="3 to 20 letters, digits or _" placeholder="tolu" maxLength={21} autoFocus value={draft} onChange={(e) => setDraft(e.target.value.replace(/^@/, '').toLowerCase())} />
            <Button type="submit" variant="primary" disabled={busy || !quote?.available}>
              {busy && <Loader2 className="size-4 animate-spin" />} Buy · ${price}/year
            </Button>
            <Button type="button" variant="quiet" onClick={() => (setEditing(false), setDraft(''))}>
              Cancel
            </Button>
          </div>
          {quote && (
            <p className={cx('flex items-center gap-1.5 text-xs', quote.available ? 'text-mint' : 'text-warn')}>
              {quote.available ? <Check className="size-3.5" /> : <AlertTriangle className="size-3.5" />}
              {quote.available ? `@${quote.name} is available.` : quote.reason}
            </p>
          )}
          {me?.name && <p className="text-xs text-dim">Buying a new name releases @{me.name}, and its remaining time is not carried over.</p>}
        </form>
      )}
    </div>
  )
}

/** On Home: a reminder when the username runs out within 14 days, or has run out. */
export function UsernameRenewal() {
  const [me] = useMyUsername()
  if (!me?.name) return null
  const left = daysLeft(me)
  if (left === null || left > 14) return null
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm lg:col-span-3">
      <AlertTriangle className="size-4 shrink-0 text-warn" />
      <span className="flex-1">
        {left < 0 ? `@${me.name} has expired. Renew within ${me.graceDays + left} days or someone else can buy it.` : `@${me.name} runs out in ${left} day${left === 1 ? '' : 's'}.`}
      </span>
      <Link to="/app/settings" className="font-medium text-fg underline decoration-warn decoration-2 underline-offset-4">
        Renew for ${me.priceUsdc}
      </Link>
    </div>
  )
}

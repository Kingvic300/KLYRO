/** Pay → Link → Many people: one link that gives the first people to open it an equal share each. */
import { useEffect, useState } from 'react'
import { Users } from 'lucide-react'
import { ShareButtons } from '../../components/ShareButtons'
import { reviewStellar } from '../../components/StellarReview'
import { useStellarState } from '../../components/StellarGate'
import { CancelScreen, type Cancelling } from '../../components/CancelScreen'
import { TokenLogo } from '../../components/TokenLogo'
import { toast } from '../../components/Toast'
import { Button, Field, Panel, cx } from '../../components/ui'
import { ensureSignedIn, newStellarSessionKey, stellar, StellarError, type GiveawayInput, type GiveawayItem } from '../../lib/stellar'
import { fmtNgn, useWorth } from '../../lib/worth'

const ASSETS = ['USDC', 'XLM'] as const
const DAYS = [1, 3, 7] as const
const QUICK = [5, 10, 20, 50]
/** A giveaway approved on Stellar whose link has not been made yet, so a dropped connection can't lose it. */
const PENDING = 'klyro.giveawayPending'
type Pending = GiveawayInput & { address: string }
const readPending = (address: string): Pending | null => {
  try {
    const p = JSON.parse(localStorage.getItem(PENDING) ?? 'null') as Pending | null
    return p?.address === address ? p : null
  } catch {
    return null
  }
}

export const giveawayUrl = (id: string) => `${location.origin}/claim?g=${id}`
const giveawayText = (g: { share: string; asset: string; shares: number; note?: string | null }, url: string) => `${g.note ? `${g.note}\n` : ''}${g.share} ${g.asset} each for the first ${g.shares} people on Klyro: ${url}`
const times = (share: string, n: number) => String(+(Number(share) * n).toFixed(7))

type Made = { id: string; share: string; asset: 'USDC' | 'XLM'; shares: number; note?: string }

export function GiveawayMode() {
  const { address, state, reload } = useStellarState()
  const [asset, setAsset] = useState<'USDC' | 'XLM'>('USDC')
  const [share, setShare] = useState('')
  const [people, setPeople] = useState('10')
  const [note, setNote] = useState('')
  const [days, setDays] = useState<(typeof DAYS)[number]>(1)
  const [busy, setBusy] = useState(false)
  const [made, setMade] = useState<Made | null>(null)
  const [turn, setTurn] = useState(0)

  const shares = Number(people) || 0
  const total = times(share || '0', shares)
  const worth = useWorth({ [asset]: Number(total) || 0 })
  const balance = state?.balances[asset]
  const why = !(Number(share) >= 0.01) ? (share ? `At least 0.01 ${asset} each.` : null) : shares < 2 || shares > 100 ? 'Between 2 and 100 people.' : balance !== undefined && Number(total) > Number(balance) ? 'That is more than your balance.' : null
  const ready = Number(share) >= 0.01 && !why

  /** Makes the link for an approval that is already on Stellar. */
  const finish = async (p: Pending) => {
    await ensureSignedIn()
    try {
      const { address: owner, ...input } = p
      const r = await stellar.createGiveaway(owner, input)
      localStorage.removeItem(PENDING)
      setMade({ id: r.id, share: p.share, asset: p.asset, shares: p.shares, note: p.note })
      setShare('')
      setNote('')
      setTurn((t) => t + 1)
    } catch (e) {
      // Refused outright: there is nothing to finish.
      if (e instanceof StellarError && e.status === 400) localStorage.removeItem(PENDING)
      throw e
    }
  }
  // Pick up one that was approved just before the connection dropped.
  useEffect(() => {
    const p = address && readPending(address)
    if (p) finish(p).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address])

  const create = async () => {
    if (!address) return
    setBusy(true)
    try {
      const k = newStellarSessionKey()
      const p: Pending = { address, asset, share, shares, note: note.trim() || undefined, sessionSecret: k.secret }
      localStorage.setItem(PENDING, JSON.stringify(p))
      const ok = await reviewStellar({ type: 'create_session', sessionKey: k.publicKey, asset, limit: total, expiresAt: Math.floor(Date.now() / 1000) + days * 86_400, recipient: null, label: `Giveaway: ${shares} people` })
      if (!ok) return localStorage.removeItem(PENDING)
      await finish(p)
      reload()
    } catch (e) {
      toast.error('Link not made yet', `${(e as Error).message} Open this page again to finish it.`)
    } finally {
      setBusy(false)
    }
  }

  if (!address) return null
  return (
    <div className="space-y-4">
      <Panel label="Give to many people" aside={<Users className="size-3.5 text-dim" />}>
        {made ? (
          <div className="space-y-4 p-5">
            <div className="flex items-center gap-3">
              <TokenLogo symbol={made.asset} network="Stellar" className="size-11" />
              <p className="font-display text-2xl font-semibold">
                {made.share} {made.asset} for {made.shares} people
              </p>
            </div>
            <p className="text-sm text-dim">Post it in a group or on your status. The first {made.shares} Klyro wallets to open it get a share each. The money stays in your balance until someone claims, so leave enough there.</p>
            <p className="break-all rounded-xl bg-raise px-3.5 py-3 font-mono text-xs text-dim">{giveawayUrl(made.id)}</p>
            <ShareButtons url={giveawayUrl(made.id)} text={giveawayText(made, giveawayUrl(made.id))} />
            <Button variant="quiet" onClick={() => setMade(null)}>
              Make another giveaway
            </Button>
          </div>
        ) : (
          <div className="space-y-4 p-5">
            <p className="text-sm text-dim">One link for a group. Each person who opens it gets the same amount, one share per Klyro wallet, until the shares run out.</p>
            <div>
              <p className="micro mb-1.5" id="give-asset">
                What they get
              </p>
              <div role="radiogroup" aria-labelledby="give-asset" className="grid grid-cols-2 gap-2">
                {ASSETS.map((a) => (
                  <button key={a} type="button" role="radio" aria-checked={asset === a} onClick={() => setAsset(a)} className={cx('flex min-w-0 items-center gap-2.5 rounded-2xl border p-3 text-left transition-colors', asset === a ? 'border-fg bg-raise' : 'border-line hover:border-line-strong')}>
                    <TokenLogo symbol={a} network="Stellar" className="size-9" />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium">{a}</span>
                      <span className="block truncate text-xs text-dim tabular-nums">You have {state ? +Number(state.balances[a] ?? 0).toFixed(2) : '…'}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label={`${asset} each`} inputMode="decimal" placeholder="1" value={share} onChange={(e) => setShare(e.target.value.replace(/[^\d.]/g, ''))} />
              <Field label="How many people" inputMode="numeric" value={people} onChange={(e) => setPeople(e.target.value.replace(/\D/g, '').slice(0, 3))} />
            </div>
            <div className="flex gap-2">
              {QUICK.map((q) => (
                <button key={q} type="button" onClick={() => setPeople(String(q))} className={cx('flex-1 rounded-full border px-3 py-1.5 text-sm tabular-nums', shares === q ? 'border-fg bg-raise' : 'border-line text-dim hover:border-line-strong')} aria-label={`${q} people`}>
                  {q}
                </button>
              ))}
            </div>
            <Field label="Message (optional)" placeholder="Happy new year!" maxLength={80} value={note} onChange={(e) => setNote(e.target.value)} />
            <div>
              <p className="micro mb-1.5">Ends after</p>
              <div className="flex gap-1 rounded-full bg-raise p-1">
                {DAYS.map((d) => (
                  <button key={d} type="button" onClick={() => setDays(d)} aria-pressed={days === d} className={cx('flex-1 rounded-full px-3 py-1.5 text-sm', days === d ? 'bg-panel text-fg shadow-sm' : 'text-dim')}>
                    {d === 1 ? '1 day' : `${d} days`}
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-1 rounded-2xl bg-raise p-4 text-sm">
              <p className="flex justify-between gap-3">
                <span className="text-dim">Total if everyone claims</span>
                <span className="font-medium tabular-nums">
                  {total} {asset}
                </span>
              </p>
              {worth.ngn !== null && Number(total) > 0 && <p className="text-right text-xs text-dim">≈ {fmtNgn(worth.ngn)}</p>}
              <p className="text-xs text-dim">Each claim adds a 0.01 USDC fee, taken with your next payment.</p>
            </div>
            <Button variant="primary" className="h-12 w-full text-base" disabled={busy || !ready} onClick={create}>
              Create giveaway
            </Button>
            {why && <p className="text-xs text-warn">{why}</p>}
          </div>
        )}
      </Panel>
      <MyGiveaways key={turn} address={address} changed={reload} />
    </div>
  )
}

const SAY: Record<GiveawayItem['state'], string> = { open: 'Open', claimed: 'All shares taken', expired: 'Ended', cancelled: 'Cancelled' }

function MyGiveaways({ address, changed }: { address: string; changed: () => void }) {
  const [items, setItems] = useState<GiveawayItem[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const [cancelling, setCancelling] = useState<Cancelling | null>(null)
  useEffect(() => {
    let live = true
    stellar.giveaways(address).then((r) => live && setItems(r.items), () => {})
    return () => {
      live = false
    }
  }, [address])
  if (!items.length) return null

  // Klyro forgets the key at once, which already stops every claim; then the wallet removes the approval itself.
  const cancel = async (g: GiveawayItem) => {
    const r = await stellar.stopGiveaway(address, g.id)
    setItems((all) => all.map((x) => (x.id === g.id ? { ...x, state: 'cancelled' } : x)))
    if (r.onChain) await reviewStellar({ type: 'revoke_session', sessionKey: r.sessionKey })
    changed()
  }

  return (
    <Panel label="Your giveaways">
      <ul className="divide-y divide-line">
        {items.map((g) => (
          <li key={g.id} className="px-5 py-3">
            <div className="flex items-center gap-3">
              <TokenLogo symbol={g.asset} network="Stellar" className="size-9" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">
                  {g.share} {g.asset} each{g.note ? <span className="font-normal text-dim">, {g.note}</span> : null}
                </span>
                <span className="block text-xs text-dim">
                  {g.claimed} of {g.shares} taken, {SAY[g.state].toLowerCase()}
                </span>
                <span aria-hidden className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-raise">
                  <span className="block h-full rounded-full bg-mint" style={{ width: `${(g.claimed / g.shares) * 100}%` }} />
                </span>
              </span>
              {g.state === 'open' && (
                <span className="flex shrink-0 flex-col gap-1">
                  <button type="button" onClick={() => setOpen(open === g.id ? null : g.id)} className="rounded-full border border-line px-3 py-1.5 text-xs font-medium hover:border-line-strong">
                    Share
                  </button>
                  <button
                    type="button"
                    onClick={() => setCancelling({ title: 'Cancel this giveaway?', what: `${g.share} ${g.asset} each`, note: 'Nobody else can claim after this. Shares already taken stay with the people who took them.', run: () => cancel(g) })}
                    className="rounded-full px-3 py-1.5 text-xs text-dim hover:text-bad"
                    aria-label={`Cancel the giveaway of ${g.share} ${g.asset} each`}
                  >
                    Cancel
                  </button>
                </span>
              )}
            </div>
            {g.state === 'open' && open === g.id && (
              <div className="mt-3">
                <ShareButtons url={giveawayUrl(g.id)} text={giveawayText(g, giveawayUrl(g.id))} />
              </div>
            )}
          </li>
        ))}
      </ul>
      <CancelScreen item={cancelling} onClose={() => setCancelling(null)} />
    </Panel>
  )
}

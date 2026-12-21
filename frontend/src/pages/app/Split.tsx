/** Split a bill: one payment link per person, and who has paid. */
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { CheckCircle2, Plus, Split as SplitIcon, Trash2, X } from 'lucide-react'
import { ShareButtons } from '../../components/ShareButtons'
import { StellarGate, useStellarState } from '../../components/StellarGate'
import { toast } from '../../components/Toast'
import { CancelScreen, type Cancelling } from '../../components/CancelScreen'
import { Button, Empty, Field, PageHead, Panel, cx } from '../../components/ui'
import { ensureSignedIn, looksLikePhone, stellar, type Asset, type PayRequest } from '../../lib/stellar'
import { findContact, resolveWho } from '../../lib/payees'
import { setState, uid, useStore, type Split } from '../../lib/store'
import { AssetPicker } from '../../components/AssetPicker'
import { Spin } from '../../components/Spin'
import { GroupExpenses } from '../../components/GroupExpenses'

export default function SplitPage() {
  return (
    <>
      <PageHead title="Split a bill">Enter the total and who was there. Everyone gets their own payment link for their share, and you see who has paid.</PageHead>
      <StellarGate>
        <div className="grid items-start gap-5 lg:grid-cols-2">
          <NewSplit />
          <Splits />
          <GroupExpenses />
        </div>
      </StellarGate>
    </>
  )
}

/** Shares in cents (or 7 decimals for XLM) that add up exactly to the total; the first people take any remainder. */
export function shares(total: string, n: number, asset: Asset) {
  const dp = asset === 'USDC' ? 2 : 7
  const unit = 10 ** dp
  const all = Math.round(Number(total) * unit)
  const base = Math.floor(all / n)
  return Array.from({ length: n }, (_, i) => ((base + (i < all - base * n ? 1 : 0)) / unit).toFixed(dp).replace(/\.?0+$/, ''))
}

function NewSplit() {
  const { address } = useStellarState()
  const contacts = useStore((s) => s.contacts).filter((c) => c.chain === 'stellar')
  const [title, setTitle] = useState('')
  const [total, setTotal] = useState('')
  const [asset, setAsset] = useState<Asset>('USDC')
  const [params] = useSearchParams()
  const [people, setPeople] = useState<string[]>(() => (params.get('with') ? [params.get('with')!.slice(0, 30)] : []))
  const [name, setName] = useState('')
  const [withMe, setWithMe] = useState(true)
  const [busy, setBusy] = useState(false)
  const count = people.length + (withMe ? 1 : 0)
  // Split by percentage instead of equally: each person's share of 100, the last one taking any rounding.
  const [byPct, setByPct] = useState(false)
  const [pct, setPct] = useState<Record<string, string>>({})
  const keys = [...people, ...(withMe ? ['__me'] : [])]
  const pctSum = keys.reduce((a, k) => a + (Number(pct[k]) || 0), 0)
  const pctOk = Math.abs(pctSum - 100) < 0.001
  const byPercent = () => {
    const dp = asset === 'USDC' ? 2 : 7
    const unit = 10 ** dp
    const all = Math.round(Number(total) * unit)
    let used = 0
    return keys.map((k, i) => {
      const v = i === keys.length - 1 ? all - used : Math.floor((all * (Number(pct[k]) || 0)) / 100)
      used += v
      return (v / unit).toFixed(dp).replace(/\.?0+$/, '')
    })
  }
  const each = count > 0 && Number(total) > 0 ? (byPct ? (pctOk ? byPercent() : []) : shares(total, count, asset)) : []
  const add = (n: string) => {
    const v = n.trim()
    if (v && !people.some((p) => p.toLowerCase() === v.toLowerCase()) && people.length < 20) setPeople([...people, v])
    setName('')
  }

  async function create() {
    if (!address || !people.length) return
    setBusy(true)
    try {
      const amounts = each
      // You are the last share (yours is not requested); everyone else gets a link.
      const what = title.trim() || 'Bill'
      const parts = await Promise.all(
        people.map(async (p, i) => {
          const memo = `${what}: ${p}'s share`.slice(0, 80)
          // Contacts, @usernames and linked numbers get it in their Klyro app; everyone else by link.
          const target = p.startsWith('@') || looksLikePhone(p) || findContact(p)?.name.toLowerCase() === p.toLowerCase() ? await resolveWho(p).catch(() => null) : null
          if (target && target.address !== address) {
            await ensureSignedIn()
            const r = await stellar.ask(address, { payer: target.address, asset, amount: amounts[i], memo })
            return { name: p, amount: amounts[i], requestId: r.id, asked: true }
          }
          const r = await stellar.createRequest({ to: address, asset, amount: amounts[i], memo })
          return { name: p, amount: amounts[i], requestId: r.id }
        }),
      )
      const split: Split = { id: uid(), title: what, asset, total, createdAt: Date.now(), parts }
      setState((s) => ({ ...s, splits: [split, ...s.splits].slice(0, 50) }))
      setTitle('')
      setTotal('')
      setPeople([])
      const asked = parts.filter((x) => x.asked).length
      toast.success('Bill split', asked ? `${asked} got it in their Klyro app. Send the others their link from the list.` : 'Send each person their link from the list.')
    } catch (e) {
      toast.error('Could not split the bill', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel label="New split" aside={<SplitIcon className="size-3.5 text-dim" />}>
      <div className="space-y-4 p-5">
        <Field label="What for" placeholder="Dinner at Yellow Chilli" maxLength={40} value={title} onChange={(e) => setTitle(e.target.value)} />
        <div className="grid grid-cols-[1fr_auto] items-end gap-2">
          <Field label="Total" inputMode="decimal" placeholder="0.00" value={total} onChange={(e) => setTotal(e.target.value.replace(/[^\d.]/g, ''))} />
          <AssetPicker value={asset} onChange={setAsset} className="mb-1 h-10 px-4" />
        </div>
        <div>
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              add(name)
            }}
          >
            <Field className="flex-1" label="Who was there" placeholder="A name, @username or phone" maxLength={30} value={name} onChange={(e) => setName(e.target.value)} />
            <Button type="submit" disabled={!name.trim()} aria-label="Add person">
              <Plus className="size-4" />
            </Button>
          </form>
          {contacts.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {contacts
                .filter((c) => !people.includes(c.name))
                .slice(0, 10)
                .map((c) => (
                  <button key={c.id} onClick={() => add(c.name)} className="rounded-full border border-line px-2.5 py-1 text-xs text-dim hover:border-line-strong hover:text-fg">
                    + {c.name}
                  </button>
                ))}
            </div>
          )}
        </div>
        {count > 0 && (
          <ul className="divide-y divide-line rounded-xl border border-line text-sm">
            {people.map((p, i) => (
              <li key={p} className="flex items-center justify-between gap-2 px-3.5 py-2">
                <span>{p}</span>
                <span className="flex items-center gap-2">
                  {byPct && <input aria-label={`${p}'s percent`} inputMode="decimal" value={pct[p] ?? ''} placeholder="%" onChange={(e) => setPct({ ...pct, [p]: e.target.value.replace(/[^\d.]/g, '') })} className="h-8 w-14 rounded-lg border border-line bg-ink px-2 text-right font-mono text-xs" />}
                  <span className="font-mono text-dim">{each[i] ? `${each[i]} ${asset}` : '—'}</span>
                  <button onClick={() => setPeople(people.filter((x) => x !== p))} className="text-faint hover:text-bad" aria-label={`Remove ${p}`}>
                    <X className="size-3.5" />
                  </button>
                </span>
              </li>
            ))}
            {withMe && (
              <li className="flex items-center justify-between px-3.5 py-2 text-dim">
                <span>You (not requested)</span>
                {byPct && <input aria-label="Your percent" inputMode="decimal" value={pct.__me ?? ''} placeholder="%" onChange={(e) => setPct({ ...pct, __me: e.target.value.replace(/[^\d.]/g, '') })} className="ml-auto mr-2 h-8 w-14 rounded-lg border border-line bg-ink px-2 text-right font-mono text-xs" />}
                <span className="font-mono">{each[count - 1] ? `${each[count - 1]} ${asset}` : '—'}</span>
              </li>
            )}
          </ul>
        )}
        <label className="flex items-center gap-2 text-sm text-dim">
          <input type="checkbox" checked={byPct} onChange={(e) => setByPct(e.target.checked)} className="accent-[var(--k-accent)]" />
          Split by percentage{byPct && count > 0 && <span className={cx('tabular-nums', pctOk ? 'text-mint' : 'text-warn')}>, {+pctSum.toFixed(2)}% of 100%</span>}
        </label>
        <label className="flex items-center gap-2 text-sm text-dim">
          <input type="checkbox" checked={withMe} onChange={(e) => setWithMe(e.target.checked)} className="accent-[var(--k-accent)]" />
          Include my share
        </label>
        <Button variant="primary" className="h-12 w-full text-base" disabled={busy || !people.length || !(Number(total) > 0) || (byPct && !pctOk)} onClick={create}>
          {busy && <Spin className="size-4" />} Split between {count || '…'} {count === 1 ? 'person' : 'people'}
        </Button>
      </div>
    </Panel>
  )
}

function Splits() {
  const splits = useStore((s) => s.splits)
  const [status, setStatus] = useState<Record<string, PayRequest['status']>>({})
  const [open, setOpen] = useState<string | null>(splits[0]?.id ?? null)
  const [cancelling, setCancelling] = useState<Cancelling | null>(null)
  const address = useStore((s) => s.stellar!.address)
  const ids = splits.slice(0, 10).flatMap((s) => s.parts.map((p) => p.requestId))
  useEffect(() => {
    if (!ids.length) return
    let live = true
    const load = () => ids.forEach((id) => stellar.request(id).then((r) => live && setStatus((m) => ({ ...m, [id]: r.status })), () => {}))
    load()
    const t = setInterval(load, 15_000)
    return () => {
      live = false
      clearInterval(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids.join()])

  if (!splits.length)
    return (
      <Panel label="Your splits">
        <Empty icon={<SplitIcon className="size-5" />} title="No splits yet">
          Split a bill and track who has paid here.
        </Empty>
      </Panel>
    )

  return (
    <Panel label="Your splits">
      <ul className="divide-y divide-line">
        {splits.slice(0, 10).map((s) => {
          const paid = s.parts.filter((p) => status[p.requestId] === 'paid').length
          const shown = open === s.id
          return (
            <li key={s.id}>
              <button onClick={() => setOpen(shown ? null : s.id)} className="flex w-full items-center gap-3 px-5 py-3 text-left hover:bg-raise/50">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{s.title}</span>
                  <span className="block text-xs text-dim">
                    {s.total} {s.asset}, {new Date(s.createdAt).toLocaleDateString()}
                  </span>
                </span>
                <span className={cx('rounded-full px-2.5 py-1 text-xs font-medium', paid === s.parts.length ? 'bg-mint/15 text-mint' : 'bg-raise text-dim')}>
                  {paid} of {s.parts.length} paid
                </span>
              </button>
              {shown && (
                <div className="space-y-3 px-5 pb-4">
                  {s.parts.map((p) => {
                    const st = status[p.requestId]
                    const url = `${location.origin}/pay/${p.requestId}`
                    return (
                      <div key={p.requestId} className="rounded-xl border border-line p-3">
                        <div className="flex items-center justify-between gap-2 text-sm">
                          <span className="font-medium">
                            {p.name}
                            {p.asked && <span className="ml-1.5 rounded-full bg-acid/15 px-2 py-0.5 text-xs font-medium text-acid-ink">In their app</span>}
                          </span>
                          <span className="flex items-center gap-1.5">
                            <span className="font-mono">
                              {p.amount} {s.asset}
                            </span>
                            {st === 'paid' ? <CheckCircle2 className="size-4 text-mint" /> : <span className="text-xs text-dim">{st === 'declined' ? 'declined' : (st ?? '…')}</span>}
                          </span>
                        </div>
                        {st && st !== 'paid' && (
                          <div className="mt-2">
                            <ShareButtons url={url} text={`Hi ${p.name}, your share of ${s.title} is ${p.amount} ${s.asset}. Pay with Klyro: ${url}`} />
                          </div>
                        )}
                      </div>
                    )
                  })}
                  <button
                    onClick={() =>
                      setCancelling({
                        title: 'Cancel this split?',
                        what: `${s.total} ${s.asset}, ${s.title}`,
                        note: 'Unpaid shares can no longer be paid. Money already paid stays with you.',
                        run: async () => {
                          await ensureSignedIn()
                          // Fresh statuses: only shares still open are called off, and each must succeed.
                          const now = await Promise.all(s.parts.map((p) => stellar.request(p.requestId)))
                          await Promise.all(now.filter((r) => r.status === 'open').map((r) => stellar.cancelRequest(address, r.id)))
                          setState((x) => ({ ...x, splits: x.splits.filter((y) => y.id !== s.id) }))
                        },
                      })
                    }
                    className="flex items-center gap-1 text-xs text-faint hover:text-bad"
                  >
                    <Trash2 className="size-3.5" /> Cancel split
                  </button>
                </div>
              )}
            </li>
          )
        })}
      </ul>
      <CancelScreen item={cancelling} onClose={() => setCancelling(null)} />
    </Panel>
  )
}

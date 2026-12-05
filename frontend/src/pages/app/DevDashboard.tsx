import { useEffect, useState } from 'react'
import { Eye, EyeOff, KeyRound, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Bars } from '../../components/Charts'
import { SignInPrompt, StellarGate, usePrivate } from '../../components/StellarGate'
import { Button, CopyText, Field, PageHead, Panel, SkeletonPanel } from '../../components/ui'
import { toast } from '../../components/Toast'
import { useStore } from '../../lib/store'
import { devApps, type DevApp } from '../../lib/stellar'

export default function DevDashboard() {
  return (
    <>
      <PageHead title="Developer dashboard">Apps that use Klyro Connect: API keys, allowed origins for the popup, webhooks and usage.</PageHead>
      <StellarGate>
        <DevApps />
      </StellarGate>
    </>
  )
}

const origins = (s: string) => s.split(/[\s,]+/).map((x) => x.trim().replace(/\/$/, '')).filter(Boolean)

export function DevApps() {
  const address = useStore((s) => s.stellar!.address)
  const list = usePrivate((a) => devApps.list(a))
  const [creating, setCreating] = useState(false)
  const [secret, setSecret] = useState<{ title: string; key: string; webhookSecret?: string; appId?: string } | null>(null)
  if (list.needsSignIn) return <Panel label="Your apps"><SignInPrompt onSignIn={list.signIn} what="your apps" /></Panel>
  const apps = list.data?.items
  const showForm = creating || apps?.length === 0
  return (
    <section className="space-y-4" aria-label="Your apps">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-display text-xl font-semibold tracking-tight">Apps</h2>
        {!!apps?.length && !creating && (
          <Button variant="primary" className="h-9 px-4 text-sm" onClick={() => setCreating(true)}>
            <Plus className="size-4" /> New app
          </Button>
        )}
      </div>
      {secret && <Secrets s={secret} onDone={() => setSecret(null)} />}
      {!apps ? (
        <SkeletonPanel rows={2} />
      ) : (
        <>
          {showForm && (
            <NewApp
              first={apps.length === 0}
              address={address}
              onCancel={apps.length ? () => setCreating(false) : undefined}
              onCreated={(r) => {
                setSecret(r)
                setCreating(false)
                list.reload()
              }}
            />
          )}
          {apps.map((a) => (
            <AppCard key={a.id} app={a} address={address} onChange={list.reload} onKey={(key, kind) => setSecret({ title: kind === 'read' ? `Read-only key for ${a.name}` : `New key for ${a.name}`, key })} />
          ))}
        </>
      )}
    </section>
  )
}

/** The app id, API key and webhook secret, shown once. */
function Secrets({ s, onDone }: { s: { title: string; key: string; webhookSecret?: string; appId?: string }; onDone: () => void }) {
  const rows: [string, string | undefined][] = [
    ['App id', s.appId],
    ['API key', s.key],
    ['Webhook secret', s.webhookSecret],
  ]
  return (
    <section className="card overflow-hidden border-acid/60">
      <header className="flex items-center justify-between gap-3 border-b border-line bg-acid/10 px-5 py-3">
        <span className="flex items-center gap-2 font-display text-[15px] font-semibold">
          <KeyRound className="size-4" /> {s.title}
        </span>
      </header>
      <div className="space-y-4 p-5">
        <p className="text-sm text-warn">Copy these now. Klyro keeps only a hash of the key and can't show it again.</p>
        <dl className="divide-y divide-line rounded-xl border border-line">
          {rows
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <div key={k} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3">
                <dt className="micro">{k}</dt>
                <dd className="min-w-0 max-w-full">
                  <CopyText value={v!} className="max-w-full text-xs" />
                </dd>
              </div>
            ))}
        </dl>
        <Button variant="primary" onClick={onDone}>
          I've saved them
        </Button>
      </div>
    </section>
  )
}

/** Creates an app: its name, the sites allowed to open the Klyro popup, and an optional webhook. */
function NewApp({ first, address, onCancel, onCreated }: { first: boolean; address: string; onCancel?: () => void; onCreated: (s: { title: string; key: string; webhookSecret?: string; appId?: string }) => void }) {
  const [name, setName] = useState('')
  const [orig, setOrig] = useState('')
  const [hook, setHook] = useState('')
  const [busy, setBusy] = useState(false)
  const create = async () => {
    setBusy(true)
    try {
      const r = await devApps.create(address, { name: name.trim(), origins: origins(orig), webhookUrl: hook.trim() || undefined })
      onCreated({ title: `${name.trim()} is ready`, key: r.apiKey, webhookSecret: r.webhookSecret, appId: r.id })
    } catch (e) {
      toast.error('Not created', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel label={first ? 'Create your first app' : 'New app'} aside={<Plus className="size-3.5 text-dim" />}>
      <form
        className="grid gap-6 p-5 md:grid-cols-[minmax(0,1fr)_14rem]"
        onSubmit={(e) => {
          e.preventDefault()
          if (name.trim().length >= 2 && !busy) create()
        }}
      >
        <div className="space-y-3">
          <Field label="Name" placeholder="Chess Arena" value={name} onChange={(e) => setName(e.target.value)} autoFocus={!first} />
          <Field label="Allowed origins" placeholder="https://chess.example, http://localhost:3000" value={orig} onChange={(e) => setOrig(e.target.value)} hint="Only these sites can open the Klyro popup. Not needed for naira only." />
          <Field label="Webhook URL (optional)" placeholder="https://chess.example/klyro" value={hook} onChange={(e) => setHook(e.target.value)} />
          <div className="flex gap-2 pt-1">
            <Button type="submit" variant="primary" disabled={busy || name.trim().length < 2}>
              {busy ? 'Creating…' : 'Create app'}
            </Button>
            {onCancel && (
              <Button type="button" variant="quiet" onClick={onCancel}>
                Cancel
              </Button>
            )}
          </div>
        </div>
        <div className="space-y-2 self-start rounded-xl bg-raise p-4 text-sm">
          <p className="font-medium">You get</p>
          <ul className="space-y-1.5 text-dim">
            <li>An API key for your server</li>
            <li>An app id for the Klyro popup</li>
            <li>A webhook secret to check events</li>
          </ul>
          <p className="pt-1 text-xs text-faint">The key is shown once.</p>
        </div>
      </form>
    </Panel>
  )
}

function AppCard({ app, address, onChange, onKey }: { app: DevApp; address: string; onChange: () => void; onKey: (key: string, kind?: 'read') => void }) {
  const [orig, setOrig] = useState(app.origins.join(', '))
  const [hook, setHook] = useState(app.webhookUrl ?? '')
  // Empty means the default: this developer's own Klyro wallet.
  const settledHere = app.settlementAddress === address
  const [settle, setSettle] = useState(settledHere ? '' : app.settlementAddress)
  const [usage, setUsage] = useState<Awaited<ReturnType<typeof devApps.usage>> | null>(null)
  useEffect(() => {
    devApps.usage(address, app.id).then(setUsage, () => {})
  }, [address, app.id])
  const byDay = new Map<string, number>()
  for (const d of usage?.days ?? []) if (d.metric !== 'payment') byDay.set(d.day, (byDay.get(d.day) ?? 0) + d.count)
  const days = Array.from({ length: 30 }, (_, i) => new Date(Date.now() - (29 - i) * 86_400_000).toISOString().slice(0, 10))
  const dirty = orig !== app.origins.join(', ') || hook !== (app.webhookUrl ?? '') || settle !== (settledHere ? '' : app.settlementAddress)
  return (
    <Panel label={app.name} aside={<span className="font-mono text-xs text-dim">{app.id}</span>}>
      <div className="grid gap-5 p-5 sm:grid-cols-2">
        <div className="space-y-3">
          <p className="flex items-center gap-2 text-sm">
            <KeyRound className="size-4 text-dim" /> <span className="font-mono">{app.keyPrefix}…</span>
          </p>
          <Field label="Allowed origins" value={orig} onChange={(e) => setOrig(e.target.value)} />
          <Field label="Webhook URL" value={hook} onChange={(e) => setHook(e.target.value)} />
          <WebhookSecret app={app} address={address} />
          <div className="space-y-1.5">
            <p className="micro">Read-only key</p>
            <div className="flex items-center gap-2 rounded-xl border border-line px-3 py-2">
              <span className="flex-1 font-mono text-xs text-dim">{app.readKeyPrefix ? `${app.readKeyPrefix}…` : 'None yet'}</span>
              <button
                type="button"
                onClick={() =>
                  (!app.readKeyPrefix || confirm(`Replace ${app.name}'s read-only key? The current one stops working at once.`)) &&
                  devApps.readKey(address, app.id).then(
                    (r) => (onKey(r.apiKey, 'read'), onChange()),
                    (e: Error) => toast.error('No key made', e.message),
                  )
                }
                className="inline-flex items-center gap-1 text-xs text-dim hover:text-fg"
              >
                <RefreshCw className="size-3.5" /> {app.readKeyPrefix ? 'Replace' : 'Create'}
              </button>
              {app.readKeyPrefix && (
                <button type="button" onClick={() => confirm('Remove the read-only key? It stops working at once.') && devApps.removeReadKey(address, app.id).then(onChange, (e: Error) => toast.error('Not removed', e.message))} className="inline-flex items-center gap-1 text-xs text-dim hover:text-fg">
                  <Trash2 className="size-3.5" /> Remove
                </button>
              )}
            </div>
            <p className="text-xs text-faint">GET calls only: lookups and status reads. Safe for a service that should never create requests or payouts.</p>
          </div>
          <label className="block">
            <span className="micro mb-1.5 block">Klyro's 0.5% on payments</span>
            <select
              value={app.feePaidBy}
              onChange={(e) =>
                devApps.update(address, app.id, { feePaidBy: e.target.value as 'merchant' | 'payer' }).then(
                  () => (toast.success('Saved', 'New payment requests use this. A request can still set feePaidBy.'), onChange()),
                  (err: Error) => toast.error('Not saved', err.message),
                )
              }
              className="h-11 w-full rounded-xl border border-line-strong bg-ink px-3 text-sm"
            >
              <option value="merchant">You pay it: taken from each payment (you receive 99.5%)</option>
              <option value="payer">The payer pays it: added on top (you receive 100%)</option>
            </select>
          </label>
          <Field label="Naira payouts go to (USDC)" placeholder="Your Klyro wallet (default), or a G… address with a USDC trustline" value={settle} onChange={(e) => setSettle(e.target.value.trim())} />
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={!dirty}
              onClick={() =>
                devApps.update(address, app.id, { origins: origins(orig), webhookUrl: hook.trim() || null, settlementAddress: settle || null }).then(
                  () => (toast.success('Saved'), onChange()),
                  (e: Error) => toast.error('Not saved', e.message),
                )
              }
            >
              Save
            </Button>
            <Button onClick={() => devApps.rotate(address, app.id).then((r) => onKey(r.apiKey), (e: Error) => toast.error('Not rotated', e.message))}>
              <RefreshCw className="size-4" /> Rotate key
            </Button>
            <Button variant="danger" onClick={() => confirm(`Delete ${app.name}? Its key stops working at once.`) && devApps.remove(address, app.id).then(onChange)}>
              <Trash2 className="size-4" />
            </Button>
          </div>
        </div>
        <div>
          <p className="micro mb-2">API calls, last 30 days</p>
          <Bars label={`${app.name} API calls per day`} format={(n) => `${n} calls`} bars={days.map((d) => ({ label: d.slice(5), v: byDay.get(d) ?? 0 }))} />
          {usage && (
            <dl className="mt-3 grid grid-cols-3 gap-2 text-sm">
              <div>
                <dt className="micro">Calls this month</dt>
                <dd className="font-mono">{usage.month.calls.toLocaleString()}</dd>
              </div>
              <div>
                <dt className="micro">Payment volume</dt>
                <dd className="font-mono">${usage.month.paymentVolumeUsd.toFixed(2)}</dd>
              </div>
              <div>
                <dt className="micro">Estimated bill</dt>
                <dd className="font-mono">${usage.month.estimateUsd.toFixed(2)}</dd>
              </div>
            </dl>
          )}
        </div>
      </div>
    </Panel>
  )
}

/** The webhook secret: hidden until asked for; rotating replaces it at once. */
function WebhookSecret({ app, address }: { app: DevApp; address: string }) {
  const [secret, setSecret] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async (f: () => Promise<{ webhookSecret: string }>, fail: string) => {
    setBusy(true)
    try {
      setSecret((await f()).webhookSecret)
      return true
    } catch (e) {
      toast.error(fail, (e as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }
  const rotate = () => {
    if (!confirm(`Replace ${app.name}'s webhook secret? Webhooks are signed with the new one from now on, so update your server right away.`)) return
    run(() => devApps.rotateWebhookSecret(address, app.id), 'Not rotated').then((ok) => ok && toast.success('New webhook secret', 'Put it in your server now.'))
  }
  return (
    <div className="space-y-1.5">
      <p className="micro">Webhook secret</p>
      <div className="flex items-center gap-2 rounded-xl border border-line px-3 py-2">
        {secret ? <CopyText value={secret} className="min-w-0 flex-1 font-mono text-xs break-all" /> : <span className="flex-1 font-mono text-xs text-dim">whsec_••••••••••••••••</span>}
        <button type="button" disabled={busy} onClick={() => (secret ? setSecret(null) : run(() => devApps.webhookSecret(address, app.id), 'Could not show it'))} className="inline-flex items-center gap-1 text-xs text-dim hover:text-fg">
          {secret ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />} {secret ? 'Hide' : 'Show'}
        </button>
        <button type="button" disabled={busy} onClick={rotate} className="inline-flex items-center gap-1 text-xs text-dim hover:text-fg">
          <RefreshCw className="size-3.5" /> Rotate
        </button>
      </div>
      <p className="text-xs text-faint">Verifies the X-Klyro-Signature header on webhooks. Keep it on your server.</p>
    </div>
  )
}

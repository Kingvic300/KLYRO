import { useEffect, useState } from 'react'
import { KeyRound, LayoutDashboard, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Bars } from '../../components/Charts'
import { SignInPrompt, StellarGate, usePrivate } from '../../components/StellarGate'
import { Button, CopyText, Empty, Field, PageHead, Panel, SkeletonPanel } from '../../components/ui'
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
  const [name, setName] = useState('')
  const [orig, setOrig] = useState('')
  const [hook, setHook] = useState('')
  const [secret, setSecret] = useState<{ title: string; key: string; webhookSecret?: string; appId?: string } | null>(null)
  if (list.needsSignIn) return <Panel label="Your apps"><SignInPrompt onSignIn={list.signIn} what="your apps" /></Panel>
  const pricing = list.data?.pricing
  return (
    <div className="space-y-5">
      {secret && (
        <Panel label={secret.title}>
          <div className="space-y-2 p-5 text-sm">
            <p className="text-warn">Copy these now. Klyro stores only a hash and can't show the key again.</p>
            {secret.appId && (
              <p>
                App id <CopyText value={secret.appId} />
              </p>
            )}
            <p>
              API key <CopyText value={secret.key} />
            </p>
            {secret.webhookSecret && (
              <p>
                Webhook secret <CopyText value={secret.webhookSecret} />
              </p>
            )}
            <Button variant="quiet" className="px-0" onClick={() => setSecret(null)}>
              I've saved them
            </Button>
          </div>
        </Panel>
      )}
      <div className="grid gap-5 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-5">
          {!list.data ? (
            <SkeletonPanel rows={2} />
          ) : list.data.items.length === 0 ? (
            <Panel>
              <Empty icon={<LayoutDashboard className="size-5" />} title="No apps yet">
                Create one to get an API key and an app id for the popup.
              </Empty>
            </Panel>
          ) : (
            list.data.items.map((a) => <AppCard key={a.id} app={a} address={address} onChange={list.reload} onKey={(key) => setSecret({ title: `New key for ${a.name}`, key })} />)
          )}
        </div>
        <Panel label="New app" aside={<Plus className="size-3.5 text-dim" />}>
          <div className="space-y-3 p-5">
            <Field label="Name" placeholder="Chess Arena" value={name} onChange={(e) => setName(e.target.value)} />
            <Field label="Allowed origins" placeholder="https://chess.example, http://localhost:3000" value={orig} onChange={(e) => setOrig(e.target.value)} hint="Only these sites can open the Klyro popup for this app." />
            <Field label="Webhook URL (optional)" placeholder="https://chess.example/klyro" value={hook} onChange={(e) => setHook(e.target.value)} />
            <Button
              variant="primary"
              className="w-full"
              disabled={name.trim().length < 2}
              onClick={async () => {
                try {
                  const r = await devApps.create(address, { name: name.trim(), origins: origins(orig), webhookUrl: hook.trim() || undefined })
                  setSecret({ title: `${name.trim()} is ready`, key: r.apiKey, webhookSecret: r.webhookSecret, appId: r.id })
                  setName('')
                  setOrig('')
                  setHook('')
                  list.reload()
                } catch (e) {
                  toast.error('Not created', (e as Error).message)
                }
              }}
            >
              Create app
            </Button>
            {pricing && (
              <div className="border-t border-line pt-3 text-xs text-dim">
                <p className="font-medium text-fg">Pricing</p>
                <p className="mt-1">
                  {pricing.freeCallsPerMonth.toLocaleString()} API calls a month free, then ${pricing.usdPer1kCalls} per 1,000. Payments through your requests: {pricing.paymentFeeBps / 100}% where permitted. Testnet use is never billed.
                </p>
              </div>
            )}
          </div>
        </Panel>
      </div>
    </div>
  )
}

function AppCard({ app, address, onChange, onKey }: { app: DevApp; address: string; onChange: () => void; onKey: (key: string) => void }) {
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

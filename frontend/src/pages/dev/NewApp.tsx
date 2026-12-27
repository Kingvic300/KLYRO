/** Making an app, and the keys it gives you, shown once. */
import { Busy } from '../../components/Spin'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Check, Copy } from 'lucide-react'
import { toast } from '../../components/Toast'
import { Button, Field, cx } from '../../components/ui'
import { devApps, myAddress } from '../../lib/stellar'
import { PageTitle } from './parts'

export interface FreshKey {
  appId: string
  title: string
  key: string
  /** The name to give it in the server's settings. */
  name: 'KLYRO_API_KEY' | 'KLYRO_READ_KEY'
  webhookSecret?: string
}

export function NewApp({ first, onCreated }: { first: boolean; onCreated: (k: FreshKey) => void }) {
  const go = useNavigate()
  const [name, setName] = useState('')
  const [hook, setHook] = useState('')
  const [busy, setBusy] = useState(false)
  const ready = name.trim().length >= 2
  const create = async () => {
    setBusy(true)
    try {
      const r = await devApps.create(myAddress()!, { name: name.trim(), origins: [], webhookUrl: hook.trim() || undefined })
      onCreated({ appId: r.id, title: `${name.trim()} is ready`, key: r.apiKey, name: 'KLYRO_API_KEY', webhookSecret: r.webhookSecret })
      go(`/console/apps/${r.id}`)
    } catch (e) {
      toast.error('Not created', (e as Error).message)
      setBusy(false)
    }
  }
  return (
    <>
      <PageTitle title={first ? 'Make your first app' : 'New app'}>An app is one product or website. It has its own API key.</PageTitle>
      <form
        className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]"
        onSubmit={(e) => {
          e.preventDefault()
          if (ready && !busy) create()
        }}
      >
        <div className="space-y-5 rounded-hero bg-panel p-6 shadow-[var(--k-shadow)] sm:p-8">
          <Field label="App name" placeholder="Chess Arena" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} hint="People see this name when they pay." />
          <Field label="Webhook URL (optional)" placeholder="https://chess.example/klyro" inputMode="url" value={hook} onChange={(e) => setHook(e.target.value)} hint="Klyro calls it when money moves. You can add it later." />
          <div className="flex flex-wrap gap-2 pt-2">
            <Button type="submit" variant="primary" className="h-12 px-7 text-base!" disabled={busy || !ready}>{busy ? <Busy>Making it…</Busy> : 'Create app'}</Button>
            {!first && <Button type="button" variant="quiet" className="h-12" onClick={() => go('/console')}>Cancel</Button>}
          </div>
        </div>
        <div className="theme-dark rounded-hero bg-panel p-6 text-fg sm:p-8">
          <p className="font-display text-xl font-semibold">You get</p>
          <dl className="mt-5 space-y-5">
            {[
              ['API key', 'klyro_live_••••••••', 'For your server. Shown once.'],
              ['Webhook secret', 'whsec_••••••••', 'Proves that a call came from Klyro.'],
              ['App id', 'app_••••••', 'Public. Opens the Klyro popup on your website.'],
            ].map(([k, v, note]) => (
              <div key={k}>
                <dt className="font-medium">{k}</dt>
                <dd className="mt-0.5 font-mono text-sm text-acid">{v}</dd>
                <dd className="mt-0.5 text-sm text-dim">{note}</dd>
              </div>
            ))}
          </dl>
        </div>
      </form>
    </>
  )
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      onClick={() =>
        navigator.clipboard.writeText(value).then(
          () => (setDone(true), setTimeout(() => setDone(false), 1600)),
          () => toast.error('Could not copy', 'Select the text and copy it yourself.'),
        )
      }
      className={cx('inline-flex h-11 shrink-0 items-center gap-2 rounded-full px-5 text-sm font-semibold transition-colors', done ? 'bg-mint/20 text-mint' : 'bg-raise text-fg hover:bg-line-strong')}
    >
      {done ? <Check className="size-4" /> : <Copy className="size-4" />} {done ? 'Copied' : label}
    </button>
  )
}

/** A new key, in full, until the person says it is saved. */
export function Fresh({ k, onDone }: { k: FreshKey; onDone: () => void }) {
  const rows = [
    ...(k.name === 'KLYRO_API_KEY' ? [['API key', k.key]] : [['Read-only key', k.key]]),
    ...(k.webhookSecret ? [['Webhook secret', k.webhookSecret]] : []),
  ] as [string, string][]
  const env = [`${k.name}=${k.key}`, ...(k.webhookSecret ? [`KLYRO_WEBHOOK_SECRET=${k.webhookSecret}`] : [])].join('\n')
  return (
    <section aria-label="Your new key" className="theme-dark mb-10 rounded-hero bg-panel p-6 text-fg sm:p-8">
      <h2 className="font-display text-2xl font-semibold tracking-tight">{k.title}</h2>
      <p className="mt-1 text-warn">Copy the key now. Klyro can't show it again.</p>
      <dl className="mt-6 divide-y divide-line border-y border-line">
        {rows.map(([name, v]) => (
          <div key={name} className="flex flex-wrap items-center gap-x-6 gap-y-3 py-4">
            <div className="min-w-0 flex-1 basis-64">
              <dt className="text-sm text-dim">{name}</dt>
              <dd className="mt-1 font-mono text-[15px] break-all sm:text-lg">{v}</dd>
            </div>
            <CopyButton value={v} label="Copy" />
          </div>
        ))}
      </dl>
      <div className="mt-6 flex flex-wrap gap-2">
        <Button variant="primary" className="h-11 px-6" onClick={onDone}>I've saved it</Button>
        <CopyButton value={env} label="Copy for .env" />
      </div>
    </section>
  )
}

/** One app: its keys, use, webhooks, the websites that may open the popup, who pays Klyro's fee and where payouts go, and its name. */
import { useState, type ReactNode } from 'react'
import { motion } from 'motion/react'
import { ArrowRight, Eye, EyeOff, Globe, X } from 'lucide-react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { Snippet } from '../../components/Snippet'
import { toast } from '../../components/Toast'
import { TokenLogo } from '../../components/TokenLogo'
import { Button, CopyText, Field, Segmented, Skeleton, cx } from '../../components/ui'
import { confirmed } from '../../lib/ids'
import { devApps, myAddress, type DevApp, type DevBilling } from '../../lib/stellar'
import { Deliveries } from './Deliveries'
import { Fresh, type FreshKey } from './NewApp'
import { FIRST_CALL, type Usage } from './Overview'
import { Problems } from './Problems'
import { UsageChart, type Metric } from './UsageChart'
import { AppTile, Figure, Setting, usd, useAsk } from './parts'

const TABS = [
  ['', 'Keys'],
  ['usage', 'Usage'],
  ['webhooks', 'Webhooks'],
  ['problems', 'Problems'],
  ['popup', 'Popup'],
  ['payments', 'Payments'],
  ['settings', 'Settings'],
] as const

/** Phones: the tabs are wider than the screen, so the open one slides into view. */
const intoView = (el: HTMLAnchorElement | null) => {
  const row = el?.parentElement
  if (el && row && row.scrollWidth > row.clientWidth) row.scrollLeft = el.offsetLeft - (row.clientWidth - el.offsetWidth) / 2
}

interface Props {
  apps: DevApp[]
  usage: Usage | null
  billing: DevBilling
  fresh: FreshKey | null
  setFresh: (k: FreshKey | null) => void
  onChange: () => void
}

export function AppPage(p: Props) {
  const { id, tab = '' } = useParams()
  const app = p.apps.find((a) => a.id === id)
  // Just made: the list has not caught up yet.
  if (!app && p.fresh?.appId === id) return <Fresh k={p.fresh!} onDone={() => p.setFresh(null)} />
  if (!app || !TABS.some(([t]) => t === tab)) return <Navigate to={app ? `/console/apps/${app.id}` : '/console'} replace />
  return <One key={app.id} app={app} tab={tab} {...p} />
}

function One({ app, tab, usage, billing, fresh, setFresh, onChange }: Props & { app: DevApp; tab: string }) {
  const save = async (body: Parameters<typeof devApps.update>[2], said = 'Saved', more?: string) => {
    try {
      // Changing where the money goes asks for the passkey again.
      await confirmed((address) => devApps.update(address, app.id, body))
      toast.success(said, more)
      onChange()
      return true
    } catch (e) {
      toast.error('Not saved', (e as Error).message)
      return false
    }
  }
  const page: Record<string, ReactNode> = {
    '': <Keys app={app} setFresh={setFresh} onChange={onChange} />,
    usage: <Use app={app} usage={usage} />,
    webhooks: <Webhooks app={app} save={save} />,
    problems: <Problems app={app} />,
    popup: <Popup app={app} save={save} />,
    payments: <Payments app={app} billing={billing} save={save} />,
    settings: <Settings app={app} save={save} onChange={onChange} />,
  }
  return (
    <>
      <header className="flex items-center gap-4 sm:gap-5">
        <AppTile name={app.name} className="size-14 rounded-2xl text-2xl sm:size-16 sm:text-3xl" />
        <div className="min-w-0">
          <h1 className="truncate font-display text-3xl font-semibold tracking-tight sm:text-5xl">{app.name}</h1>
          <CopyText value={app.id} className="mt-1 max-w-full text-dim" />
        </div>
      </header>
      <nav aria-label={app.name} className="mt-6 mb-10 flex gap-6 overflow-x-auto border-b border-line [scrollbar-width:none] max-sm:-mx-5 max-sm:px-5">
        {TABS.map(([t, label]) => (
          <Link key={t} ref={t === tab ? intoView : undefined} to={`/console/apps/${app.id}${t && `/${t}`}`} aria-current={t === tab ? 'page' : undefined} className={cx('relative flex h-12 shrink-0 items-center text-[15px] font-medium transition-colors', t === tab ? 'text-fg' : 'text-dim hover:text-fg')}>
            {label}
            {t === tab && <motion.span layoutId="app-tab" className="absolute inset-x-0 bottom-0 h-[3px] rounded-t-full bg-acid" transition={{ type: 'spring', stiffness: 500, damping: 40 }} />}
          </Link>
        ))}
      </nav>
      {fresh?.appId === app.id && <Fresh k={fresh} onDone={() => setFresh(null)} />}
      <div>{page[tab]}</div>
    </>
  )
}

type Save = (body: Parameters<typeof devApps.update>[2], said?: string, more?: string) => Promise<boolean>

/** A value in a bordered row with its actions at the end. */
function Line({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border border-line-strong bg-panel px-4 py-2">
      <div className="min-w-0 flex-1 basis-40">{children}</div>
      {actions && <div className="flex shrink-0 flex-wrap gap-1">{actions}</div>}
    </div>
  )
}
const act = 'h-9! px-3! text-sm'

function Keys({ app, setFresh, onChange }: { app: DevApp; setFresh: (k: FreshKey) => void; onChange: () => void }) {
  const { ask, asking } = useAsk()
  const show = (k: FreshKey) => {
    setFresh(k)
    onChange()
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }
  const readKey = () => devApps.readKey(myAddress()!, app.id).then((r) => show({ appId: app.id, title: 'Your read-only key', key: r.apiKey, name: 'KLYRO_READ_KEY' }))
  return (
    <>
      <Setting title="API key" text="Full access: it can take payments and send payouts. Keep it on your server.">
        <Line actions={<Button variant="quiet" className={act} onClick={() => ask({ title: 'Replace the API key?', body: `${app.name}'s current key stops working at once. Calls from your server fail until you put the new key there.`, yes: 'Replace key', run: () => devApps.rotate(myAddress()!, app.id).then((r) => show({ appId: app.id, title: 'Your new API key', key: r.apiKey, name: 'KLYRO_API_KEY' })) })}>Replace</Button>}>
          <span className="font-mono text-[15px]">{app.keyPrefix}••••••••</span>
        </Line>
        <p className="mt-2 text-sm text-dim">Lost it? Klyro can't show it again. Replace it.</p>
      </Setting>
      <Setting title="Read-only key" text="It can look things up, and nothing else. Good for reports and dashboards.">
        <Line
          actions={
            app.readKeyPrefix ? (
              <>
                <Button variant="quiet" className={act} onClick={() => ask({ title: 'Replace the read-only key?', body: 'The current one stops working at once.', yes: 'Replace key', run: readKey })}>Replace</Button>
                <Button variant="quiet" className={cx(act, 'text-bad')} onClick={() => ask({ title: 'Remove the read-only key?', body: 'It stops working at once. You can make another later.', yes: 'Remove key', run: () => devApps.removeReadKey(myAddress()!, app.id).then(onChange) })}>Remove</Button>
              </>
            ) : (
              <Button className={act} onClick={() => readKey().catch((e: Error) => toast.error('No key made', e.message))}>Make one</Button>
            )
          }
        >
          {app.readKeyPrefix ? <span className="font-mono text-[15px]">{app.readKeyPrefix}••••••••</span> : <span className="text-dim">None yet</span>}
        </Line>
      </Setting>
      <Setting title="Check your key" text="This reads today's naira rate. It moves no money.">
        <Snippet tabs={FIRST_CALL} />
      </Setting>
      {asking}
    </>
  )
}

function Use({ app, usage }: { app: DevApp; usage: Usage | null }) {
  const [metric, setMetric] = useState<Metric>('transactions')
  const u = usage?.[app.id]
  if (!u) return <div role="status" aria-label="Loading"><Skeleton className="h-10 w-40" /><Skeleton className="mt-8 h-[220px] w-full" /></div>
  return (
    <>
      <section aria-label="Last 30 days" className="rounded-hero bg-panel p-6 shadow-[var(--k-shadow)] sm:p-8">
        <UsageChart usage={[u]} metric={metric} what={app.name}>
          <Segmented value={metric} onChange={setMetric} options={[{ value: 'transactions', label: 'Transactions' }, { value: 'volume', label: 'Volume' }, { value: 'calls', label: 'API calls' }]} />
        </UsageChart>
      </section>
      <h2 className="mt-10 font-display text-2xl font-semibold tracking-tight">This month</h2>
      <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-8 lg:grid-cols-4">
        <Figure label="Transactions" value={u.month.transactions.toLocaleString()} />
        <Figure label="Payment volume" value={usd(u.month.paymentVolumeUsd)} />
        <Figure label="API calls" value={u.month.calls.toLocaleString()} note="Free" />
        <Figure label="Klyro's fees, about" value={usd(u.month.estimateUsd)} note="Already taken from the payments" />
      </dl>
    </>
  )
}

const EVENTS = [
  ['payment.confirmed', 'A payment request was paid'],
  ['payment.refunded', 'A refund was delivered'],
  ['naira.order.<status>', 'A naira order changed. delivered means the USDC has arrived'],
  ['naira.payout.<status>', 'A bank payout changed'],
  ['klyro.payout.<status>', 'A payout to a Klyro user changed'],
  ['cashout.<status>', 'A cash-out from your popup changed'],
  ['swap.<status>', 'A swap you opened changed'],
  ['bill.<status>', 'A bill you opened changed'],
  ['schedule.<event>', 'A repeating payment was approved, paid, failed or ended'],
]

function Webhooks({ app, save }: { app: DevApp; save: Save }) {
  const [url, setUrl] = useState(app.webhookUrl ?? '')
  const [secret, setSecret] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { ask, asking } = useAsk()
  const next = url.trim() || null
  const reveal = async () => {
    if (secret) return setSecret(null)
    setBusy(true)
    try {
      setSecret((await devApps.webhookSecret(myAddress()!, app.id)).webhookSecret)
    } catch (e) {
      toast.error('Could not show it', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Setting title="Where Klyro calls" text="An https address on your server. If it doesn't answer, Klyro keeps trying for three days and emails you.">
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            setBusy(true)
            await save({ webhookUrl: next }, next ? 'Webhook saved' : 'Webhook removed')
            setBusy(false)
          }}
          className="flex flex-col gap-3 sm:flex-row sm:items-end"
        >
          <Field label="Webhook URL" placeholder="https://chess.example/klyro" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} className="flex-1" />
          <Button type="submit" variant="primary" className="h-11.5 px-6" busy={busy} disabled={busy || next === app.webhookUrl}>{!next && app.webhookUrl ? 'Remove' : 'Save'}</Button>
        </form>
      </Setting>
      <Setting title="Secret" text="Use it to check that a call came from Klyro. Keep it on your server.">
        <Line
          actions={
            <>
              <Button variant="quiet" className={act} disabled={busy} onClick={reveal}>{secret ? <EyeOff className="size-4" /> : <Eye className="size-4" />} {secret ? 'Hide' : 'Show'}</Button>
              <Button variant="quiet" className={act} onClick={() => ask({ title: 'Replace the webhook secret?', body: 'Klyro signs with the new one from now on. Your server will refuse webhooks until you put it there.', yes: 'Replace secret', run: () => devApps.rotateWebhookSecret(myAddress()!, app.id).then((r) => (setSecret(r.webhookSecret), toast.success('New webhook secret', 'Put it on your server now.'))) })}>Replace</Button>
            </>
          }
        >
          {secret ? <CopyText value={secret} className="max-w-full text-[15px]" /> : <span className="font-mono text-[15px]">whsec_••••••••</span>}
        </Line>
      </Setting>
      <Setting title="Sent to your server" text="Newest first. Fixed your server? Send the failed ones again.">
        <Deliveries app={app} />
      </Setting>
      <Setting title="What you get" text={<>Each call holds the event and its data. <a href="/docs/webhooks" target="_blank" rel="noreferrer" className="font-medium text-fg underline decoration-line-strong underline-offset-4">How to check the signature</a></>}>
        <dl className="divide-y divide-line border-y border-line">
          {EVENTS.map(([name, when]) => (
            <div key={name} className="grid gap-x-6 py-3 sm:grid-cols-2">
              <dt className="font-mono text-sm">{name}</dt>
              <dd className="text-dim">{when}</dd>
            </div>
          ))}
        </dl>
      </Setting>
      {asking}
    </>
  )
}

/** The server's own rule: a scheme, a host and an optional port, with no path. */
const ORIGIN = /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/i
const MAX_SITES = 10

function Popup({ app, save }: { app: DevApp; save: Save }) {
  const [site, setSite] = useState('')
  const [busy, setBusy] = useState(false)
  const want = site.trim().replace(/\/+$/, '')
  const why = !ORIGIN.test(want) ? 'Write it like https://chess.example, with no page after it' : app.origins.includes(want) ? 'That website is already on the list' : app.origins.length >= MAX_SITES ? `Up to ${MAX_SITES} websites. Remove one first` : ''
  const set = async (origins: string[], said: string) => {
    setBusy(true)
    const ok = await save({ origins }, said)
    setBusy(false)
    return ok
  }
  return (
    <>
      <Setting title="Your websites" text="Only these can open the Klyro popup. You don't need this for naira or payment links.">
        <form
          className="flex flex-col gap-3 sm:flex-row sm:items-end"
          onSubmit={async (e) => {
            e.preventDefault()
            if (why) return toast.info(why)
            if (await set([...app.origins, want], 'Website added')) setSite('')
          }}
        >
          <Field label="Website" placeholder="https://chess.example" inputMode="url" value={site} onChange={(e) => setSite(e.target.value)} className="flex-1" />
          <Button type="submit" variant="primary" className="h-11.5 px-6" busy={busy} disabled={busy || !want}>Add</Button>
        </form>
        {app.origins.length ? (
          <ul className="mt-5 divide-y divide-line border-y border-line">
            {app.origins.map((o) => (
              <li key={o} className="flex min-h-13 items-center gap-3">
                <Globe className="size-[18px] shrink-0 text-dim" />
                <span className="min-w-0 flex-1 truncate font-mono text-sm">{o}</span>
                <button type="button" disabled={busy} onClick={() => set(app.origins.filter((x) => x !== o), 'Website removed')} aria-label={`Remove ${o}`} className="grid size-11 place-items-center rounded-full text-dim hover:bg-raise hover:text-bad"><X className="size-4" /></button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-5 text-dim">No websites yet, so the popup won't open for this app.</p>
        )}
      </Setting>
      <Setting title="App id" text="Public. Your website sends it when it opens the popup.">
        <Line><CopyText value={app.id} className="max-w-full text-[15px]" /></Line>
        <a href="/docs/popup" target="_blank" rel="noreferrer" className="mt-4 inline-flex items-center gap-2 font-semibold underline decoration-line-strong underline-offset-4 hover:decoration-fg">How to open the popup <ArrowRight className="size-4" /></a>
      </Setting>
    </>
  )
}

function Payments({ app, billing, save }: { app: DevApp; billing: DevBilling; save: Save }) {
  const mine = app.settlementAddress === myAddress()
  const [to, setTo] = useState(mine ? '' : app.settlementAddress)
  const [busy, setBusy] = useState(false)
  const pct = billing.pricing.paymentFeeBps / 100
  const next = to.trim() || null
  const fees = [
    { v: 'merchant', title: 'You pay it', a: 100, b: 100 - pct },
    { v: 'payer', title: 'The payer pays it', a: 100 + pct, b: 100 },
  ] as const
  return (
    <>
      <Setting title={`Who pays Klyro's ${pct}%`} text="For payment requests. One request can still choose for itself with feePaidBy.">
        <div role="radiogroup" aria-label="Who pays the fee" className="grid gap-3 sm:grid-cols-2">
          {fees.map((f) => {
            const on = app.feePaidBy === f.v
            return (
              <button key={f.v} type="button" role="radio" aria-checked={on} onClick={() => !on && save({ feePaidBy: f.v }, 'Saved', 'New payment requests use this.')} className={cx('rounded-3xl border-2 p-5 text-left transition-colors', on ? 'border-acid bg-panel' : 'border-line hover:border-line-strong')}>
                <span className="flex items-center justify-between gap-3 text-lg font-semibold">{f.title}<span aria-hidden className={cx('size-5 rounded-full border-2', on ? 'border-[6px] border-acid' : 'border-line-strong')} /></span>
                <span className="mt-4 flex items-center gap-2 text-dim"><TokenLogo symbol="USDC" network="Stellar" className="size-6" /> On a 100 USDC request</span>
                <span className="mt-1 block">They pay <b className="font-semibold">{f.a}</b>, you receive <b className="font-semibold">{f.b}</b></span>
              </button>
            )
          })}
        </div>
      </Setting>
      <Setting title="Where your own money goes" text={<>USDC comes here from naira orders with <code className="font-mono text-sm">settle: {'{'} to: 'app' {'}'}</code>, and when Klyro can't deliver or pay out and sends the money back. An order that names a customer's address pays them, not you.</>}>
        <form
          className="flex flex-col gap-3 sm:flex-row sm:items-end"
          onSubmit={async (e) => {
            e.preventDefault()
            setBusy(true)
            await save({ settlementAddress: next })
            setBusy(false)
          }}
        >
          <Field label="Stellar address" placeholder="Your Klyro account" value={to} onChange={(e) => setTo(e.target.value.trim())} className="flex-1 [&_input]:font-mono" />
          <Button type="submit" variant="primary" className="h-11.5 px-6" busy={busy} disabled={busy || next === (mine ? null : app.settlementAddress)}>Save</Button>
        </form>
        <p className="mt-2 text-sm text-dim">{mine ? 'Now: your own Klyro account.' : 'Clear it to use your own Klyro account.'} A G… address needs a USDC trustline first. We ask for your passkey, and email you when it changes.</p>
      </Setting>
    </>
  )
}

function Settings({ app, save, onChange }: { app: DevApp; save: Save; onChange: () => void }) {
  const [name, setName] = useState(app.name)
  const { ask, asking } = useAsk()
  const go = useNavigate()
  return (
    <>
      <Setting title="Name" text="People see it when they pay.">
        <form
          className="flex flex-col gap-3 sm:flex-row sm:items-end"
          onSubmit={(e) => {
            e.preventDefault()
            save({ name: name.trim() })
          }}
        >
          <Field label="App name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} className="flex-1" />
          <Button type="submit" variant="primary" className="h-11.5 px-6" disabled={name.trim().length < 2 || name.trim() === app.name}>Save</Button>
        </form>
        <p className="mt-2 text-sm text-dim">Made on {new Date(app.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}.</p>
      </Setting>
      <Setting title="Delete this app" text="Its keys stop working at once. This can't be undone.">
        <Button variant="danger" className="h-11 px-6" onClick={() => ask({ title: `Delete ${app.name}?`, body: 'Its keys stop working at once, and it leaves the console. This can\'t be undone.', yes: 'Delete app', run: () => devApps.remove(myAddress()!, app.id).then(() => (toast.success(`${app.name} deleted`), go('/console'), onChange())) })}>Delete app</Button>
      </Setting>
      {asking}
    </>
  )
}

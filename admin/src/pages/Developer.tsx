/** One developer's page: what they bring to Klyro, their customers, the wallets made in their apps, what fails for them, and their keys. */
import { Link, useParams } from 'react-router-dom'
import { useState } from 'react'
import { ArrowLeft, ChevronDown, CircleCheck, Globe, Mail } from 'lucide-react'
import { api, type Developer, type Holding } from '../lib/api'
import { useAdmin } from '../lib/context'
import { ago, num, short, when } from '../lib/format'
import { can } from '../lib/roles'
import { Trend } from '../components/Chart'
import { confirm } from '../components/Confirm'
import { NetworkLogo, TokenLogo } from '../components/TokenLogo'
import { TxList } from '../components/TxList'
import { Button, Card, CopyText, Empty, ErrorBox, Pill, Sk, SkList, cx, toast, useLoad } from '../components/ui'
import { DevMark, callsOf, devName, total, used } from './Developers'
import { Avatar, displayName } from './Users'

type App = Developer['apps'][number]
/** What each counted call is, in words. Calls and reads have their own place. */
const METRIC: Record<string, string> = {
  naira_customer: 'People checked for naira',
  naira_order: 'Naira purchases started',
  naira_payout: 'Naira payouts',
  klyro_payout: 'Payouts to Klyro wallets',
  payment_request: 'Payment requests made',
  payment: 'Payments received',
  refund: 'Refunds',
  swap: 'Swaps',
  bill: 'Bills',
  schedule: 'Schedules',
  connect: 'Sign-ins with Klyro',
  sign: 'Messages signed',
  session: 'Spending limits given',
  share: 'Balances shared',
  verify: 'Signatures checked',
  read: 'Reads',
}

export default function DeveloperPage() {
  const { owner = '' } = useParams()
  const d = useLoad(() => api.developers(), [owner])
  const x = d.data?.items.find((i) => i.owner === owner)
  const back = (
    <Link to="/developers" className="mb-5 inline-flex h-10 items-center gap-2 rounded-full bg-raise pr-4.5 pl-3.5 text-sm font-semibold hover:bg-line-strong">
      <ArrowLeft className="size-4" /> Developers
    </Link>
  )
  if (d.error) return (<>{back}<ErrorBox error={d.error} onRetry={d.reload} /></>)
  if (!d.data) return (<>{back}<Sk className="h-96 w-full !rounded-3xl" /></>)
  if (!x) return (<>{back}<Empty text="There is no developer with this wallet." /></>)

  const calls = callsOf(x)
  const failures = x.apps.flatMap((a) => a.failures.map((f) => ({ ...f, app: a.name }))).sort((a, b) => b.last_at.localeCompare(a.last_at))
  const ids = x.apps.filter((a) => a.wallets).length
  const facts = [
    { label: 'Wallets created', value: total(x, (a) => a.wallets), note: `${total(x, (a) => a.wallets30)} in the last 30 days` },
    { label: 'API calls', value: calls.reduce((n, c) => n + c.n, 0), note: 'in the last 30 days' },
    { label: 'Failed calls', value: failures.reduce((n, f) => n + f.count, 0), note: 'in the last 7 days' },
    { label: 'Naira orders', value: total(x, (a) => used(a, 'naira_order')), note: 'in the last 30 days' },
  ]
  return (
    <>
      {back}
      <section className="night overflow-hidden">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-4 p-6 sm:p-8">
          <DevMark x={x} className="size-16 rounded-2xl text-3xl" />
          <div className="min-w-0 flex-1 basis-52">
            <h1 className="font-display text-3xl leading-tight font-semibold tracking-[-0.03em] [overflow-wrap:anywhere] sm:text-4xl">{devName(x)}</h1>
            <p className="mt-1 text-[15px] text-dim">
              {x.contact && x.company ? `${x.contact}, ` : ''}
              {x.approved_at ? `access since ${when(x.approved_at)}` : 'access from before requests were recorded'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2.5">
            {x.email && (
              <a href={`mailto:${x.email}`} className={LINK}>
                <Mail className="size-4" /> Email them
              </a>
            )}
            {x.website && /^https?:\/\//.test(x.website) && (
              <a href={x.website} target="_blank" rel="noreferrer" className={LINK}>
                <Globe className="size-4" /> Website
              </a>
            )}
          </div>
        </div>
        <dl className="grid grid-cols-2 border-t border-line lg:grid-cols-4">
          {facts.map((f) => (
            <div key={f.label} className="border-line p-5 odd:border-r sm:px-8 sm:py-6 [&:nth-child(n+3)]:border-t lg:border-r lg:last:border-r-0 lg:[&:nth-child(n+3)]:border-t-0">
              <dt className="text-sm text-dim">{f.label}</dt>
              <dd className="mt-2 text-3xl leading-none font-semibold tracking-[-0.03em] num sm:text-[40px]">{f.value.toLocaleString()}</dd>
              <dd className="mt-2.5 text-sm text-dim">{f.note}</dd>
            </div>
          ))}
        </dl>
        <div className="border-t border-line p-6 sm:p-8">
          <h2 className="mb-4 text-sm font-medium text-dim">API calls by day</h2>
          <Trend series={calls} height={150} />
        </div>
      </section>

      <div className="mt-6 grid items-start gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-6">
          <Customers owner={owner} many={x.apps.length > 1} />
          <Wallets owner={owner} many={ids > 1} />
          <Card title="What fails for them" aside={<span className="text-sm text-dim">Last 7 days</span>}>
            {!failures.length ? (
              <p className="flex items-center gap-2.5 px-5 pt-1 pb-6 text-[15px] text-dim">
                <CircleCheck className="size-5 text-mint" /> No call of theirs failed.
              </p>
            ) : (
              <ul className="divide-y divide-line">
                {failures.map((f) => (
                  <li key={`${f.app}${f.method}${f.path}${f.status}${f.code}`} className="flex gap-4 px-5 py-4">
                    <span className="grid h-9 min-w-9 shrink-0 place-items-center rounded-full bg-bad/10 px-2 font-semibold text-bad num" title={`${f.count} times`}>
                      {f.count}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[15px] leading-snug font-medium [overflow-wrap:anywhere]">{f.reason ?? 'No reason was recorded.'}</p>
                      <p className="mt-1 text-sm text-dim [overflow-wrap:anywhere]">
                        {f.method} {f.path.replace('/v1/connect', '')}, answered {f.status}
                        {f.code ? ` ${f.code}` : ''}
                      </p>
                    </div>
                    <span className="shrink-0 text-sm text-dim">{ago(f.last_at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="min-w-0 space-y-6">
          {x.apps.map((a) => (
            <AppCard key={a.id} a={a} owner={x.owner} changed={d.reload} />
          ))}
          {!x.apps.length && (
            <Card title="Apps">
              <p className="px-5 pt-1 pb-6 text-[15px] text-dim">They have access but have not made an app yet.</p>
            </Card>
          )}
          <Card title="About them">
            <dl className="space-y-4 px-5 pt-1 pb-6">
              {x.use_case && <Fact k="Building">{x.use_case}</Fact>}
              {x.email && (
                <Fact k="Email">
                  <CopyText value={x.email} />
                </Fact>
              )}
              <Fact k="Their wallet">{x.owner.startsWith('C') ? <Link to={`/users/${x.owner}`} className="font-semibold text-acid-ink hover:underline">{short(x.owner)}</Link> : <CopyText value={x.owner} display={short(x.owner)} />}</Fact>
              {/* Prepaid balances ended on 2026-12-24. One still above zero is the developer's money. */}
              {Number(x.balance_usd) > 0 && <Fact k="Old balance to give back">${num(x.balance_usd, 2)}</Fact>}
              {!!x.topups.length && <Fact k="Latest top-ups">{x.topups.map((t) => `$${num(t.usd, 2)} ${ago(t.created_at)}`).join(', ')}</Fact>}
            </dl>
          </Card>
        </div>
      </div>
    </>
  )
}

const LINK = 'inline-flex h-10 items-center gap-2 rounded-full bg-raise px-4.5 text-sm font-semibold hover:bg-line-strong'

const Fact = ({ k, children }: { k: string; children: React.ReactNode }) => (
  <div className="min-w-0">
    <dt className="text-sm text-dim">{k}</dt>
    <dd className="mt-1 text-[15px] leading-relaxed [overflow-wrap:anywhere]">{children}</dd>
  </div>
)

/** The coins of one address, as amounts with logos. Every coin at zero is left out; none at all reads as empty. */
function Coins({ h, className }: { h: Pick<Holding, 'assets' | 'error'>; className?: string }) {
  if (!h.assets) return <span className={cx('text-sm', h.error ? 'text-bad' : 'text-dim', className)}>{h.error ? `Could not read: ${h.error}` : 'No account yet'}</span>
  const held = h.assets.filter((a) => Number(a.amount) > 0)
  if (!held.length) return <span className={cx('text-sm text-dim', className)}>Empty</span>
  return (
    <span className={cx('flex flex-wrap gap-x-4 gap-y-1', className)}>
      {held.map((a) => (
        <span key={a.asset} className="inline-flex items-center gap-1.5 text-[15px] font-semibold num">
          <TokenLogo symbol={a.asset} className="size-4.5" />
          {num(a.amount, 7)} <span className="font-medium text-dim">{a.asset}</span>
        </span>
      ))}
    </span>
  )
}

/** What a Stellar account holds now. Read on its own, so a slow network never holds up the page. */
function Balance({ address, className }: { address: string; className?: string }) {
  const b = useLoad(() => api.balance(address), [address])
  if (b.error) return <span className={cx('text-sm text-bad', className)}>Balance could not be read</span>
  return b.data ? <Coins h={b.data} className={className} /> : <Sk className={cx('h-5 w-28', className)} />
}

/** A customer's money, as far as Klyro can see it. The app keeps their balance, so this says where each naira purchase went. */
function CustomerMoney({ app, customer }: { app: string; customer: string }) {
  const b = useLoad(() => api.customerBalance(app, customer), [app, customer])
  if (b.error) return <ErrorBox error={b.error} onRetry={b.reload} />
  if (!b.data) return <SkList rows={1} avatar={false} />
  const { wallets, sentTo, paidToApp, app: name } = b.data
  const row = (h: Holding, note: string) => (
    <li key={h.chain + h.network + h.address + note} className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
      <NetworkLogo network={h.chain === 'evm' ? h.network : h.chain} className="size-6 shrink-0" />
      <span className="min-w-0 flex-1 basis-40">
        <span className="block text-[15px] font-medium">{h.name}</span>
        <span className="block text-sm text-dim">
          {note} {h.address && <CopyText value={h.address} display={short(h.address)} />}
        </span>
      </span>
      <Coins h={h} />
    </li>
  )
  return (
    <div className="space-y-4 px-5 py-4">
      <p className="text-sm text-dim">Balance</p>
      {wallets.map((w) => (
        <div key={w.address}>
          <p className="mb-3 text-[15px]">
            They also have their own Klyro wallet. <Link to={`/users/${w.address}`} className="font-semibold text-acid-ink hover:underline">Open it</Link>
          </p>
          <ul className="space-y-3">{w.holdings.filter((h) => h.address).map((h) => row(h, 'Their wallet'))}</ul>
        </div>
      ))}
      {!!sentTo.length && <ul className="space-y-3">{sentTo.map((s) => row(s, `${s.orders === 1 ? '1 purchase' : `${s.orders} purchases`} sent to`))}</ul>}
      {paidToApp.orders > 0 && (
        <p className="text-[15px] leading-relaxed">
          <span className="font-semibold num">{num(paidToApp.usdc, 7)} USDC</span> from {paidToApp.orders === 1 ? '1 purchase' : `${paidToApp.orders} purchases`} was paid to {name}’s account, not to the customer. Ask {name} whether it was passed on.
        </p>
      )}
      {!wallets.length && !sentTo.length && (
        <p className="text-[15px] text-dim">No Klyro wallet is known for them. Klyro can’t see what they hold inside {name}.</p>
      )}
    </div>
  )
}

/** People this developer registered for naira. They pay inside the developer's app, and most have no Klyro wallet. */
function Customers({ owner, many }: { owner: string; many: boolean }) {
  const c = useLoad(() => api.browse('connect_customers', { filters: { developer: owner }, limit: 8 }), [owner])
  const [open, setOpen] = useState('')
  const all = `/r/connect_customers?f.developer=${encodeURIComponent(owner)}`
  return (
    <Card title="Customers" aside={!!c.data?.total && <Link to={all} className="text-sm font-semibold text-acid-ink hover:underline">{c.data.total > 8 ? `See all ${c.data.total.toLocaleString()}` : 'Open as a table'}</Link>}>
      {c.error ? (
        <ErrorBox error={c.error} onRetry={c.reload} />
      ) : !c.data ? (
        <SkList rows={3} />
      ) : !c.data.items.length ? (
        <p className="max-w-lg px-5 pt-1 pb-6 text-[15px] text-dim">None yet. People they register to pay or receive naira show here, with their identity check and orders.</p>
      ) : (
        <ul className="divide-y divide-line">
          {c.data.items.map((u) => {
            const key = `${String(u.app_id)}:${String(u.customer_ref)}`
            const name = `${String(u.first_name)} ${String(u.last_name)}`
            const orders = Number(u.orders)
            const shown = open === key
            const count = orders === 1 ? '1 order' : `${orders.toLocaleString()} orders`
            const note = Number(u.completed_ngn) > 0 ? `₦${num(u.completed_ngn, 0)} completed` : `added ${ago(u.created_at)}`
            return (
              <li key={key}>
                <button onClick={() => setOpen(shown ? '' : key)} aria-expanded={shown} className="flex w-full items-center gap-4 px-5 py-3.5 text-left transition-colors hover:bg-raise/45">
                  <Avatar u={{ address: key, name }} />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      <span className="text-[15px] font-semibold [overflow-wrap:anywhere]">{name}</span>
                      <Pill tone={u.verified_at ? 'ok' : 'warn'}>{u.verified_at ? 'NIN checked' : 'NIN not passed'}</Pill>
                    </span>
                    <span className="mt-0.5 block truncate text-sm text-dim">
                      {String(u.email)}
                      {many && `, from ${String(u.app)}`}
                    </span>
                    <span className="mt-0.5 block text-sm num sm:hidden">
                      {count}, {note}
                    </span>
                  </span>
                  <span className="hidden shrink-0 text-right text-sm sm:block">
                    <span className="block font-medium num">{count}</span>
                    <span className="block text-dim num">{note}</span>
                  </span>
                  <ChevronDown className={cx('size-4 shrink-0 text-dim transition-transform', shown && 'rotate-180')} />
                </button>
                {shown && <Customer app={String(u.app_id)} customer={String(u.customer_ref)} phone={String(u.phone)} added={u.created_at} checked={u.verified_at} />}
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}

/** A customer's details and every order they made in that app. */
function Customer({ app, customer, phone, added, checked }: { app: string; customer: string; phone: string; added: unknown; checked: unknown }) {
  const t = useLoad(() => api.transactions({ app, customer, limit: 50 }), [app, customer])
  return (
    <div className="border-t border-line bg-raise/35">
      <dl className="grid gap-4 px-5 py-4 sm:grid-cols-2">
        <Fact k="Their ID in the app"><CopyText value={customer} /></Fact>
        <Fact k="Phone"><CopyText value={phone} /></Fact>
        <Fact k="Registered">{when(added)}</Fact>
        <Fact k="NIN check">{checked ? `Passed ${when(checked)}` : 'Not passed, so they can’t order yet'}</Fact>
      </dl>
      <div className="border-t border-line">
        <CustomerMoney app={app} customer={customer} />
      </div>
      <div className="border-t border-line">
        {t.error ? <ErrorBox error={t.error} onRetry={t.reload} /> : !t.data ? <SkList rows={2} /> : t.data.items.length ? <TxList items={t.data.items} changed={t.reload} /> : <p className="px-5 py-5 text-[15px] text-dim">No orders yet.</p>}
      </div>
    </div>
  )
}

/** People who made their Klyro wallet inside one of this developer's apps. */
function Wallets({ owner, many }: { owner: string; many: boolean }) {
  const w = useLoad(() => api.browse('app_wallets', { filters: { developer: owner }, limit: 8 }), [owner])
  const all = `/r/app_wallets?f.developer=${encodeURIComponent(owner)}`
  return (
    <Card title="Wallets created in their apps" aside={!!w.data?.total && <Link to={all} className="text-sm font-semibold text-acid-ink hover:underline">{w.data.total > 8 ? `See all ${w.data.total.toLocaleString()}` : 'Open as a table'}</Link>}>
      {w.error ? (
        <ErrorBox error={w.error} onRetry={w.reload} />
      ) : !w.data ? (
        <SkList rows={4} />
      ) : !w.data.items.length ? (
        <p className="max-w-lg px-5 pt-1 pb-6 text-[15px] text-dim">None yet. When someone makes a wallet in the Klyro window their app opens, it shows here. People who only pay naira are under Customers.</p>
      ) : (
        <ul className="divide-y divide-line">
          {w.data.items.map((u) => (
            <li key={String(u.address)}>
              <Link to={`/users/${String(u.address)}`} className="flex items-center gap-4 px-5 py-3 transition-colors hover:bg-raise/45">
                <Avatar u={u} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-semibold">{displayName(u)}</span>
                  <span className="block truncate text-sm text-dim">
                    {short(String(u.address))}
                    {many && `, from ${String(u.app)}`}
                  </span>
                  <Balance address={String(u.address)} className="mt-1.5" />
                </span>
                <span className="shrink-0 text-right text-sm">
                  <span className="block font-medium">Joined {ago(u.created_at)}</span>
                  <span className="block text-dim">{u.last_active_at ? `active ${ago(u.last_active_at)}` : 'not used yet'}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

/** One app: what it did, its settings, and the switch that stops it. */
function AppCard({ a, owner, changed }: { a: App; owner: string; changed: () => void }) {
  const { role } = useAdmin()
  const revoke = async () => {
    if (!(await confirm({ title: `Revoke ${a.name}’s key?`, body: 'Every call from this app fails from now on. The developer has to make a new app to come back.', action: 'Revoke key', danger: true }))) return
    await api.revokeApp(a.id).then(() => (toast.ok('Key revoked.'), changed()), (e: Error) => toast.bad(e.message))
  }
  const did = a.usage.filter((u) => u.metric !== 'call' && u.count)
  return (
    <Card title={a.name} aside={a.revoked_at ? <span className="rounded-full bg-bad/10 px-3 py-1 text-sm font-semibold text-bad">Revoked {ago(a.revoked_at)}</span> : <span className="flex items-center gap-2 text-sm text-dim"><span className="size-2 rounded-full bg-dot-ok" /> Working</span>}>
      {!!did.length && (
        <ul className="mx-5 mb-5 space-y-2.5 rounded-2xl bg-raise/60 p-4">
          {did.map((u) => (
            <li key={u.metric} className="flex items-baseline justify-between gap-4 text-[15px]">
              <span className="text-dim">{METRIC[u.metric] ?? u.metric.replaceAll('_', ' ')}</span>
              <span className="font-semibold num">
                {u.count.toLocaleString()}
                {Number(u.amount) > 0 && <span className="ml-2 text-sm font-medium text-dim">{num(u.amount, 2)} USDC</span>}
              </span>
            </li>
          ))}
          <li className="pt-1 text-xs text-dim">In the last 30 days</li>
        </ul>
      )}
      <dl className="space-y-4 px-5 pb-6">
        <Fact k="API key">{a.key_prefix}…</Fact>
        {a.read_key_prefix && <Fact k="Read-only key">{a.read_key_prefix}…</Fact>}
        <Fact k="Works on">{a.origins?.length ? a.origins.join(', ') : 'No website registered'}</Fact>
        <Fact k="Money goes to">
          <CopyText value={a.settlement_address ?? owner} display={short(a.settlement_address ?? owner)} />
          <Balance address={a.settlement_address ?? owner} className="mt-1.5" />
        </Fact>
        {(a.unchosen > 0 || !a.settle_required) && (
          <Fact k="Who gets the USDC on naira orders">
            {a.unchosen > 0 ? (
              <span className="text-warn">
                Not said on {a.unchosen === 1 ? '1 order' : `${a.unchosen.toLocaleString()} orders`} in the last 30 days, so this account got it, not the customer. Ask them to send settle.
              </span>
            ) : (
              'An older app: it may still leave this out. It has not in the last 30 days.'
            )}
          </Fact>
        )}
        <Fact k="Klyro’s fee is paid by">{a.fee_paid_by === 'payer' ? 'The person paying' : 'The developer'}</Fact>
        <Fact k="Webhook">{a.webhook_url ?? 'Not set'}</Fact>
        <Fact k="Made">{when(a.created_at)}</Fact>
      </dl>
      {!a.revoked_at && can(role, 'review') && (
        <div className="px-5 pb-5">
          <Button variant="danger" className="w-full" onClick={() => void revoke()}>
            Revoke key
          </Button>
        </div>
      )}
    </Card>
  )
}

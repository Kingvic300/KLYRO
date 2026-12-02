/** Klyro Admin sections: overview, merchants, identity, deposits, naira orders and apps. */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, AppWindow, Banknote, CheckCircle2, ExternalLink, Inbox, RefreshCw, Store, UserCheck, Users, Wallet } from 'lucide-react'
import { Button, CopyText, Field, Panel, Skeleton, cx } from '../../components/ui'
import { toast } from '../../components/Toast'
import { admin, type AdminApp, type AdminDeposit, type AdminKyc, type AdminMerchant, type AdminOrder, type Overview as OverviewData } from '../../lib/admin'

const short = (a: string | null | undefined, n = 6) => (a ? `${a.slice(0, n)}…${a.slice(-n)}` : '—')
const when = (iso: string) => new Date(iso).toLocaleString()
const num = (v: string | null | undefined) => (v == null ? '—' : Number(v).toLocaleString(undefined, { maximumFractionDigits: 4 }))

function Head({ title, sub, onRefresh, children }: { title: string; sub: string; onRefresh?: () => void; children?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="font-display text-4xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-1 text-dim">{sub}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {children}
        {onRefresh && (
          <Button onClick={onRefresh}>
            <RefreshCw className="size-4" /> Refresh
          </Button>
        )}
      </div>
    </div>
  )
}
function Tabs<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="flex flex-wrap gap-2" role="tablist">
      {options.map((o) => (
        <button key={o.value} role="tab" aria-selected={value === o.value} onClick={() => onChange(o.value)} className={cx('h-9 rounded-full border px-4 text-sm', value === o.value ? 'border-fg bg-panel font-medium' : 'border-line text-dim hover:border-line-strong')}>
          {o.label}
        </button>
      ))}
    </div>
  )
}
function Empty({ icon: I, text }: { icon: typeof Inbox; text: string }) {
  return (
    <Panel>
      <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
        <span className="grid size-12 place-items-center rounded-2xl bg-raise">
          <I className="size-5 text-dim" />
        </span>
        <p className="text-sm text-dim">{text}</p>
      </div>
    </Panel>
  )
}
function Loading() {
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Skeleton className="h-40 w-full rounded-3xl" />
      <Skeleton className="h-40 w-full rounded-3xl" />
    </div>
  )
}
function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null)
  const load = useCallback(() => {
    setData(null)
    fn().then(setData, (e: Error) => toast.error('Could not load', e.message))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  useEffect(load, [load])
  return { data, load }
}
const Pill = ({ tone, children }: { tone: 'ok' | 'warn' | 'bad' | 'dim'; children: ReactNode }) => (
  <span className={cx('inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium', tone === 'ok' ? 'bg-mint/12 text-mint' : tone === 'warn' ? 'bg-warn/10 text-warn' : tone === 'bad' ? 'bg-bad/10 text-bad' : 'bg-raise text-dim')}>{children}</span>
)

/* ---------------------------------------------------------------- Overview */

export function Overview() {
  const { data, load } = useLoad<OverviewData>(() => admin.overview(), [])
  const a = data?.attention
  const items = a
    ? [
        { n: a.devPending, label: 'developer requests waiting', to: '/admin/developers', icon: Users },
        { n: a.merchantsPending, label: 'merchants to verify', to: '/admin/merchants', icon: Store },
        { n: a.kycPending, label: 'identity reviews (tier 3)', to: '/admin/identity', icon: UserCheck },
        { n: a.depUnmatched, label: 'deposits without a matching memo', to: '/admin/deposits', icon: Inbox },
        { n: a.depFailed, label: 'deposit forwards that failed', to: '/admin/deposits', icon: AlertTriangle },
        { n: a.cashoutRefundDue, label: 'cash-outs waiting on a refund', to: '/admin/naira', icon: Banknote },
        { n: a.cashoutStuck, label: 'cash-outs stuck or with an error', to: '/admin/naira', icon: Banknote },
        { n: a.onrampStuck, label: 'naira purchases stuck or with an error', to: '/admin/naira', icon: Banknote },
      ].filter((x) => x.n > 0)
    : []
  const pm = data?.accounts.paymaster
  const low = pm?.xlm != null && Number(pm.xlm) < (data?.thresholds.paymasterMinXlm ?? 0)
  return (
    <>
      <Head title="Overview" sub={data?.network ? `Stellar ${data.network}` : 'How Klyro is doing'} onRefresh={load} />
      {!data ? (
        <Loading />
      ) : (
        <div className="space-y-6">
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
            {[
              ['Wallets', data.counts.wallets, `${data.counts.wallets7d} in the last 7 days`],
              ['Developers', data.counts.developers, 'with console access'],
              ['Apps', data.counts.apps, 'active'],
              ['Needs attention', items.reduce((s, x) => s + x.n, 0), items.length ? 'see below' : 'all clear'],
            ].map(([label, n, sub]) => (
              <div key={label as string} className="card p-5">
                <p className="micro">{label}</p>
                <p className="mt-2 font-display text-4xl font-semibold tabular-nums">{n as number}</p>
                <p className="mt-1 text-xs text-dim">{sub}</p>
              </div>
            ))}
          </div>
          <div className="grid gap-5 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
            <Panel label="Needs attention" aside={<AlertTriangle className="size-3.5 text-dim" />}>
              {items.length === 0 ? (
                <p className="flex items-center gap-2 p-6 text-sm text-dim">
                  <CheckCircle2 className="size-4 text-mint" /> Nothing waiting for a person.
                </p>
              ) : (
                <ul className="divide-y divide-line">
                  {items.map((x) => (
                    <li key={x.label}>
                      <Link to={x.to} className="flex items-center gap-4 px-5 py-4 hover:bg-raise/50">
                        <span className="grid size-10 place-items-center rounded-xl bg-warn/10 text-warn">
                          <x.icon className="size-4" />
                        </span>
                        <span className="font-display text-2xl font-semibold tabular-nums">{x.n}</span>
                        <span className="text-sm">{x.label}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
            <Panel label="Klyro's accounts" aside={<Wallet className="size-3.5 text-dim" />}>
              <div className="divide-y divide-line">
                {[
                  ['Paymaster', 'Pays fees, creates wallets, receives refunds', pm],
                  ['Deposit account', 'Takes deposits by memo and forwards them', data.accounts.deposit],
                ].map(([label, sub, acct]) => {
                  const x = acct as OverviewData['accounts']['paymaster']
                  return (
                    <div key={label as string} className="space-y-2 p-5">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="font-medium">{label as string}</p>
                          <p className="text-xs text-dim">{sub as string}</p>
                        </div>
                        {!x ? <Pill tone="dim">Not set up</Pill> : x.exists === null ? <Pill tone="warn">Couldn't check</Pill> : !x.exists ? <Pill tone="bad">Not activated</Pill> : label === 'Paymaster' && low ? <Pill tone="bad">Low on XLM</Pill> : <Pill tone="ok">OK</Pill>}
                      </div>
                      {x && (
                        <>
                          <div className="flex gap-6 font-mono text-sm">
                            <span>{num(x.xlm)} XLM</span>
                            <span>{x.usdc == null ? 'no USDC trustline' : `${num(x.usdc)} USDC`}</span>
                          </div>
                          <CopyText value={x.address} display={short(x.address, 8)} className="text-xs text-dim" />
                        </>
                      )}
                    </div>
                  )
                })}
              </div>
            </Panel>
          </div>
        </div>
      )}
    </>
  )
}

/* ---------------------------------------------------------------- Merchants */

export function Merchants() {
  const [status, setStatus] = useState<AdminMerchant['status']>('pending')
  const { data, load } = useLoad(() => admin.merchants(status), [status])
  const decide = async (m: AdminMerchant, approve: boolean, note: string) => {
    try {
      await admin.reviewMerchant(m.id, approve, note || undefined)
      toast.success(approve ? 'Verified' : 'Rejected', m.name)
      load()
    } catch (e) {
      toast.error('Not saved', (e as Error).message)
    }
  }
  return (
    <>
      <Head title="Merchants" sub="Businesses that applied to show as verified in Pay." onRefresh={load}>
        <Tabs value={status} onChange={setStatus} options={[{ value: 'pending', label: 'Waiting' }, { value: 'verified', label: 'Verified' }, { value: 'rejected', label: 'Rejected' }]} />
      </Head>
      {!data ? <Loading /> : data.items.length === 0 ? <Empty icon={Store} text="No merchants here." /> : (
        <div className="grid gap-5 lg:grid-cols-2 2xl:grid-cols-3">
          {data.items.map((m) => (
            <Review
              key={m.id}
              title={m.name}
              status={m.status === 'pending' ? <Pill tone="warn">Waiting</Pill> : m.status === 'verified' ? <Pill tone="ok">Verified</Pill> : <Pill tone="bad">Rejected</Pill>}
              rows={[
                ['Category', m.category],
                ['Paid at', <CopyText key="a" value={m.address} display={short(m.address)} className="font-mono text-xs" />],
                ['Owner wallet', <CopyText key="o" value={m.owner} display={short(m.owner)} className="font-mono text-xs" />],
                ['Website', m.website ? <a key="w" href={m.website} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 underline underline-offset-2">{m.website.replace(/^https?:\/\//, '')} <ExternalLink className="size-3" /></a> : '—'],
                ['Applied', when(m.createdAt)],
                ...(m.note ? [['Note', m.note] as [string, ReactNode]] : []),
              ]}
              pending={m.status === 'pending'}
              approveLabel="Verify"
              onDecide={(ok, note) => decide(m, ok, note)}
            />
          ))}
        </div>
      )}
    </>
  )
}

function Review({ title, status, rows, pending, approveLabel, onDecide }: { title: string; status: ReactNode; rows: [string, ReactNode][]; pending: boolean; approveLabel: string; onDecide: (approve: boolean, note: string) => Promise<void> }) {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const act = async (ok: boolean) => {
    setBusy(true)
    await onDecide(ok, note.trim())
    setBusy(false)
  }
  return (
    <Panel>
      <div className="space-y-4 p-5">
        <div className="flex items-start justify-between gap-3">
          <p className="font-display text-xl font-semibold">{title}</p>
          {status}
        </div>
        <dl className="space-y-2 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4">
              <dt className="text-dim">{k}</dt>
              <dd className="min-w-0 text-right">{v}</dd>
            </div>
          ))}
        </dl>
        {pending && (
          <div className="space-y-3 border-t border-line pt-4">
            <Field label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
            <div className="flex gap-2">
              <Button variant="primary" disabled={busy} onClick={() => act(true)}>{approveLabel}</Button>
              <Button variant="danger" disabled={busy} onClick={() => act(false)}>Reject</Button>
            </div>
          </div>
        )}
      </div>
    </Panel>
  )
}

/* ---------------------------------------------------------------- Identity */

export function Identity() {
  const [status, setStatus] = useState<'pending' | 'approved' | 'rejected'>('pending')
  const { data, load } = useLoad(() => admin.kyc(status), [status])
  const decide = async (k: AdminKyc, approve: boolean, note: string) => {
    try {
      await admin.reviewKyc(k.address, approve, note || undefined)
      toast.success(approve ? 'Tier 3 approved' : 'Declined', k.name)
      load()
    } catch (e) {
      toast.error('Not saved', (e as Error).message)
    }
  }
  return (
    <>
      <Head title="Identity" sub="Tier 3 reviews: home address and ID, checked by a person." onRefresh={load}>
        <Tabs value={status} onChange={setStatus} options={[{ value: 'pending', label: 'Waiting' }, { value: 'approved', label: 'Approved' }, { value: 'rejected', label: 'Declined' }]} />
      </Head>
      {!data ? <Loading /> : data.items.length === 0 ? <Empty icon={UserCheck} text="No identity reviews here." /> : (
        <div className="grid gap-5 lg:grid-cols-2 2xl:grid-cols-3">
          {data.items.map((k) => (
            <Review
              key={k.address}
              title={k.name || 'Unnamed'}
              status={<Pill tone={k.status === 'pending' ? 'warn' : k.status === 'approved' ? 'ok' : 'bad'}>Tier {k.tier}</Pill>}
              rows={[
                ['Wallet', <CopyText key="w" value={k.address} display={short(k.address)} className="font-mono text-xs" />],
                ['Date of birth', k.dob ? new Date(k.dob).toLocaleDateString() : '—'],
                ['NIN / BVN', `••${k.ninLast4 ?? '—'} / ••${k.bvnLast4 ?? '—'}`],
                ['ID', k.idType ? `${k.idType} ••${k.idLast4 ?? ''}` : '—'],
                ['Home address', k.homeAddress ? Object.values(k.homeAddress).filter(Boolean).join(', ') : '—'],
                ['Updated', when(k.updatedAt)],
                ...(k.note ? [['Note', k.note] as [string, ReactNode]] : []),
              ]}
              pending={k.status === 'pending'}
              approveLabel="Approve tier 3"
              onDecide={(ok, note) => decide(k, ok, note)}
            />
          ))}
        </div>
      )}
    </>
  )
}

/* ---------------------------------------------------------------- Deposits */

export function Deposits() {
  const [status, setStatus] = useState<AdminDeposit['status']>('unmatched')
  const { data, load } = useLoad(() => admin.deposits(status), [status])
  return (
    <>
      <Head title="Deposits" sub="Payments to the deposit account that need a person: no memo, an unknown memo, or a forward that failed." onRefresh={load}>
        <Tabs value={status} onChange={setStatus} options={[{ value: 'unmatched', label: 'Unmatched' }, { value: 'failed', label: 'Failed' }, { value: 'forwarded', label: 'Forwarded' }, { value: 'resolved', label: 'Resolved' }]} />
      </Head>
      {!data ? <Loading /> : data.items.length === 0 ? <Empty icon={Inbox} text={status === 'unmatched' ? 'Every deposit found its wallet.' : 'Nothing here.'} /> : (
        <div className="grid gap-5 lg:grid-cols-2 2xl:grid-cols-3">
          {data.items.map((d) => <DepositCard key={d.opId} d={d} onDone={load} />)}
        </div>
      )}
    </>
  )
}

function DepositCard({ d, onDone }: { d: AdminDeposit; onDone: () => void }) {
  const [wallet, setWallet] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const open = d.status === 'unmatched' || d.status === 'failed'
  const forward = async () => {
    if (d.status === 'failed' && !window.confirm('This forward failed before and may have gone through. Check the transaction on StellarExpert first. Send it again?')) return
    setBusy(true)
    try {
      await admin.forwardDeposit(d.opId, wallet.trim(), d.status === 'failed', note.trim() || undefined)
      toast.success('Forwarded', `${num(d.amount)} ${d.asset} sent to the wallet.`)
      onDone()
    } catch (e) {
      toast.error('Not forwarded', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const resolve = async () => {
    setBusy(true)
    try {
      await admin.resolveDeposit(d.opId, note.trim())
      toast.success('Resolved')
      onDone()
    } catch (e) {
      toast.error('Not saved', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel>
      <div className="space-y-4 p-5">
        <div className="flex items-start justify-between gap-3">
          <p className="font-display text-2xl font-semibold tabular-nums">
            {num(d.amount)} <span className="text-base text-dim">{d.asset}</span>
          </p>
          <Pill tone={d.status === 'forwarded' || d.status === 'resolved' ? 'ok' : d.status === 'failed' ? 'bad' : 'warn'}>{d.status}</Pill>
        </div>
        <dl className="space-y-2 text-sm">
          <div className="flex justify-between gap-4"><dt className="text-dim">Memo</dt><dd className="font-mono">{d.memo ?? 'none'}</dd></div>
          <div className="flex justify-between gap-4"><dt className="text-dim">From</dt><dd><CopyText value={d.from ?? ''} display={short(d.from)} className="font-mono text-xs" /></dd></div>
          <div className="flex justify-between gap-4"><dt className="text-dim">Transaction</dt><dd><CopyText value={d.tx} display={short(d.tx)} className="font-mono text-xs" /></dd></div>
          {d.wallet && <div className="flex justify-between gap-4"><dt className="text-dim">Wallet</dt><dd><CopyText value={d.wallet} display={short(d.wallet)} className="font-mono text-xs" /></dd></div>}
          <div className="flex justify-between gap-4"><dt className="text-dim">Arrived</dt><dd>{when(d.at)}</dd></div>
          {d.error && <p className="rounded-xl bg-bad/10 px-3 py-2 text-xs text-bad">{d.error}</p>}
          {d.staffNote && <p className="text-xs text-dim">Note: {d.staffNote}</p>}
        </dl>
        {open && (
          <div className="space-y-3 border-t border-line pt-4">
            <Field label="Send to wallet" placeholder="The customer's Klyro wallet (C…) or a G… address" value={wallet} onChange={(e) => setWallet(e.target.value)} />
            <Field label="Note" placeholder="e.g. sent without a memo, confirmed by email" value={note} onChange={(e) => setNote(e.target.value)} />
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" disabled={busy || !/^[CG][A-Z2-7]{55}$/.test(wallet.trim())} onClick={forward}>Forward</Button>
              <Button disabled={busy || note.trim().length < 3} onClick={resolve}>Mark resolved</Button>
            </div>
          </div>
        )}
      </div>
    </Panel>
  )
}

/* ---------------------------------------------------------------- Naira */

export function Naira() {
  const [type, setType] = useState<'cashout' | 'onramp'>('cashout')
  const [filter, setFilter] = useState<'attention' | 'open' | 'all'>('attention')
  const { data, load } = useLoad(() => admin.orders(type, filter), [type, filter])
  return (
    <>
      <Head title="Naira" sub="Cash-outs and app payouts, purchases and app collections through Linq." onRefresh={load}>
        <Tabs value={type} onChange={setType} options={[{ value: 'cashout', label: 'Cash-outs and payouts' }, { value: 'onramp', label: 'Purchases and collections' }]} />
      </Head>
      <div className="mb-5">
        <Tabs value={filter} onChange={setFilter} options={[{ value: 'attention', label: 'Needs attention' }, { value: 'open', label: 'Open' }, { value: 'all', label: 'All (latest 200)' }]} />
      </div>
      {!data ? <Loading /> : data.items.length === 0 ? <Empty icon={Banknote} text={filter === 'attention' ? 'Nothing stuck. Every order is moving or done.' : 'No orders here.'} /> : (
        <Panel>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[56rem] text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs text-dim">
                  {['Order', 'Status', 'Naira', 'USDC', type === 'cashout' ? 'Bank' : 'Pay-in bank', 'Wallet', 'Updated', ''].map((h) => (
                    <th key={h} className="px-4 py-3 font-medium">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {data.items.map((o: AdminOrder) => (
                  <tr key={o.id} className="align-top">
                    <td className="px-4 py-3">
                      <span className="font-mono text-xs">{o.id}</span>
                      {o.app && <span className="mt-1 block text-xs text-dim">App {o.app}</span>}
                    </td>
                    <td className="px-4 py-3">
                      <Pill tone={/success|delivered|refunded/.test(o.status) ? 'ok' : /failed/.test(o.status) || o.error ? 'bad' : /expired/.test(o.status) ? 'dim' : 'warn'}>{o.status}</Pill>
                      {o.providerStatus && <span className="mt-1 block text-xs text-dim">Linq: {o.providerStatus}</span>}
                    </td>
                    <td className="px-4 py-3 tabular-nums">₦{num(o.amountNgn)}</td>
                    <td className="px-4 py-3 tabular-nums">{num(o.amountUsdc)}</td>
                    <td className="px-4 py-3">{o.bank}</td>
                    <td className="px-4 py-3"><CopyText value={o.wallet} display={short(o.wallet, 4)} className="font-mono text-xs" /></td>
                    <td className="px-4 py-3 text-xs text-dim">{when(o.updatedAt)}</td>
                    <td className="max-w-[16rem] px-4 py-3 text-xs">
                      {o.error && <span className="text-bad">{o.error}</span>}
                      {o.refund && <span className="block text-dim">Refund {o.refund.amount} USDC{o.refund.tx && o.refund.tx !== 'sending' ? ` · ${short(o.refund.tx, 4)}` : ''}</span>}
                      {o.linqOrder && <span className="block text-faint">Linq {o.linqOrder}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </>
  )
}

/* ---------------------------------------------------------------- Apps */

export function Apps() {
  const { data, load } = useLoad(() => admin.apps(), [])
  const revoke = async (a: AdminApp) => {
    if (!window.confirm(`Revoke ${a.name}? Its API key stops working at once; the developer must create a new app.`)) return
    try {
      await admin.revokeApp(a.id)
      toast.success('Revoked', a.name)
      load()
    } catch (e) {
      toast.error('Not revoked', (e as Error).message)
    }
  }
  return (
    <>
      <Head title="Apps" sub="Every Klyro Connect app, who owns it and how much it's used." onRefresh={load} />
      {!data ? <Loading /> : data.items.length === 0 ? <Empty icon={AppWindow} text="No apps yet." /> : (
        <Panel>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[52rem] text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs text-dim">
                  {['App', 'Company', 'Key', 'Calls (30 days)', 'Payouts to', 'Created', ''].map((h) => <th key={h} className="px-4 py-3 font-medium">{h}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {data.items.map((a) => (
                  <tr key={a.id} className={cx(a.revoked && 'opacity-50')}>
                    <td className="px-4 py-3">
                      <span className="font-medium">{a.name}</span>
                      <span className="block font-mono text-xs text-dim">{a.id}</span>
                    </td>
                    <td className="px-4 py-3">{a.company ?? '—'}</td>
                    <td className="px-4 py-3 font-mono text-xs">{a.keyPrefix}…</td>
                    <td className="px-4 py-3 tabular-nums">{a.calls30d.toLocaleString()}</td>
                    <td className="px-4 py-3"><CopyText value={a.settlement} display={short(a.settlement, 4)} className="font-mono text-xs" /></td>
                    <td className="px-4 py-3 text-xs text-dim">{when(a.createdAt)}</td>
                    <td className="px-4 py-3 text-right">{a.revoked ? <Pill tone="dim">Revoked</Pill> : <Button variant="danger" className="h-8" onClick={() => revoke(a)}>Revoke</Button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </>
  )
}

/** One user's page: who they are, balances on each chain, staff notes and lock, transactions and every record that mentions the wallet. */
import { TxList } from '../components/TxList'
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, BadgeCheck, ExternalLink } from 'lucide-react'
import { api } from '../lib/api'
import { explorer, label, num, when } from '../lib/format'
import { can } from '../lib/roles'
import { confirm } from '../components/Confirm'
import { useAdmin } from '../lib/context'
import { DataTable } from '../components/DataTable'
import { Card, CopyText, ErrorBox, Sk, SkCard, SkTable, Button, Input, toast, cx, useLoad } from '../components/ui'
import { NetworkLogo, TokenLogo } from '../components/TokenLogo'
import { Value } from '../components/Value'
import { Avatar, displayName } from './Users'
import { PageHead } from './Shell'

/** Profile fields shown at the top in their own places, so the details list skips them. */
const HEAD = new Set(['address', 'name', 'username', 'fees_owed_usdc', 'locked'])

/** One wallet: who it is, what it holds, and every record that mentions it. */
export default function User() {
  const { address = '' } = useParams()
  const { resources, network } = useAdmin()
  const u = useLoad(() => api.user(address), [address])
  const tabs = resources.filter((r) => r.address && r.key !== 'users' && (u.data?.counts[r.key] ?? 0) > 0)
  const [tab, setTab] = useState<string | null>(null)
  const current = tabs.find((t) => t.key === tab) ?? tabs[0]
  const crumb = (
    <Link to="/r/users" className="mb-3 inline-flex h-10 items-center gap-2 rounded-full bg-raise pr-4.5 pl-3.5 text-sm font-semibold text-fg hover:bg-line-strong">
      <ArrowLeft className="size-4" /> Users
    </Link>
  )

  if (u.error)
    return (
      <>
        <PageHead title="Wallet" crumb={crumb} />
        <ErrorBox error={u.error} onRetry={u.reload} />
      </>
    )
  if (!u.data)
    return (
      <div className="space-y-4" role="status" aria-label="Loading">
        <div className="flex items-center gap-4">
          <Sk className="size-14 rounded-full" />
          <div className="space-y-2">
            <Sk className="h-6 w-48" />
            <Sk className="h-3.5 w-72 max-w-full" />
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {Array.from({ length: 3 }, (_, i) => (
            <Sk key={i} className="h-24 rounded-xl" />
          ))}
        </div>
        <SkCard>
          <SkTable cols={4} rows={5} />
        </SkCard>
      </div>
    )

  const a = u.data.account
  const fees = Number(a.fees_owed_usdc ?? 0)
  const details = Object.entries(a).filter(([k]) => !HEAD.has(k))

  return (
    <>
      <div className="mb-1.5 text-[12px] text-dim">{crumb}</div>
      <section className="night mb-6 overflow-hidden">
      <header className="grid p-6 sm:p-8 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
        <div className="sm:row-span-2">
          <Avatar u={{ ...a, address }} size="lg" />
        </div>
        <h1 className="min-w-0 font-display text-3xl leading-tight font-semibold tracking-[-0.03em] [overflow-wrap:anywhere] sm:self-end sm:text-4xl">{displayName(a)}</h1>
        <div className="col-span-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm text-dim sm:col-span-1 sm:col-start-2 sm:self-start">
          {!!a.name && !!a.username && <span>@{String(a.username)}</span>}
          {!a.name && !a.username && !!a.wallet_name && <span>Name typed at sign-up, not checked</span>}
          <CopyText value={address} className="font-mono text-xs [&>span]:whitespace-normal [&>span]:[overflow-wrap:anywhere]" />
          <a href={explorer(network, 'account', address)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-fg">
            Explorer <ExternalLink className="size-3" />
          </a>
        </div>
        <div className="col-span-2 flex flex-wrap gap-1.5 sm:col-span-1 sm:col-start-3 sm:row-span-2 sm:row-start-1">
          <Badge ok={!!a.email_verified_at} label="Email verified" off="Email not verified" />
          <Badge ok={!!a.nin_verified_at} label="NIN verified" off="NIN not checked" />
          {!!a.phone && <Badge ok label="Phone verified" off="" />}
        </div>
      </header>

      <div className="border-t border-line">
        {!u.data.holdings ? (
          <ErrorBox error="Could not read balances." onRetry={u.reload} />
        ) : (
          <ul className="grid gap-px bg-line sm:grid-cols-2 xl:grid-cols-4 [&>li]:bg-[#171310] [[data-theme=dark]_&>li]:bg-panel">
            {u.data.holdings.map((h) => (
              <li key={h.chain + h.network + h.address} className="min-w-0 px-6 py-5 sm:px-8">
                <p className="flex items-center justify-between gap-2 text-sm">
                  <span className="flex items-center gap-2 font-medium"><NetworkLogo network={h.chain === 'evm' ? h.network : h.chain} className="size-5" /> {h.name}</span>
                  {h.address && <CopyText value={h.address} display={`${h.address.slice(0, 6)}…${h.address.slice(-4)}`} className="font-mono text-xs font-normal text-faint" />}
                </p>
                {h.assets ? (
                  h.assets.length ? (
                    <dl className="mt-2.5 space-y-1.5">
                      {h.assets.map((x) => (
                        <div key={x.asset} className="flex items-baseline justify-between gap-3">
                          <dt className="flex items-center gap-2 text-sm text-dim"><TokenLogo symbol={x.asset} className="size-5" />{x.asset}</dt>
                          <dd className="min-w-0 text-right text-lg font-semibold num [overflow-wrap:anywhere]">{num(x.amount, 7)}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : (
                    <p className="mt-2.5 text-xs text-faint">Empty</p>
                  )
                ) : (
                  <p className={cx('mt-2.5 text-xs [overflow-wrap:anywhere]', h.error ? 'text-bad' : 'text-faint')}>{h.error ? `Could not read: ${h.error}` : h.chain === 'bitcoin' || h.chain === 'gno' ? 'Not opened yet. Their phone makes this address the first time they open it there.' : 'No account on this network yet.'}</p>
                )}
              </li>
            ))}
          </ul>
        )}
        {fees > 0 && <p className="border-t border-line px-6 py-3.5 text-sm font-medium text-warn sm:px-8">Owes {num(fees, 4)} USDC in fees. It is added to their next payment.</p>}
      </div>
      </section>

      <div className="mt-5 grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-5">
          <History address={address} />
          <Card title="Records">
            {!tabs.length ? (
              <p className="px-5 py-6 text-sm text-dim">Nothing else mentions this wallet yet.</p>
            ) : (
              <>
                <div role="tablist" className="flex gap-5 overflow-x-auto border-b border-line px-4">
                  {tabs.map((t) => {
                    const on = current?.key === t.key
                    return (
                      <button key={t.key} role="tab" aria-selected={on} onClick={() => setTab(t.key)} className={cx('relative flex h-11 shrink-0 items-center gap-2 px-1 text-sm whitespace-nowrap transition-colors', on ? 'font-semibold text-fg' : 'font-medium text-dim hover:text-fg')}>
                        {t.label}
                        <span className={cx('rounded-full px-2 text-xs leading-6 font-semibold num', on ? 'bg-fg text-ink' : 'bg-raise text-dim')}>{u.data!.counts[t.key]}</span>
                        {on && <span aria-hidden className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-acid" />}
                      </button>
                    )
                  })}
                </div>
                {current && <DataTable key={current.key} info={current} address={address} network={network} urlState={false} columns={5} />}
              </>
            )}
          </Card>
        </div>

        <div className="min-w-0 space-y-5 xl:sticky xl:top-20">
          <StaffPanel address={address} />
          <Card title="Details">
            <dl className="divide-y divide-line">
              {details.map(([k, v]) => (
                <div key={k} className="flex items-start justify-between gap-4 px-5 py-2.5">
                  <dt className="shrink-0 text-xs text-dim">{label(k)}</dt>
                  <dd className="min-w-0 text-right text-sm [overflow-wrap:anywhere]">
                    <Value k={k} v={v} network={network} />
                  </dd>
                </div>
              ))}
            </dl>
          </Card>
        </div>
      </div>
    </>
  )
}

/** The lock and the notes staff keep about this wallet. */
function StaffPanel({ address }: { address: string }) {
  const { role } = useAdmin()
  const d = useLoad(() => api.notes(address), [address])
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = d.data?.lock
  const act = async (f: () => Promise<unknown>, ok: string) => {
    setBusy(true)
    try {
      await f()
      toast.ok(ok)
      setText('')
      d.reload()
    } catch (e) {
      toast.bad((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const toggle = async () => {
    const sure = await confirm({
      title: lock ? 'Unlock this account?' : 'Lock this account?',
      body: lock ? 'They can use Klyro to move money again.' : 'They can still sign in and look, but cannot send, buy, cash out or pay bills through Klyro. Their money stays theirs on-chain.',
      action: lock ? 'Unlock' : 'Lock account',
      danger: !lock,
    })
    if (sure) await act(() => api.setLock(address, !lock, text.trim()), lock ? 'Account unlocked.' : 'Account locked.')
  }
  if (d.error) return <ErrorBox error={d.error} onRetry={d.reload} />
  return (
    <Card className={cx(lock && '!border-bad/40 ring-1 ring-bad/20')} title={lock ? <span className="text-bad">Locked: {lock.reason}</span> : 'Staff notes'}>
      <div className="space-y-3 p-5">
        {lock && <p className="text-xs text-dim">By {lock.by}, {when(lock.at)}.</p>}
        {d.data?.items.length ? (
          <ul className="max-h-48 space-y-2 overflow-y-auto">
            {d.data.items.map((n) => (
              <li key={n.id} className="rounded-xl bg-raise/60 px-4 py-3 text-sm [overflow-wrap:anywhere]">
                {n.note}
                <span className="mt-0.5 block text-[11px] text-faint">
                  {n.author}, {when(n.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-dim">No notes yet.</p>
        )}
        {(can(role, 'notes') || can(role, 'lock')) && (
          <div className="flex flex-wrap items-end gap-2">
            <Input aria-label="Note or reason" placeholder="Write a note, or the reason for locking" value={text} onChange={(e) => setText(e.target.value)} className="min-w-0 basis-full" />
            {can(role, 'notes') && (
              <Button disabled={busy || text.trim().length < 2} onClick={() => act(() => api.addNote(address, text.trim()), 'Note saved.')}>
                Save note
              </Button>
            )}
            {can(role, 'lock') && (
              <Button variant="danger" disabled={busy || text.trim().length < 3} onClick={toggle}>
                {lock ? 'Unlock account' : 'Lock account'}
              </Button>
            )}
          </div>
        )}
      </div>
    </Card>
  )
}

/** The person's money movements, and what staff did to the wallet. */
function History({ address }: { address: string }) {
  const tx = useLoad(() => api.transactions({ address, limit: 10 }), [address])
  const audit = useLoad(() => api.browse('audit', { q: address, limit: 8 }), [address])
  return (
    <div className="space-y-5">
      <Card title="Latest transactions">
        {tx.error ? <ErrorBox error={tx.error} onRetry={tx.reload} /> : !tx.data ? <Sk className="m-4 h-24" /> : <TxList items={tx.data.items} />}
      </Card>
      {!!audit.data?.items.length && (
        <Card title="What staff did to this wallet">
          <ul className="divide-y divide-line">
            {audit.data.items.map((a) => (
              <li key={String(a.id)} className="flex flex-wrap items-baseline justify-between gap-x-4 px-5 py-2.5 text-sm">
                <span>
                  <b className="font-semibold">{String(a.actor)}</b> <span className="text-dim">{String(a.action)}</span>
                </span>
                <span className="text-xs text-faint">{when(String(a.at ?? a.created_at))}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  )
}

function Badge({ ok, label, off }: { ok: boolean; label: string; off: string }) {
  return (
    <span className={cx('inline-flex h-7 items-center gap-1 rounded-full px-3 text-xs font-medium', ok ? 'bg-mint/10 text-mint' : 'text-faint ring-1 ring-inset ring-line')}>
      {ok && <BadgeCheck className="size-3.5" />}
      {ok ? label : off}
    </span>
  )
}

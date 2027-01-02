/** Compliance: names that match a sanctions list and unusual naira patterns, each worked to a decision. Owner and Compliance roles only. */
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { api, type AmlAlert, type ClosedRecord } from '../lib/api'
import { ago, when } from '../lib/format'
import { Button, Card, CopyText, Empty, ErrorBox, Input, Pill, Select, SkList, cx, toast, useLoad } from '../components/ui'
import { PageHead } from './Shell'

const KIND: Record<string, string> = {
  sanctions_customer: 'Sanctions: customer',
  sanctions_payee: 'Sanctions: bank account paid',
  large_total: 'Large total',
  split: 'Just under the limit',
  in_and_out: 'Straight in and out',
  unidentified: 'No identity check',
  shared_account: 'Shared bank account',
  name_differs: 'Names differ',
  list_old: 'List out of date',
}
const TABS = [['waiting', 'Waiting'], ['cleared', 'Cleared'], ['reported', 'Reported']] as const
type Tab = (typeof TABS)[number][0]
const AREA = 'w-full rounded-xl border border-line-strong bg-panel px-3.5 py-2.5 text-sm'

export default function Compliance() {
  const [tab, setTab] = useState<Tab>('waiting')
  const [offset, setOffset] = useState(0)
  const [open, setOpen] = useState<string | null>(null)
  const d = useLoad(() => api.amlAlerts(tab, offset), [tab, offset])
  const go = (t: Tab) => (setTab(t), setOffset(0), setOpen(null))
  return (
    <>
      <PageHead title="Compliance" sub="Never tell a person, or staff without this role, that they are here. The law forbids it." />
      {d.data && !d.data.on && <Card className="mb-5"><p className="p-5 text-sm text-warn">Checks are switched off on this server (SANCTIONS_SCREENING).</p></Card>}
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Card>
          <div role="group" aria-label="Show" className="flex flex-wrap gap-1 p-3">
            {TABS.map(([k, name]) => (
              <button key={k} aria-pressed={tab === k} onClick={() => go(k)} className={cx('h-10 rounded-xl px-3.5 text-sm', tab === k ? 'bg-raise font-semibold text-fg' : 'text-dim hover:text-fg')}>
                {name} {d.data && <span className="num">{d.data.counts[k]}</span>}
              </button>
            ))}
          </div>
          {d.error ? <ErrorBox error={d.error} onRetry={d.reload} /> : !d.data ? <SkList rows={4} avatar={false} /> : !d.data.items.length ? <Empty text={tab === 'waiting' ? 'Nothing to look at.' : 'None yet.'} /> : (
            <ul className="divide-y divide-line border-t border-line">
              {d.data.items.map((a) => (
                <li key={a.id}>
                  <button aria-expanded={open === a.id} onClick={() => setOpen(open === a.id ? null : a.id)} className="flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-4 text-left hover:bg-raise/50">
                    <span className="min-w-0 flex-1 basis-64">
                      <span className="block font-medium [overflow-wrap:anywhere]">{a.summary}</span>
                      <span className="text-xs text-dim">{KIND[a.kind] ?? a.kind}, {ago(a.created_at)}</span>
                    </span>
                    <State a={a} />
                  </button>
                  {open === a.id && <Alert id={a.id} changed={d.reload} />}
                </li>
              ))}
            </ul>
          )}
          {d.data && (offset > 0 || d.data.items.length === 50) && (
            <div className="flex justify-between gap-3 border-t border-line p-3">
              <Button disabled={!offset} onClick={() => setOffset(offset - 50)}>Newer</Button>
              <Button disabled={d.data.items.length < 50} onClick={() => setOffset(offset + 50)}>Older</Button>
            </div>
          )}
        </Card>
        <div className="min-w-0 space-y-5">
          <Card title="Sanctions lists">
            {!d.data ? <SkList rows={2} avatar={false} /> : (
              <ul className="space-y-3 px-5 pb-5 text-sm">
                {d.data.lists.map((l) => (
                  <li key={l.id}>
                    <p className="font-medium">{l.name}</p>
                    <p className={l.loadedAt ? 'text-dim' : 'text-bad'}>{l.loadedAt ? `${l.entries} names, loaded ${ago(l.loadedAt)}` : 'Never loaded. Nobody is checked against it.'}</p>
                    {l.error && <p className="text-xs text-warn [overflow-wrap:anywhere]">Last try failed: {l.error}</p>}
                  </li>
                ))}
              </ul>
            )}
            <PasteList done={d.reload} />
          </Card>
          <ClosedAccounts />
        </div>
      </div>
    </>
  )
}

function State({ a }: { a: AmlAlert }) {
  if (a.status === 'cleared') return <Pill tone="ok">Cleared {ago(a.closed_at)}</Pill>
  if (a.status === 'reported') return <Pill tone="info">Reported {ago(a.closed_at)}</Pill>
  return (
    <span className="flex flex-wrap gap-2">
      {a.blocks && <Pill tone="bad">Orders refused</Pill>}
      {new Date(a.due_at) < new Date() ? <Pill tone="bad">Over 24 hours</Pill> : <Pill tone="warn">{a.status === 'review' ? 'In review' : 'New'}</Pill>}
    </span>
  )
}

function Alert({ id, changed }: { id: string; changed: () => void }) {
  const d = useLoad(() => api.amlAlert(id), [id])
  const [status, setStatus] = useState('review')
  const [note, setNote] = useState('')
  const [reference, setReference] = useState('')
  const [busy, setBusy] = useState(false)
  if (d.error) return <ErrorBox error={d.error} onRetry={d.reload} />
  if (!d.data) return <SkList rows={3} avatar={false} />
  const { alert: a, person, notes, others, draft, closed } = d.data
  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      if (status === 'note') await api.amlNote(id, note.trim())
      else await api.amlDecide(id, { status, note: note.trim(), ...(status === 'reported' ? { reference: reference.trim() } : {}) })
      toast.ok('Saved.')
      setNote('')
      d.reload()
      if (status !== 'note') changed()
    } catch (x) {
      toast.bad((x as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const sanctions = a.kind.startsWith('sanctions')
  return (
    <div className="space-y-5 border-t border-line bg-raise/40 px-5 py-5 text-sm">
      <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[9rem_minmax(0,1fr)]">
        <dt className="text-dim">Person</dt>
        <dd className="[overflow-wrap:anywhere]">{person ? `${person.first_name} ${person.last_name}, ${person.phone}, ${person.email}` : 'Not known: no identity check was done'}</dd>
        {a.address && (<><dt className="text-dim">Account</dt><dd><Link to={`/users/${a.address}`} className="font-medium underline [overflow-wrap:anywhere]">{a.address}</Link></dd></>)}
        {a.app_id && (<><dt className="text-dim">App customer</dt><dd className="[overflow-wrap:anywhere]">{a.customer_ref ?? 'not named'} in {a.app_id}</dd></>)}
        {sanctions && (<><dt className="text-dim">On the list</dt><dd>{String(a.detail.listed)}, as “{String(a.detail.matched)}”, entry {String(a.detail.ref)}{a.detail.bornDiffers ? '. The birth year differs.' : ''}</dd></>)}
        {closed.length > 0 && (<><dt className="text-dim">Closed account</dt><dd>Closed {when(closed[0]!.closed_at)}. Open its record on the right.</dd></>)}
        {others.length > 0 && (<><dt className="text-dim">Other alerts</dt><dd>{others.map((o) => `${KIND[o.kind] ?? o.kind} (${o.status})`).join(', ')}</dd></>)}
      </dl>
      {sanctions && a.status !== 'cleared' && (
        <p className="rounded-xl bg-panel px-4 py-3">If this is the listed person: lock the account from their page, then report it at once to the Nigeria Sanctions Committee and the NFIU. If it is somebody else, clear it and say how you know.</p>
      )}
      <details>
        <summary className="cursor-pointer font-medium">Orders and facts for an NFIU report</summary>
        <pre className="mt-2 max-h-80 overflow-auto rounded-xl bg-panel p-4 text-xs whitespace-pre-wrap">{draft}</pre>
        <p className="mt-2 flex flex-wrap items-center gap-2 text-dim">Klyro does not file it. Copy this into goAML and add your reasons. <CopyText value={draft} display="Copy" /></p>
      </details>
      {notes.length > 0 && (
        <ul className="space-y-1.5">
          {notes.map((n, i) => (
            <li key={i} className="[overflow-wrap:anywhere]">{n.note} <span className="text-xs text-dim">{n.author}, {when(n.created_at)}</span></li>
          ))}
        </ul>
      )}
      <form onSubmit={save} className="grid gap-3">
        <Select
          label="What now?"
          value={status}
          onChange={setStatus}
          options={[
            { value: 'review', label: 'Keep looking' },
            { value: 'cleared', label: sanctions ? 'Clear it: somebody else' : 'Clear it: nothing wrong' },
            { value: 'reported', label: 'Reported to the NFIU' },
            { value: 'note', label: 'Only add a note' },
          ]}
        />
        {status === 'reported' && <Input label="NFIU reference" value={reference} onChange={(e) => setReference(e.target.value)} />}
        <label className="grid gap-1.5">
          <span className="text-dim">Your reasons. They are kept and can’t be changed.</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} className={AREA} />
        </label>
        <Button variant="primary" className="justify-self-start" busy={busy} disabled={note.trim().length < 10 || (status === 'reported' && reference.trim().length < 3)}>Save</Button>
      </form>
    </div>
  )
}

function PasteList({ done }: { done: () => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      const r = await api.amlPaste(text)
      toast.ok(`${r.entries} names saved. ${r.people} people checked again.`)
      setText('')
      done()
    } catch (e) {
      toast.bad((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <details className="border-t border-line px-5 py-4 text-sm">
      <summary className="cursor-pointer font-medium">Paste Nigeria’s list</summary>
      <p className="mt-2 text-dim">For when nigsac.gov.ng does not answer the server. This replaces the whole list. One name on each line:</p>
      <p className="mt-1 font-mono text-xs">reference | name | other name; other name | entity</p>
      <textarea aria-label="Nigeria’s sanctions list" value={text} onChange={(e) => setText(e.target.value)} rows={6} className={cx(AREA, 'mt-3 font-mono text-xs')} />
      <Button className="mt-2" busy={busy} disabled={text.trim().length < 3} onClick={() => void save()}>Replace the list</Button>
    </details>
  )
}

function ClosedAccounts() {
  const [address, setAddress] = useState('')
  const [reason, setReason] = useState('')
  const [items, setItems] = useState<{ id: string; closed_at: string; delete_after: string }[] | null>(null)
  const [rec, setRec] = useState<ClosedRecord | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async (f: () => Promise<void>) => {
    setBusy(true)
    await f().catch((e: Error) => toast.bad(e.message))
    setBusy(false)
  }
  return (
    <Card title="Closed accounts">
      <div className="space-y-3 px-5 pb-5 text-sm">
        <p className="text-dim">Who held an account is kept sealed for five years after it closes. Open it only when the law calls for it.</p>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault()
            setRec(null)
            void run(async () => setItems((await api.amlClosed(address.trim())).items))
          }}
        >
          <Input label="Account address" value={address} onChange={(e) => setAddress(e.target.value)} autoComplete="off" />
          <Button busy={busy} disabled={address.trim().length < 10}>Find</Button>
        </form>
        {items && !items.length && <p>No record for that address.</p>}
        {!!items?.length && <Input label="Why you need it" value={reason} onChange={(e) => setReason(e.target.value)} />}
        {items?.map((i) => (
          <div key={i.id} className="flex flex-wrap items-center justify-between gap-2">
            <span>Closed {when(i.closed_at)}</span>
            <Button busy={busy} disabled={reason.trim().length < 10} onClick={() => void run(async () => setRec(await api.amlOpenClosed(i.id, reason.trim())))}>Open</Button>
          </div>
        ))}
        {rec && <pre className="max-h-80 overflow-auto rounded-xl bg-raise/60 p-3 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{JSON.stringify(rec.record, null, 2)}</pre>}
      </div>
    </Card>
  )
}

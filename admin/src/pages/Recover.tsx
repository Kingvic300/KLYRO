/** Recover accounts: find someone who lost their phone by email, Klyro ID or address, and send them the link that starts it. */
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { Send } from 'lucide-react'
import { api, type RecentRecovery, type RecoverAccount } from '../lib/api'
import { useAdmin } from '../lib/context'
import { ago, short, when } from '../lib/format'
import { can } from '../lib/roles'
import { confirm } from '../components/Confirm'
import { Button, Card, Empty, ErrorBox, Input, Pill, SkList, toast, useLoad } from '../components/ui'
import { PageHead } from './Shell'

export default function Recover() {
  const [typed, setTyped] = useState('')
  const [found, setFound] = useState<{ q: string; items: RecoverAccount[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const recent = useLoad(() => api.recoveries(), [])
  const find = async (q: string) => {
    setBusy(true)
    try {
      setFound({ q, items: (await api.findAccounts(q)).items })
    } catch (e) {
      toast.bad((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const submit = (e: FormEvent) => (e.preventDefault(), void find(typed.trim()))
  return (
    <>
      <PageHead title="Recover accounts" sub="Someone lost their phone? Send them a link. It opens on the new phone and walks them back into their account." />
      {recent.data && !recent.data.enabled && (
        <Card className="mb-5">
          <p className="p-5 text-sm text-warn">Klyro is not set up as a guardian on this server yet, so links cannot be sent. Set STELLAR_EMAIL_GUARDIAN_SECRET and an email provider first.</p>
        </Card>
      )}
      <Card className="mb-5">
        <form onSubmit={submit} className="flex flex-wrap items-end gap-3 p-5">
          <Input className="flex-1 basis-64" label="Email, Klyro ID or account address" placeholder="ada@example.com" autoCapitalize="none" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
          <Button variant="primary" className="h-11" busy={busy} disabled={typed.trim().length < 3}>Find account</Button>
        </form>
        {found && (
          <div className="border-t border-line">
            {!found.items.length ? <Empty text={`No account uses “${found.q}”. Ask for their Klyro ID, or another email.`} /> : (
              <ul className="divide-y divide-line">
                {found.items.map((a) => <Account key={a.wallet} a={a} sent={() => (void find(found.q), recent.reload())} />)}
              </ul>
            )}
          </div>
        )}
      </Card>
      <Card title="What the person does" className="mb-5">
        <ol className="list-decimal space-y-1.5 px-5 pb-5 pl-10 text-sm">
          <li>Opens the email on the new phone and taps Start on this phone.</li>
          <li>Sets up their fingerprint or face, then enters the code we email them.</li>
          <li>Waits, usually 48 hours. Their old device is told at once and can cancel.</li>
          <li>Gets an email when it is ready, and opens the account with their fingerprint or face.</li>
        </ol>
        <p className="border-t border-line px-5 py-4 text-sm text-dim">Never ask for the code. The link only goes to the email already on the account, so if they lost that too, only their own guardians or recovery code can help. This moves the account on Stellar; Base, Monad, Bitcoin and Gno need the recovery code.</p>
      </Card>
      <Card title="Recent">
        {recent.error ? <ErrorBox error={recent.error} onRetry={recent.reload} /> : !recent.data ? <SkList rows={3} avatar={false} /> : !recent.data.items.length ? <Empty text="No recoveries yet." /> : (
          <ul className="divide-y divide-line">
            {recent.data.items.map((r) => (
              <li key={r.wallet} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 text-sm">
                <Link to={`/users/${r.wallet}`} className="font-medium hover:underline">{r.name ? `${r.name}@klyro` : short(r.wallet)}</Link>
                <span className="text-dim">{r.linkSentAt ? `Link sent ${ago(r.linkSentAt)} by ${r.linkSentBy}` : 'Started by the person'}</span>
                <State r={r} />
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  )
}

function State({ r }: { r: Pick<RecentRecovery, 'startedAt' | 'readyAt' | 'endedAt' | 'outcome' | 'linkSentAt'> }) {
  // A link sent after an earlier recovery ended is the news, not how that one ended.
  if (r.endedAt && (!r.linkSentAt || r.linkSentAt < r.endedAt)) return r.outcome === 'recovered' ? <Pill tone="ok">Recovered {ago(r.endedAt)}</Pill> : <Pill tone="bad">Cancelled {ago(r.endedAt)}</Pill>
  if (!r.startedAt || r.endedAt) return <Pill tone="info">Waiting for them to open the link</Pill>
  if (!r.readyAt) return <Pill tone="warn">Needs more guardians to approve</Pill>
  return new Date(r.readyAt) > new Date() ? <Pill tone="warn">Ready {when(r.readyAt)}</Pill> : <Pill tone="ok">Ready for them to finish</Pill>
}

function Account({ a, sent }: { a: RecoverAccount; sent: () => void }) {
  const { role } = useAdmin()
  const [busy, setBusy] = useState(false)
  const send = async () => {
    if (!(await confirm({ title: `Send a recovery link to ${a.email}?`, body: 'Only do this if they contacted you. Nothing moves until they enter the code sent to that same email, and the wait ends.', action: 'Send link' }))) return
    setBusy(true)
    try {
      const r = await api.recoveryLink(a.wallet)
      toast.ok(`Sent to ${r.to}.`)
      sent()
    } catch (e) {
      toast.bad((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <li className="space-y-3 p-5 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <Link to={`/users/${a.wallet}`} className="font-semibold hover:underline">{a.name ? `${a.name}@klyro` : short(a.wallet)}</Link>
          <p className="text-dim">{short(a.wallet)}, opened {when(a.createdAt)}{a.locked ? ', locked by staff' : ''}</p>
        </div>
        {a.guarded && can(role, 'lock') && (
          <Button variant="primary" busy={busy} onClick={() => void send()}><Send className="size-4" /> Send recovery link</Button>
        )}
      </div>
      {a.guarded === null ? (
        <p className="text-warn">The Stellar network did not answer, or email recovery is off here. Try again in a moment.</p>
      ) : a.guarded ? (
        <p>Klyro is a guardian, with {a.email}. {a.threshold > 1 ? `It counts as 1 of the ${a.threshold} approvals this account needs.` : `The wait is ${a.waitHours} hours.`}</p>
      ) : (
        <p className="text-warn">Klyro is not a guardian of this account, so it can't be recovered from here. {a.guardians ? `They have ${a.guardians} ${a.guardians === 1 ? 'guardian' : 'guardians'} of their own: send them to /recover-wallet to ask those.` : 'If they still have any device that opens it, ask them to add Klyro from Home. If not, only a recovery code helps, and not for the money on Stellar.'}</p>
      )}
      {a.pending && <p className="text-dim">A recovery is under way: {a.pending.readyAt ? `ready ${when(a.pending.readyAt)}` : `${a.pending.approvals} of ${a.threshold} approvals`}.</p>}
      {!a.pending && a.recovery?.linkSentAt && <p className="text-dim">Last link sent {ago(a.recovery.linkSentAt)} by {a.recovery.linkSentBy}.</p>}
    </li>
  )
}

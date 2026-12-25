import { useAdmin } from '../lib/context'
import { can, type Permission } from '../lib/roles'
import { confirm } from './Confirm'
import { CasePanel } from './CasePanel'
import { SupportPanel } from './SupportPanel'
import { useState, type ReactNode } from 'react'
import { api, type Row } from '../lib/api'
import { Button, Input, toast } from './ui'

/**
 * What staff can do to a row, by table. Each action asks for what it needs (a wallet, a note)
 * and calls `done` after it worked, so the list reloads.
 */
export function Actions(props: { resource: string; row: Row; done: () => void }): ReactNode {
  if (props.resource === 'support') return <SupportPanel id={String(props.row.id)} done={props.done} />
  if (props.resource !== 'disputes') return <Controls {...props} />
  return (
    <div className="w-full space-y-5">
      <CasePanel id={String(props.row.id)} />
      <Controls {...props} />
    </div>
  )
}

function Controls({ resource, row, done }: { resource: string; row: Row; done: () => void }): ReactNode {
  const [note, setNote] = useState('')
  const [wallet, setWallet] = useState(resource === 'deposits' ? '' : String(row.address ?? ''))
  const [busy, setBusy] = useState<string | null>(null)
  const run = (name: string, f: () => Promise<unknown>, ok?: string) => async () => {
    setBusy(name)
    try {
      await f()
      if (ok) toast.ok(ok)
      done()
    } catch (e) {
      toast.bad((e as Error).message)
    } finally {
      setBusy(null)
    }
  }
  const id = String(row.id ?? '')
  const status = String(row.status ?? '')
  const { role } = useAdmin()
  const needs: Permission = resource === 'deposits' || resource === 'recurring' ? 'money' : resource === 'disputes' ? 'disputes' : 'review'
  if (hasActions(resource, row) && (resource !== 'disputes' || status === 'open') && !can(role, needs)) return <p className="text-[13px] text-dim">Your role ({role}) can see this but not change it.</p>

  if (resource === 'deposits' && canSend(row)) {
    const failed = status === 'failed'
    const closed = status === 'resolved'
    const from = String(row.from_address ?? '')
    const amount = `${String(row.amount ?? '').replace(/\.?0+$/, '')} ${String(row.asset ?? '')}`
    const send = (to: string, ok: string) => async () => {
      if (!(await confirm({ title: `Send ${amount}?`, body: `To ${to}. Money sent on Stellar cannot be pulled back.`, action: `Send ${amount}` }))) return
      await run(to === from ? 'back' : 'fwd', () => api.forwardDeposit(String(row.op_id), to, failed || closed, note), ok)()
    }
    return (
      <div className="space-y-4">
        {failed && <p className="rounded-lg bg-warn/10 px-3 py-2 text-[13px] text-warn">The last send failed. It may still have gone through: check the explorer before sending again.</p>}
        {closed && <p className="rounded-lg bg-warn/10 px-3 py-2 text-[13px] text-warn">Someone closed this by hand and nothing was sent. The {amount} is still in the deposit account.</p>}
        {/^[GC][A-Z2-7]{55}$/.test(from) && (
          <div className="space-y-1.5">
            <Button variant="primary" className="w-full" busy={busy === 'back'} onClick={send(from, `Sent ${amount} back to the sender.`)}>
              Send {amount} back to the sender
            </Button>
            <p className="text-xs text-dim">
              To {from.slice(0, 6)}…{from.slice(-6)}, the wallet it came from.{from.startsWith('G') && ' A G sender may be an exchange, which needs its own memo: check before sending.'}
            </p>
          </div>
        )}
        <div className="space-y-2 border-t border-line pt-4">
          <Input label="Or send it to this wallet" placeholder="C… or G…" value={wallet} onChange={(e) => setWallet(e.target.value.trim())} />
          <Button className="w-full" busy={busy === 'fwd'} disabled={!/^[GC][A-Z2-7]{55}$/.test(wallet) || wallet === from} onClick={send(wallet, `Sent ${amount} to the wallet.`)}>
            Send {amount} to this wallet
          </Button>
        </div>
        {!closed && (
          <div className="space-y-2 border-t border-line pt-4">
            <Input label="Close without sending anything" placeholder="Why, e.g. refunded off Klyro" value={note} onChange={(e) => setNote(e.target.value)} />
            <Button variant="danger" className="w-full" busy={busy === 'res'} disabled={note.trim().length < 3} onClick={run('res', () => api.resolveDeposit(String(row.op_id), note.trim()), 'Closed. Nothing was sent.')}>
              Close, send nothing
            </Button>
          </div>
        )}
      </div>
    )
  }
  if (resource === 'disputes' && status === 'open')
    return (
      <div className="space-y-3">
        <p className="text-[13px] text-dim">Check the transaction and the wallet's records first. Your answer is shown to them exactly as written.</p>
        <label className="block">
          <span className="micro mb-1.5 block">Answer to the person</span>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={4}
            placeholder="e.g. We found the payment and sent it back to your wallet."
            className="w-full rounded-lg border border-line-strong bg-panel px-3 py-2 text-[13px] placeholder:text-faint focus:border-acid-ink focus:ring-3 focus:ring-acid/15 focus:outline-none"
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" busy={busy === 'ok'} disabled={note.trim().length < 3} onClick={run('ok', () => api.answerDispute(id, 'resolved', note.trim()), 'Resolved. They can see your answer.')}>
            Resolve
          </Button>
          <Button variant="danger" busy={busy === 'no'} disabled={note.trim().length < 3} onClick={run('no', () => api.answerDispute(id, 'declined', note.trim()), 'Declined. They can see your answer.')}>
            Decline
          </Button>
        </div>
      </div>
    )
  if (resource === 'merchants' && status === 'pending') return <Review busy={busy} note={note} setNote={setNote} approve={run('ok', () => api.reviewMerchant(id, true, note), 'Merchant verified.')} reject={run('no', () => api.reviewMerchant(id, false, note), 'Merchant declined.')} />
  // A new code replaces the last one, so this also serves a code that expired or never arrived.
  const approveDeveloper = async () => {
    const r = await api.approveDeveloper(id, note)
    if (r.emailed) return toast.ok('The invite code was emailed.')
    // Klyro keeps only a hash of the code: it stays on screen until staff close it.
    await confirm({ title: 'The email could not be sent', body: `Send them this invite code yourself. It is not shown again: ${r.code}`, action: 'I have copied it' })
  }
  if (resource === 'dev_requests' && status === 'approved')
    return (
      <div className="flex flex-wrap gap-2">
        <Button busy={busy === 'ok'} onClick={async () => (await confirm({ title: 'Send a new code?', body: `We email it to ${String(row.email)}. The last code stops working.`, action: 'Send new code' })) && run('ok', approveDeveloper)()}>
          Send a new code
        </Button>
        <Button variant="danger" busy={busy === 'no'} onClick={async () => (await confirm({ title: 'Cancel this invite?', body: 'Their code stops working, and we email them that the request was declined.', action: 'Cancel invite', danger: true })) && run('no', () => api.rejectDeveloper(id), 'Invite cancelled.')()}>
          Cancel invite
        </Button>
      </div>
    )
  if (resource === 'dev_requests' && status === 'pending')
    return (
      <Review
        busy={busy}
        note={note}
        setNote={setNote}
        approve={run('ok', approveDeveloper)}
        reject={run('no', () => api.rejectDeveloper(id, note), 'Request declined.')}
      />
    )
  if (resource === 'apps' && !row.revoked_at)
    return (
      <Button variant="danger" busy={busy === 'rv'} onClick={async () => (await confirm({ title: `Revoke ${String(row.name)}?`, body: 'Its API key stops working at once.', action: 'Revoke key', danger: true })) && run('rv', () => api.revokeApp(id), 'App revoked.')()}>
        Revoke API key
      </Button>
    )
  if (resource === 'webhooks' && status !== 'delivered')
    return (
      <Button busy={busy === 'wh'} onClick={run('wh', () => api.retryWebhook(id), 'Queued to send again.')}>
        Send again
      </Button>
    )
  if (resource === 'recurring' && row.active === true)
    return (
      <Button variant="danger" busy={busy === 'st'} onClick={async () => (await confirm({ title: 'Stop this recurring payment?', body: 'The owner can schedule it again.', action: 'Stop payment', danger: true })) && run('st', () => api.stopRecurring(id), 'Recurring payment stopped.')()}>
        Stop recurring payment
      </Button>
    )
  return null
}

function Review({ busy, note, setNote, approve, reject }: { busy: string | null; note: string; setNote: (s: string) => void; approve: () => void; reject: () => void }) {
  return (
    <div className="space-y-3">
      <Input label="Note (optional, shown to them)" value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" busy={busy === 'ok'} onClick={approve}>
          Approve
        </Button>
        <Button variant="danger" busy={busy === 'no'} onClick={reject}>
          Decline
        </Button>
      </div>
    </div>
  )
}

/** Whether a row has anything to act on (so the drawer only shows an action bar when it does). */
export function hasActions(resource: string, row: Row) {
  const s = String(row.status ?? '')
  return (
    (resource === 'deposits' && canSend(row)) ||
    ((resource === 'merchants' || resource === 'dev_requests') && s === 'pending') ||
    (resource === 'dev_requests' && s === 'approved') ||
    resource === 'disputes' ||
    resource === 'support' ||
    (resource === 'apps' && !row.revoked_at) ||
    (resource === 'webhooks' && s !== 'delivered') ||
    (resource === 'recurring' && row.active === true)
  )
}

/** A deposit whose money is still in the deposit account: unmatched, failed, or closed by hand without a send. */
function canSend(row: Row) {
  const s = String(row.status ?? '')
  return ['unmatched', 'failed'].includes(s) || (s === 'resolved' && !row.forward_tx)
}

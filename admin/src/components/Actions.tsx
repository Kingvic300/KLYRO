import { useState, type ReactNode } from 'react'
import { api, type Row } from '../lib/api'
import { Button, Input, toast } from './ui'

/**
 * What staff can do to a row, by table. Each action asks for what it needs (a wallet, a note)
 * and calls `done` after it worked, so the list reloads.
 */
export function Actions({ resource, row, done }: { resource: string; row: Row; done: () => void }): ReactNode {
  const [note, setNote] = useState('')
  const [wallet, setWallet] = useState(String(row.address ?? ''))
  const [busy, setBusy] = useState<string | null>(null)
  const run = (name: string, f: () => Promise<unknown>, ok: string) => async () => {
    setBusy(name)
    try {
      await f()
      toast.ok(ok)
      done()
    } catch (e) {
      toast.bad((e as Error).message)
    } finally {
      setBusy(null)
    }
  }
  const id = String(row.id ?? '')
  const status = String(row.status ?? '')

  if (resource === 'deposits' && ['unmatched', 'failed'].includes(status)) {
    const failed = status === 'failed'
    return (
      <div className="space-y-3">
        {failed && <p className="rounded-xl bg-warn/10 px-3 py-2 text-sm text-warn">The last forward failed. It may still have gone through: check the wallet on the explorer before sending again.</p>}
        <Input label="Send to wallet" placeholder="C… or G…" value={wallet} onChange={(e) => setWallet(e.target.value.trim())} />
        <Input label="Note (required to close it by hand)" placeholder="e.g. Customer used the wrong memo" value={note} onChange={(e) => setNote(e.target.value)} />
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" busy={busy === 'fwd'} disabled={!/^[GC][A-Z2-7]{55}$/.test(wallet)} onClick={run('fwd', () => api.forwardDeposit(String(row.op_id), wallet, failed, note), 'Deposit forwarded.')}>
            Forward {String(row.amount ?? '')} {String(row.asset ?? '')}
          </Button>
          <Button busy={busy === 'res'} disabled={note.trim().length < 3} onClick={run('res', () => api.resolveDeposit(String(row.op_id), note.trim()), 'Marked as resolved.')}>
            Close by hand
          </Button>
        </div>
      </div>
    )
  }
  if (resource === 'merchants' && status === 'pending') return <Review busy={busy} note={note} setNote={setNote} approve={run('ok', () => api.reviewMerchant(id, true, note), 'Merchant verified.')} reject={run('no', () => api.reviewMerchant(id, false, note), 'Merchant declined.')} />
  if (resource === 'dev_requests' && status === 'pending')
    return (
      <Review
        busy={busy}
        note={note}
        setNote={setNote}
        approve={run(
          'ok',
          async () => {
            const r = await api.approveDeveloper(id, note)
            if (!r.emailed) toast.ok(`Approved. Email failed: send them this invite code yourself: ${r.code}`)
          },
          'Approved: the invite code was emailed.',
        )}
        reject={run('no', () => api.rejectDeveloper(id, note), 'Request declined.')}
      />
    )
  if (resource === 'apps' && !row.revoked_at)
    return (
      <Button variant="danger" busy={busy === 'rv'} onClick={() => window.confirm(`Revoke ${String(row.name)}? Its API key stops working at once.`) && run('rv', () => api.revokeApp(id), 'App revoked.')()}>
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
      <Button variant="danger" busy={busy === 'st'} onClick={() => window.confirm('Stop this recurring payment? The owner can schedule it again.') && run('st', () => api.stopRecurring(id), 'Recurring payment stopped.')()}>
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
    (resource === 'deposits' && ['unmatched', 'failed'].includes(s)) ||
    ((resource === 'merchants' || resource === 'dev_requests') && s === 'pending') ||
    (resource === 'apps' && !row.revoked_at) ||
    (resource === 'webhooks' && s !== 'delivered') ||
    (resource === 'recurring' && row.active === true)
  )
}

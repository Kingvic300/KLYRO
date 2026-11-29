import { useEffect, useState } from 'react'
import { BellRing, Clock, Plus, Trash2, Users } from 'lucide-react'
import { approve } from '../../components/Approval'
import { Button, CopyText, Empty, Field, PageHead, Panel, Segmented, ago, cx, until } from '../../components/ui'
import { isBase58Address, short } from '../../lib/bytes'
import { useNow } from '../../lib/hooks'
import { addGuardianPlan, cancelRecoveryPlan, recoveryConfigPlan, removeGuardianPlan } from '../../lib/plan'
import { client, myRecoveries, type RecoveryView } from '../../lib/backend'

/** Real recovery requests on this account (from the server and the chain), with owner cancellation. */
function LiveRecoveries() {
  const [list, setList] = useState<RecoveryView[] | null>(null)
  const load = () => myRecoveries().then((r) => setList(r.requests)).catch(() => setList([]))
  useEffect(() => {
    load()
  }, [])
  const open = (list ?? []).filter((r) => r.status === 'pending' || r.status === 'executing')
  return (
    <Panel label="Recovery requests">
      <div className="p-5">
        {list === null ? (
          <p className="text-sm text-dim">Loading…</p>
        ) : open.length === 0 ? (
          <p className="text-sm text-dim">No recovery is in progress. If one starts, you get an email and it shows here so you can cancel it.</p>
        ) : (
          <ul className="space-y-4">
            {open.map((r) => (
              <li key={r.id} className="rounded-xl border border-line p-3">
                <p className="flex items-center gap-2 text-sm text-warn">
                  <BellRing className="size-4" /> Recovery {r.id.slice(0, 8)} · {r.approvals}/{r.threshold} approvals
                </p>
                <p className="mt-1 flex items-center gap-2 font-mono text-xs text-dim">
                  <Clock className="size-3.5" /> {r.executableAt ? `executable after ${new Date(r.executableAt).toLocaleString()}` : 'waiting for guardian approvals'}
                </p>
                <Button variant="danger" className="mt-3 w-full" onClick={async () => (await approve(cancelRecoveryPlan(r))) && load()}>
                  Cancel with passkey
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  )
}
import { log, setState, useStore } from '../../lib/store'

export default function Recovery() {
  const guardians = useStore((s) => s.guardians)
  const threshold = useStore((s) => s.threshold)
  const timelockHours = useStore((s) => s.timelockHours)
  const recovery = useStore((s) => s.recovery)
  const [label, setLabel] = useState('')
  const [addr, setAddr] = useState('')
  const [t, setT] = useState(threshold)
  const [lock, setLock] = useState(timelockHours)
  const now = useNow()

  const addrOk = isBase58Address(addr)
  const dirty = t !== threshold || lock !== timelockHours

  async function add() {
    if (await approve(addGuardianPlan(label.trim() || `Guardian ${guardians.length + 1}`, addr.trim()))) {
      setLabel('')
      setAddr('')
    }
  }

  // Rehearsal: shows the owner what a guardian-initiated recovery looks like.
  function rehearse() {
    setState((s) => ({ ...s, recovery: { startedAt: Date.now(), approvals: [], reason: 'Rehearsal' } }))
    log({ kind: 'recovery', title: 'Recovery rehearsal started', detail: 'local only', status: 'queued' })
  }
  function approveAs(id: string) {
    setState((s) => (s.recovery ? { ...s, recovery: { ...s.recovery, approvals: [...new Set([...s.recovery.approvals, id])] } } : s))
  }
  function cancel() {
    setState((s) => ({ ...s, recovery: null }))
    log({ kind: 'recovery', title: 'Recovery cancelled by owner', status: 'confirmed' })
  }

  const unlockAt = recovery ? recovery.startedAt + timelockHours * 3_600_000 : 0
  const met = recovery ? recovery.approvals.length >= threshold : false

  return (
    <>
      <PageHead code="// social recovery" title="Guardians">
        Guardians can rotate your passkey if a device is lost. They never touch funds, and every recovery waits out a timelock you can cancel.
      </PageHead>

      <div className="grid gap-5 lg:grid-cols-[1.3fr_1fr]">
        <Panel label={`Guardians · ${guardians.length}/7`}>
          {guardians.length === 0 ? (
            <Empty icon={<Users className="size-5" />} title="No guardians yet">
              Use addresses you control on other devices, or people you trust. Two or three is a good start.
            </Empty>
          ) : (
            <ul className="divide-y divide-line">
              {guardians.map((g, i) => (
                <li key={g.id} className="flex items-center gap-4 px-5 py-3.5">
                  <span className="font-mono text-xs text-faint">{String(i + 1).padStart(2, '0')}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm">{g.label}</span>
                    <CopyText value={g.address} display={short(g.address, 8)} className="text-[11px] text-dim" />
                  </span>
                  <span className="hidden font-mono text-[11px] text-faint sm:block">{ago(g.addedAt)}</span>
                  <button onClick={() => approve(removeGuardianPlan(g.id))} className="text-faint hover:text-bad" aria-label={`Remove ${g.label}`}>
                    <Trash2 className="size-4" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form
            className="grid gap-3 border-t border-line p-5 sm:grid-cols-[1fr_2fr_auto] sm:items-end"
            onSubmit={(e) => {
              e.preventDefault()
              if (addrOk) add()
            }}
          >
            <Field label="Name" placeholder="Laptop, Mum…" value={label} maxLength={24} onChange={(e) => setLabel(e.target.value)} />
            <Field label="Address" placeholder="Solana address" value={addr} onChange={(e) => setAddr(e.target.value)} spellCheck={false} />
            <Button variant="primary" type="submit" disabled={!addrOk} className="h-11">
              <Plus className="size-4" /> Add
            </Button>
          </form>
        </Panel>

        <div className="space-y-5">
          <Panel label="Rules">
            <div className="space-y-5 p-5">
              <div>
                <p className="micro mb-2">Approvals needed</p>
                <div className="flex items-center gap-1.5">
                  {Array.from({ length: Math.max(guardians.length, 1) }).map((_, i) => (
                    <button
                      key={i}
                      disabled={!guardians.length}
                      onClick={() => setT(i + 1)}
                      className={cx('h-10 flex-1 rounded-full font-mono text-sm font-medium transition-colors', i < t ? 'bg-acid text-on-acid' : 'bg-raise text-faint hover:text-fg')}
                    >
                      {i + 1}
                    </button>
                  ))}
                </div>
                <p className="mt-2 font-mono text-xs text-dim">
                  {t} of {guardians.length || '—'} guardians
                </p>
              </div>
              <div>
                <p className="micro mb-2">Timelock</p>
                <Segmented
                  value={lock}
                  onChange={setLock}
                  options={[
                    { value: 12, label: '12h' },
                    { value: 24, label: '24h' },
                    { value: 48, label: '48h' },
                    { value: 72, label: '72h' },
                    { value: 168, label: '7d' },
                  ]}
                />
              </div>
              <Button variant="primary" className="w-full" disabled={!dirty} onClick={() => approve(recoveryConfigPlan(t, lock))}>
                Save rules
              </Button>
            </div>
          </Panel>

          {client?.session && <LiveRecoveries />}
          {!client?.session && <Panel label="Recovery drill">
            {!recovery ? (
              <div className="p-5">
                <p className="text-sm text-dim">See what happens when guardians start a recovery. Runs locally, nothing is signed.</p>
                <Button className="mt-4 w-full" disabled={guardians.length < threshold} onClick={rehearse}>
                  <BellRing className="size-4" /> Start rehearsal
                </Button>
              </div>
            ) : (
              <div className="p-5">
                <p className="flex items-center gap-2 text-sm text-warn">
                  <BellRing className="size-4" /> Recovery in progress. Owner notified.
                </p>
                <ul className="mt-4 space-y-1.5">
                  {guardians.map((g) => {
                    const ok = recovery.approvals.includes(g.id)
                    return (
                      <li key={g.id} className="flex items-center justify-between text-sm">
                        <span>{g.label}</span>
                        {ok ? (
                          <span className="font-mono text-xs text-acid-ink">approved</span>
                        ) : (
                          <button onClick={() => approveAs(g.id)} className="font-mono text-xs text-dim underline hover:text-fg">
                            approve as
                          </button>
                        )}
                      </li>
                    )
                  })}
                </ul>
                <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-line">
                  <div className="h-full rounded-full bg-acid transition-all duration-500" style={{ width: `${Math.min(100, (recovery.approvals.length / threshold) * 100)}%` }} />
                </div>
                <p className="mt-3 flex items-center gap-2 font-mono text-xs text-dim">
                  <Clock className="size-3.5" />
                  {met ? (now < unlockAt ? `executable in ${until(unlockAt)}` : 'executable now') : `${recovery.approvals.length}/${threshold} approvals`}
                </p>
                <Button variant="danger" className="mt-4 w-full" onClick={cancel}>
                  Cancel recovery
                </Button>
              </div>
            )}
          </Panel>}
        </div>
      </div>
    </>
  )
}

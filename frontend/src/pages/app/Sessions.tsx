import { useMemo, useState } from 'react'
import { Copy, KeyRound, Plus, RefreshCw } from 'lucide-react'
import { toast } from '../../components/Toast'
import { approve } from '../../components/Approval'
import { Button, CopyText, Empty, Field, PageHead, Panel, Segmented, cx, until } from '../../components/ui'
import { short } from '../../lib/bytes'
import { useNow } from '../../lib/hooks'
import { revokeSessionPlan, sessionPlan } from '../../lib/plan'
import { KLYRO_PROGRAM_ID, SYSTEM_PROGRAM_ID, TOKEN_PROGRAM_ID, newSessionKey } from '../../lib/solana'
import { useStore } from '../../lib/store'

const programs = [
  { id: SYSTEM_PROGRAM_ID, label: 'System', note: 'SOL transfers' },
  { id: TOKEN_PROGRAM_ID, label: 'SPL Token', note: 'token transfers' },
  { id: KLYRO_PROGRAM_ID, label: 'Klyro', note: 'nested smart-account calls' },
]

export default function Sessions() {
  const sessions = useStore((s) => s.sessions)
  const now = useNow()
  const [label, setLabel] = useState('')
  const [limit, setLimit] = useState('25')
  const [hours, setHours] = useState(24)
  const [picked, setPicked] = useState<string[]>([SYSTEM_PROGRAM_ID])
  const [seed, setSeed] = useState(0)
  const key = useMemo(() => newSessionKey(), [seed]) // eslint-disable-line react-hooks/exhaustive-deps

  const live = sessions.filter((s) => !s.revokedAt && s.expiresAt > now)
  const past = sessions.filter((s) => s.revokedAt || s.expiresAt <= now)

  async function create() {
    if (await approve(sessionPlan(label.trim() || 'dApp session', key, Number(limit) || 0, hours, picked))) {
      setLabel('')
      setSeed((n) => n + 1)
    }
  }

  return (
    <>
      <PageHead code="// session keys" title="Session keys">
        Temporary keys that apps can use without a passkey prompt, limited to the programs, amount and time you set.
      </PageHead>

      <div className="grid gap-5 lg:grid-cols-[1fr_1.2fr]">
        <Panel label="New session">
          <form
            className="space-y-5 p-5"
            onSubmit={(e) => {
              e.preventDefault()
              create()
            }}
          >
            <Field label="App" placeholder="Tensor, a game…" value={label} maxLength={24} onChange={(e) => setLabel(e.target.value)} />
            <Field label="Spend limit" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value.replace(/[^\d.]/g, ''))} suffix="USDC" />
            <div>
              <p className="micro mb-2">Expires after</p>
              <Segmented
                value={hours}
                onChange={setHours}
                options={[
                  { value: 1, label: '1h' },
                  { value: 6, label: '6h' },
                  { value: 24, label: '24h' },
                  { value: 72, label: '3d' },
                  { value: 168, label: '7d' },
                ]}
              />
            </div>
            <div>
              <p className="micro mb-2">Allowed programs</p>
              <div className="space-y-1.5">
                {programs.map((p) => {
                  const on = picked.includes(p.id)
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setPicked((x) => (on ? x.filter((y) => y !== p.id) : [...x, p.id]))}
                      className={cx('flex w-full items-center gap-3 rounded-xl border px-3.5 py-3 text-left transition-colors', on ? 'border-acid-ink/50 bg-acid/15' : 'border-line hover:border-line-strong')}
                    >
                      <span className={cx('grid size-4 place-items-center rounded-[5px] border transition-colors', on ? 'border-acid-ink bg-acid' : 'border-line-strong')} />
                      <span className="text-sm">{p.label}</span>
                      <span className="ml-auto font-mono text-[11px] text-dim">{p.note}</span>
                    </button>
                  )
                })}
              </div>
            </div>
            <div className="rounded-xl border border-line bg-ink p-3">
              <div className="flex items-center justify-between">
                <p className="micro">Session public key · ed25519</p>
                <button type="button" onClick={() => setSeed((n) => n + 1)} className="text-faint hover:text-acid-ink" aria-label="New key">
                  <RefreshCw className="size-3.5" />
                </button>
              </div>
              <p className="mt-1 truncate font-mono text-xs">{key.publicKey}</p>
            </div>
            <Button variant="primary" type="submit" className="w-full" disabled={!picked.length || !(Number(limit) > 0)}>
              <Plus className="size-4" /> Authorize session
            </Button>
          </form>
        </Panel>

        <div className="space-y-5">
          <Panel label={`Active · ${live.length}`}>
            {live.length === 0 ? (
              <Empty icon={<KeyRound className="size-5" />} title="No active sessions" />
            ) : (
              <ul className="divide-y divide-line">
                {live.map((s) => {
                  const total = s.expiresAt - s.createdAt
                  const left = Math.max(0, s.expiresAt - now)
                  return (
                    <li key={s.id} className="px-5 py-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm">{s.label}</p>
                          <CopyText value={s.publicKey} display={short(s.publicKey, 6)} className="text-[11px] text-dim" />
                        </div>
                        <div className="flex shrink-0 gap-1.5">
                          {s.secretKey && (
                            <Button
                              className="h-8 px-3 text-xs"
                              onClick={() =>
                                navigator.clipboard.writeText(s.secretKey!).then(
                                  () => toast.success('Session key copied', `Paste it into ${s.label} only. It can spend up to ${s.limit} USDC until ${new Date(s.expiresAt).toLocaleString()}.`),
                                  () => toast.error('Could not copy', 'Your browser blocked clipboard access.'),
                                )
                              }
                            >
                              <Copy className="size-3.5" /> Copy key
                            </Button>
                          )}
                          <Button variant="danger" className="h-8 px-3 text-xs" onClick={() => approve(revokeSessionPlan(s.id))}>
                            Revoke
                          </Button>
                        </div>
                      </div>
                      <div className="mt-3 grid grid-cols-3 gap-3 font-mono text-[11px]">
                        <span>
                          <span className="block text-faint">limit</span>
                          {s.spent}/{s.limit} USDC
                        </span>
                        <span>
                          <span className="block text-faint">programs</span>
                          {s.programs.length}
                        </span>
                        <span className="tabular-nums">
                          <span className="block text-faint">expires</span>
                          {until(s.expiresAt)}
                        </span>
                      </div>
                      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-line">
                        <div className="h-full rounded-full bg-acid transition-[width] duration-1000" style={{ width: `${(left / total) * 100}%` }} />
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </Panel>
          {past.length > 0 && (
            <Panel label="Ended">
              <ul className="divide-y divide-line">
                {past.slice(0, 6).map((s) => (
                  <li key={s.id} className="flex items-center justify-between px-5 py-3 text-sm text-dim">
                    <span>{s.label}</span>
                    <span className="font-mono text-[11px]">{s.revokedAt ? 'revoked' : 'expired'}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      </div>
    </>
  )
}

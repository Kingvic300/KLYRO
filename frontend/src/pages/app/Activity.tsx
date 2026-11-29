import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowUpRight, History } from 'lucide-react'
import { Dot, Empty, PageHead, Panel, Segmented, ago } from '../../components/ui'
import { short } from '../../lib/bytes'
import { explorer, getSignatures, type SigInfo } from '../../lib/solana'
import { useStore } from '../../lib/store'
import { activity as serverActivity, client, type ServerActivity } from '../../lib/backend'

const KIND: Record<string, string> = { account_created: 'Smart account created', transfer_sol: 'Sent SOL', transfer_token: 'Sent tokens', sol_received: 'Received SOL', token_received: 'Received tokens', signer_added: 'Signer added', signer_removed: 'Signer removed', policy_changed: 'Limits changed', guardians_changed: 'Guardians changed', recovery_started: 'Recovery started', recovery_approved: 'Recovery approved', recovery_executed: 'Recovery completed', recovery_cancelled: 'Recovery cancelled' }

type Filter = 'all' | 'signed' | 'chain'

export default function Activity() {
  const account = useStore((s) => s.account)!
  const activity = useStore((s) => s.activity)
  const [sigs, setSigs] = useState<SigInfo[]>([])
  const [filter, setFilter] = useState<Filter>('all')

  const [server, setServer] = useState<ServerActivity[] | null>(null)
  useEffect(() => {
    getSignatures(account.vault, 25).then(setSigs).catch(() => setSigs([]))
    // The indexer's feed (relayed and incoming, deduplicated) when signed in to the server.
    if (client?.session) serverActivity().then((r) => setServer(r.items)).catch(() => setServer(null))
  }, [account.vault])

  const rows = [
    ...(filter !== 'chain' ? activity.filter((a) => !(server && a.signature && server.some((x) => x.signature === a.signature))).map((a) => ({ id: a.id, at: a.at, title: a.title, sub: a.detail ?? '', status: a.status, href: a.ref && a.kind === 'airdrop' ? explorer('tx', a.ref) : undefined })) : []),
    ...(filter !== 'signed'
      ? server
        ? server.map((s) => ({ id: s.id + s.signature, at: s.at ? Date.parse(s.at) : 0, title: KIND[s.kind] ?? s.kind, sub: short(s.signature, 10), status: s.status, href: explorer('tx', s.signature) }))
        : sigs.map((s) => ({ id: s.signature, at: (s.blockTime ?? 0) * 1000, title: s.err ? 'Failed transaction' : 'On-chain transaction', sub: short(s.signature, 10), status: s.err ? 'failed' : 'confirmed', href: explorer('tx', s.signature) }))
      : []),
  ].sort((a, b) => b.at - a.at)

  return (
    <>
      <PageHead title="Activity" actions={<Segmented value={filter} onChange={setFilter} options={[{ value: 'all', label: 'All' }, { value: 'signed', label: 'Signed here' }, { value: 'chain', label: 'On-chain' }]} />}>
        Actions you signed in Klyro and transactions that touched your vault.
      </PageHead>
      <Panel>
        {rows.length === 0 ? (
          <Empty icon={<History className="size-5" />} title="No activity yet" />
        ) : (
          <ul className="divide-y divide-line">
            <AnimatePresence initial={false}>
              {rows.map((r) => (
                <motion.li key={r.id} layout initial={{ opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 12 }}>
                  {(() => {
                    const inner = (
                      <>
                        <Dot tone={r.status === 'failed' ? 'bad' : r.status === 'signed' || r.status === 'queued' ? 'warn' : 'acid'} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{r.title}</span>
                          <span className="block truncate font-mono text-xs text-dim">{r.sub}</span>
                        </span>
                        <span className="shrink-0 text-right text-sm text-dim">
                          <span className="block">{r.status === 'signed' ? 'Signed, queued' : r.status[0].toUpperCase() + r.status.slice(1)}</span>
                          <span className="block text-xs text-faint">{r.at ? ago(r.at) : ''}</span>
                        </span>
                        {r.href && <ArrowUpRight className="size-4 shrink-0 text-faint" />}
                      </>
                    )
                    return r.href ? (
                      <a href={r.href} target="_blank" rel="noreferrer" className="flex items-center gap-4 px-5 py-3.5 transition-colors hover:bg-raise">
                        {inner}
                      </a>
                    ) : (
                      <div className="flex items-center gap-4 px-5 py-3.5">{inner}</div>
                    )
                  })()}
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        )}
      </Panel>
    </>
  )
}

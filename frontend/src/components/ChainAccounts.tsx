import { Busy } from './Spin'
import { useEffect, useState } from 'react'
import { KeyRound, Layers } from 'lucide-react'
import { Button, CopyText, Dot, Panel, SkeletonPanel, cx } from './ui'
import { CAPABILITY_LABEL, CONTROLLER_LABEL, profileOf, protections, statusOf, useChainProfiles } from '../lib/capabilities'
import { ensureSignedIn, identity, myAddress, onSignedIn, short, stellarToken, type ChainAccount, type ChainProfile, type MyAccounts } from '../lib/stellar'
import { toast } from './Toast'

const ORDER = ['stellar', 'starknet', 'sui', 'evm', 'solana']
const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/**
 * Every account of the person's Klyro identity, one per chain (GET /v1/me/accounts), each with its
 * lifecycle and what it protects, worded from the chain's profile (GET /v1/chains).
 */
export function ChainAccounts({ className }: { className?: string }) {
  const profiles = useChainProfiles()
  const [data, setData] = useState<MyAccounts | null | 'failed'>(null)
  const [signedIn, setSignedIn] = useState(!!stellarToken())
  const [busy, setBusy] = useState(false)
  const address = myAddress()

  useEffect(() => onSignedIn(() => setSignedIn(true)), [])
  useEffect(() => {
    if (!address || !signedIn) return
    identity.accounts().then(setData, () => setData('failed'))
  }, [address, signedIn])

  if (!address) return null
  if (!signedIn)
    return (
      <Panel className={className} label="Your accounts on every network" aside={<Layers className="size-3.5 text-dim" />}>
        <div className="flex flex-wrap items-center justify-between gap-3 p-5 text-sm">
          <p className="text-dim">Your fingerprint or face controls an account on each network Klyro runs. Confirm it's you to see them.</p>
          <Button
            disabled={busy}
            onClick={() => {
              setBusy(true)
              ensureSignedIn()
                .then(
                  () => setSignedIn(true),
                  (e: Error) => toast.error('Could not sign in', e.message),
                )
                .finally(() => setBusy(false))
            }}
          >
            {busy ? <Busy>Waiting for your fingerprint or face…</Busy> : 'Show my accounts'}
          </Button>
        </div>
      </Panel>
    )
  if (data === 'failed') return null
  if (!data) return <SkeletonPanel className={className} rows={3} />

  const accounts = [...data.accounts].sort((a, b) => ORDER.indexOf(a.chain) - ORDER.indexOf(b.chain) || a.network.localeCompare(b.network))
  const devices = data.passkeys.filter((p) => p.status === 'active').length
  return (
    <Panel className={className} label="Your accounts on every network" aside={<Layers className="size-3.5 text-dim" />}>
      <p className="flex items-center gap-2 border-b border-line px-5 py-2.5 text-xs text-dim">
        <KeyRound className="size-3.5" /> One Klyro identity, {devices} {devices === 1 ? 'passkey' : 'passkeys'}
      </p>
      <ul className="divide-y divide-line" aria-label="Chain accounts">
        {accounts.map((a) => (
          <AccountRow key={`${a.chain}:${a.network}`} a={a} p={profileOf(profiles, a.chain, a.network)} />
        ))}
      </ul>
    </Panel>
  )
}

function AccountRow({ a, p }: { a: ChainAccount; p?: ChainProfile }) {
  const s = statusOf(a, p)
  const name = p?.name ?? titleCase(a.chain)
  const g = p ? protections(p) : null
  const receiveOnly = p?.capabilities.send === 'none'
  return (
    <li className="space-y-1.5 px-5 py-3.5" data-chain={a.chain} data-network={a.network}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">
            {name}
            {/* EVM names already say the network (Base Sepolia). */}
            {a.chain !== 'evm' && <span className="font-normal text-dim">, {a.network}</span>}
            {receiveOnly && <span className="ml-2 rounded-full border border-line px-2 py-0.5 text-xs font-normal text-dim">Receive only</span>}
          </p>
          <CopyText value={a.address} display={short(a.address)} className="text-xs" />
        </div>
        <span className="flex shrink-0 items-center gap-2 text-xs" title={s.detail}>
          <Dot tone={s.tone} /> {s.label}
        </span>
      </div>
      <p className="text-xs text-dim">
        {CONTROLLER_LABEL[a.controller]}, {a.keys.active} {a.keys.active === 1 ? 'key' : 'keys'}
        {a.controller === 'native_passkey' && ' (this network allows one per address)'}
      </p>
      {s.tone !== 'acid' && <p className="text-xs text-dim">{s.detail}</p>}
      {g && (
        <details className="group text-xs">
          <summary className="cursor-pointer text-dim underline-offset-2 hover:underline">What protects this account</summary>
          <dl className="mt-2 space-y-1.5">
            <Group title="Enforced by the account itself, wherever you sign" items={g.onchain} tone="text-fg" />
            <Group title="Checked by Klyro only when you send through Klyro" items={g.relayer} tone="text-warn" />
            <Group title="Not available on this network" items={g.none} tone="text-faint" />
          </dl>
        </details>
      )}
    </li>
  )
}

function Group({ title, items, tone }: { title: string; items: (keyof typeof CAPABILITY_LABEL)[]; tone: string }) {
  if (!items.length) return null
  return (
    <div>
      <dt className="text-dim">{title}</dt>
      <dd className={cx(tone)}>{items.map((c) => CAPABILITY_LABEL[c]).join(', ')}</dd>
    </div>
  )
}

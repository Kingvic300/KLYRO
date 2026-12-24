/**
 * As a guardian: approve a friend's request to move their Klyro wallet to a new sign-in device. One
 * confirmation approves it on every network the friend's wallet has.
 */
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { AlertTriangle, ShieldCheck } from 'lucide-react'
import { reviewStellar } from '../../components/StellarReview'
import { StellarGate } from '../../components/StellarGate'
import { Button, CopyText, PageHead, Panel } from '../../components/ui'
import { toast } from '../../components/Toast'
import { myAddress, short, signSuiRescue, sui, usernames, walletRecovery, type SuiRescue, type WalletRecovery } from '../../lib/stellar'

export default function GuardianApprove() {
  return (
    <>
      <PageHead title="Approve a recovery">A friend lost their phone and asked you, as their guardian, to help them back into their wallet.</PageHead>
      <StellarGate>
        <Inner />
      </StellarGate>
    </>
  )
}

function Inner() {
  const [q] = useSearchParams()
  const rescue = q.get('rescue')
  return rescue ? <SuiRescueApprove id={rescue} /> : <RecoveryApprove />
}

/**
 * After a friend's recovery: move what is left at their earlier Sui address into their Sui account.
 * This device checks the destination is the friend's current account (from Stellar) before signing.
 */
function SuiRescueApprove({ id }: { id: string }) {
  const [r, setR] = useState<SuiRescue | null>(null)
  const [name, setName] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    sui.getRescue(id).then(
      (x) => {
        setR(x)
        usernames.of(x.ward).then((u) => setName(u.name), () => {})
      },
      (e) => toast.error('Not found', (e as Error).message),
    )
  }, [id])
  const approve = async () => {
    if (!r) return
    setBusy(true)
    try {
      setR(await signSuiRescue(r))
    } catch (e) {
      toast.error('Not approved', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  if (!r) return null
  const left = Math.max(0, r.plan.threshold - r.signed.length)
  return (
    <Panel>
      <div className="space-y-4 p-5">
        <div>
          <p className="micro">Friend</p>
          <p className="mt-1 text-lg">{name ? `@${name}` : short(r.ward)}</p>
        </div>
        <div>
          <p className="micro">Move on Sui</p>
          <p className="mt-1 text-lg">
            {+r.amount} {r.asset}
          </p>
          <p className="text-xs text-dim">
            From their earlier address {short(r.from)} into their Sui account {short(r.to)}. Your device checks that address is theirs before you approve.
          </p>
        </div>
        {r.status === 'sent' ? (
          <p className="flex items-center gap-2 text-sm text-mint">
            <ShieldCheck className="size-4" /> Done: the money is in your friend’s Sui account.{' '}
            {r.explorer && (
              <a href={r.explorer} target="_blank" rel="noreferrer" className="underline underline-offset-2">
                View
              </a>
            )}
          </p>
        ) : r.status === 'failed' ? (
          <p className="text-sm text-warn">Sui refused the transfer{r.error ? `: ${r.error}` : ''}. Ask your friend to send a new request.</p>
        ) : r.status === 'expired' ? (
          <p className="text-sm text-dim">This request expired. Ask your friend for a new one.</p>
        ) : (
          <>
            <p className="text-sm text-dim">
              {r.signed.length} of {r.plan.threshold} guardians approved{left ? `; ${left} more needed` : ''}.
            </p>
            <Button variant="primary" className="h-11 w-full" disabled={busy || r.status !== 'collecting'} onClick={approve}>
              Approve moving it
            </Button>
          </>
        )}
      </div>
    </Panel>
  )
}

function RecoveryApprove() {
  const [q] = useSearchParams()
  const ward = q.get('ward') ?? ''
  const key = q.get('key') ?? ''
  const [r, setR] = useState<WalletRecovery | null>(null)
  const [name, setName] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!ward) return
    walletRecovery.get(ward, key).then(setR, (e) => toast.error('Not found', (e as Error).message))
    usernames.of(ward).then((x) => setName(x.name), () => {})
  }, [ward, key])
  const me = myAddress()
  const guarding = !!me && !!r?.networks.stellar?.guardians.includes(me)
  const asked = r?.pending?.publicKey === key
  const approve = async () => {
    const st = { type: 'guardian_approve', ward, newKey: key } as const
    // The friend's Starknet account, approved by this wallet's own Starknet account in the same confirmation.
    const sn = r?.starknet && r.networks.starknet?.guardians.length ? ({ type: 'guardian_approve', ward: r.starknet, newKey: key } as const) : undefined
    const ok = await reviewStellar(st, sn ? { everywhere: sn } : {})
    if (ok) setDone(true)
  }
  if (!ward || !key) return <Panel><p className="p-5 text-sm text-dim">This link is incomplete. Ask your friend to send it again.</p></Panel>
  return (
    <Panel>
      <div className="space-y-4 p-5">
        <div>
          <p className="micro">Wallet</p>
          <p className="mt-1 text-lg">{name ? `@${name}` : short(ward)}</p>
          <CopyText value={ward} display={short(ward)} className="text-xs" />
        </div>
        <div>
          <p className="micro">New sign-in device</p>
          <p className="mt-1 font-mono text-xs break-all text-dim">{key.slice(0, 24)}…</p>
        </div>
        <p className="flex gap-2 rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" /> Only approve if your friend asked you themselves, by a call or in person. Whoever holds the new passkey gets the wallet.
        </p>
        {!r ? null : !guarding ? (
          <p className="text-sm text-dim">You are not a guardian of this wallet, so you can't approve this.</p>
        ) : !asked ? (
          <p className="text-sm text-dim">This wallet has no recovery request for that device. Ask your friend for a new link.</p>
        ) : done ? (
          <p className="flex items-center gap-2 text-sm text-mint">
            <ShieldCheck className="size-4" /> Approved. Your friend can finish once enough guardians approve and the wait is over.
          </p>
        ) : (
          <Button variant="primary" className="h-11 w-full" onClick={approve}>
            Approve this recovery
          </Button>
        )}
      </div>
    </Panel>
  )
}

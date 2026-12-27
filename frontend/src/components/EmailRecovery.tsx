/** Email recovery in Security: Klyro as a guardian that approves a new device only after a code sent to the wallet's email. */
import { Busy } from './Spin'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Mail } from 'lucide-react'
import { emailRecovery } from '../lib/recoveryCode'
import { myAddress, walletRecovery, type AccountState, type Sent, type StellarAction } from '../lib/stellar'
import { SignInPrompt, usePrivate } from './StellarGate'
import { toast } from './Toast'
import { Button, Panel, SkeletonLines } from './ui'

type Act = (a: StellarAction, starknetForm?: StellarAction) => Promise<Sent | null>
/** An email code alone never moves a wallet sooner than this. */
const MIN_WAIT = 48 * 3600

/** Saves the guardians on the account. Those who are Klyro wallets guard the Starknet account too, with their own. */
export async function saveGuardians(act: Act, list: string[], threshold: number, waitSecs: number) {
  const timelockSecs = Math.max(600, waitSecs)
  const map = list.length ? await walletRecovery.accounts(list).catch(() => null) : { items: [] }
  const sn = (map?.items ?? []).map((x) => x.starknet).filter((x): x is string => !!x)
  return act({ type: 'set_recovery', guardians: list, threshold: list.length ? threshold : 0, timelockSecs }, { type: 'set_recovery', guardians: sn, threshold: sn.length ? Math.min(threshold, sn.length) : 0, timelockSecs })
}

/** Adds Klyro as a guardian next to the ones already there. The email is fixed first, then the passkey adds the guardian that answers to it. */
export async function addKlyroGuardian(act: Act, cfg: AccountState['recoveryConfig']) {
  const { guardian } = await emailRecovery.bind(myAddress()!)
  const others = (cfg?.guardians ?? []).filter((g) => g !== guardian)
  const threshold = others.length ? Math.max(1, cfg?.threshold ?? 1) : 1
  const wait = cfg?.guardians.length ? cfg.timelockSecs : MIN_WAIT
  return saveGuardians(act, [...others, guardian], threshold, threshold === 1 ? Math.max(MIN_WAIT, wait) : wait)
}

/** The email guardian's address, to name it in the guardian list. Null until known. */
export function useEmailGuardian() {
  const [g, setG] = useState<string | null>(null)
  useEffect(() => {
    const me = myAddress()
    if (me) emailRecovery.state(me).then((s) => setG(s.enabled ? s.guardian : null), () => {})
  }, [])
  return g
}

export function EmailRecoveryPanel({ state, act }: { state: AccountState; act: Act }) {
  const home = usePrivate((a) => emailRecovery.state(a), [state.recoveryConfig?.guardians.join() ?? ''])
  const [busy, setBusy] = useState(false)
  const s = home.data
  // Off on this server: nothing to offer.
  if (s && !s.enabled) return null
  const cfg = state.recoveryConfig
  const others = s?.enabled ? (cfg?.guardians ?? []).filter((g) => g !== s.guardian) : []
  const change = async (on: boolean) => {
    if (!s?.enabled) return
    setBusy(true)
    try {
      if (on) {
        if (await addKlyroGuardian(act, cfg)) toast.success('Email recovery is on')
      } else if (await saveGuardians(act, others, Math.min(cfg?.threshold ?? 0, others.length), cfg?.timelockSecs ?? MIN_WAIT)) toast.success('Email recovery is off')
      home.reload()
    } catch (e) {
      toast.error('Not changed', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel label="Email recovery" aside={<Mail className="size-3.5 text-dim" />}>
      {home.needsSignIn ? (
        <SignInPrompt onSignIn={home.signIn} what="email recovery" />
      ) : !s ? (
        <div className="p-5">{home.error ? <p className="text-sm text-bad">{home.error}</p> : <SkeletonLines lines={3} />}</div>
      ) : (
        <div className="space-y-4 p-5 text-sm">
          {s.on ? (
            <p>
              On, with <span className="font-medium">{s.email ?? 'your email'}</span>.{' '}
              {cfg!.threshold === 1 ? `If you lose your device, a code sent there starts a ${Math.round(cfg!.timelockSecs / 3600)} hour wait, then your account opens on a new one.` : `A code sent there counts as 1 of the ${cfg!.threshold} approvals you need.`}
            </p>
          ) : (
            <p className="text-dim">Lose your device, and a code sent to your email starts moving your Klyro account on Stellar to a new one. You are alerted at once, and can cancel until the wait ends.</p>
          )}
          <p className="text-dim">Someone who gets into your email could start this too, so keep alerts on. For more safety, add a guardian below and ask for 2 approvals.</p>
          {s.on ? (
            <Button variant="danger" className="w-full" disabled={busy} onClick={() => change(false)}>Turn off email recovery</Button>
          ) : s.verifiedEmail ? (
            <Button variant="primary" className="w-full" disabled={busy || others.length >= 7} onClick={() => change(true)}>{busy ? <Busy>Working…</Busy> : `Turn on with ${s.verifiedEmail}`}</Button>
          ) : (
            <Link to="/app/security/signin" className="inline-flex h-10 w-full items-center justify-center rounded-full border border-line-strong text-sm font-medium">Add your email first</Link>
          )}
        </div>
      )}
    </Panel>
  )
}

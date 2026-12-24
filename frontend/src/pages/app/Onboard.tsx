/** Making a wallet or signing in: passkey, PIN, or a phone by QR code. */
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowLeft, Check, Fingerprint } from 'lucide-react'
import { BlinkFace } from '../../components/BlinkFace'
import { Core } from '../../components/Core'
import { Logo } from '../../components/Logo'
import { PinField } from '../../components/PinField'
import { PhoneHandoff } from '../../components/PhoneHandoff'
import { askForPin } from './CreatePin'
import { toast } from '../../components/Toast'
import { Button, Field, ThemeToggle, cx, ease } from '../../components/ui'
import { Avatar } from '../../components/Pro'
import { fromB64, fromB64url, short, toB64 } from '../../lib/bytes'
import { lookupAccount, registerAccount, relayReady, serverSignIn } from '../../lib/backend'
import {
  capabilities,
  createBrowserKey,
  createPasskey,
  discoverPasskey,
  explainPasskeyError,
  isPhone,
  MIN_PIN,
  unlockBrowserKey,
  type Capabilities,
  type PasskeyRecord,
} from '../../lib/passkey'
import { deriveSmartAccount, deriveVault } from '../../lib/solana'
import { BROWSER_CAP } from '../../lib/plan'
import { getState, log, markUnlocked, setState, type Account } from '../../lib/store'
import { StellarError, adoptStellarSession, signInWithAnyPasskey } from '../../lib/stellar'
import { Spin } from '../../components/Spin'

type Step = { label: string; state: 'wait' | 'run' | 'ok' }
type Method = 'passkey' | 'phone'

const promises = [
  { title: 'Nothing to write down', body: 'Your key lives in your device or browser, never in a phrase you have to store.' },
  { title: 'Recover without a phrase', body: 'Add guardians later. They can restore access after a timelock you control.' },
  { title: 'No gas tokens needed', body: 'Each payment carries its own small network fee (from $0.01), paid in USDC or the coin you send. You never need to buy SOL, ETH or any other gas token first.' },
]

/** `here`: start with this computer's own fingerprint or face, not the phone. `onBack`: shown instead of the link to the public site. */
export default function Onboard({ here, onBack }: { here?: boolean; onBack?: () => void }) {
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [caps, setCaps] = useState<Capabilities | null>(null)
  const [method, setMethod] = useState<Method>(isPhone() || here ? 'passkey' : 'phone')
  const [steps, setSteps] = useState<Step[] | null>(null)
  const [unlocking, setUnlocking] = useState<string | null>(null)
  const [unlockPin, setUnlockPin] = useState('')
  // Offered only after a passkey fails to be created: a PIN-protected key in this browser, with lower limits.
  const [offerPin, setOfferPin] = useState(false)
  const [pinMode, setPinMode] = useState(false)
  const [newPin, setNewPin] = useState('')
  const [newPin2, setNewPin2] = useState('')
  const known = Object.values(getState().registry ?? {})
  const done = !!steps?.every((s) => s.state === 'ok')

  useEffect(() => {
    capabilities().then((c) => {
      setCaps(c)
      // Laptops and desktops never open a passkey prompt of their own: they hand off to the phone. A phone with no passkey support does too.
      if ((!isPhone() && !here) || !c.webauthn || (isPhone() && !c.platform)) setMethod('phone')
    })
  }, [here])

  const mark = (i: number, state: Step['state']) => setSteps((s) => s && s.map((x, j) => (j === i ? { ...x, state } : x)))
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const fail = (e: unknown) => {
    const x = explainPasskeyError(e)
    toast.error(x.title, x.body)
  }

  async function finish(rec: PasskeyRecord, pinUsed?: string) {
    mark(0, 'ok')
    mark(1, 'run')
    const [address, bump] = deriveSmartAccount(fromB64(rec.publicKey))
    const live = await relayReady()
    let createdTx: string | undefined
    if (live) {
      // Creates the smart account on-chain (fees sponsored). The passkey signs once more to prove it holds the key.
      const limits = rec.kind === 'browser' ? BROWSER_CAP : { perTx: getState().policy.perTxLimit, daily: getState().policy.dailyLimit }
      const out = await registerAccount(rec, pinUsed, limits)
      if (out.account.address !== address) throw new Error('The server derived a different account address.')
      createdTx = out.signature
    } else await pause(350)
    mark(1, 'ok')
    mark(2, 'run')
    await pause(300)
    const [vault] = deriveVault(address)
    mark(2, 'ok')
    await pause(400)
    const acct: Account = { passkey: rec, address, bump, vault }
    setState((s) => ({
      ...s,
      account: acct,
      registry: { ...s.registry, [rec.credentialId]: acct },
      policy:
        rec.kind === 'browser'
          ? { ...s.policy, perTxLimit: Math.min(s.policy.perTxLimit, BROWSER_CAP.perTx), dailyLimit: Math.min(s.policy.dailyLimit, BROWSER_CAP.daily) }
          : s.policy,
    }))
    markUnlocked()
    if (live) {
      log({ kind: 'create', title: 'Smart account created', detail: createdTx ? `tx ${createdTx.slice(0, 10)}…` : 'already on-chain', status: 'confirmed', ref: address, signature: createdTx })
      toast.success('Wallet created', 'Your smart account is live on-chain. Fees were sponsored.')
    } else {
      log({ kind: 'create', title: 'Klyro wallet created', detail: 'signed in with your fingerprint or face', status: 'signed', ref: address })
      toast.success('Welcome to Klyro', 'Your wallet is ready.')
    }
  }

  async function create() {
    const name = label.trim() || 'My Klyro wallet'
    setBusy(true)
    setSteps([
      { label: 'Set up fingerprint or face', state: 'run' },
      { label: 'Derive your smart account', state: 'wait' },
      { label: 'Derive your deposit address', state: 'wait' },
    ])
    try {
      const rec = await createPasskey(name)
      // A new wallet: "Create your PIN" comes next (a browser key already opens with its own PIN).
      if (rec.kind !== 'browser') askForPin(rec.credentialId)
      await finish(rec)
    } catch (e) {
      setSteps(null)
      setOfferPin(true)
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  async function createWithPin() {
    const name = label.trim() || 'My Klyro wallet'
    if (newPin !== newPin2) return toast.error('PINs do not match', 'Type the same PIN twice.')
    setBusy(true)
    setSteps([
      { label: 'Create your key', state: 'run' },
      { label: 'Derive your smart account', state: 'wait' },
      { label: 'Derive your deposit address', state: 'wait' },
    ])
    try {
      const rec = await createBrowserKey(name, newPin)
      await finish(rec, newPin)
    } catch (e) {
      setSteps(null)
      toast.error('Could not create the wallet', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function signInPasskey() {
    setBusy(true)
    try {
      if (await relayReady()) {
        // Works on a new device too: the server finds the account for a synced passkey after verifying it.
        const out = await lookupAccount()
        const known = getState().registry[out.signer.credentialId]
        const acct: Account = known ?? {
          passkey: { kind: out.signer.kind, credentialId: out.signer.credentialId, publicKey: toB64(fromB64url(out.signer.publicKey)), publicKeySpki: '', rpId: location.hostname, label: 'Synced sign-in', createdAt: Date.now(), signCount: 0 },
          address: out.account.address,
          bump: deriveSmartAccount(fromB64url(out.signer.publicKey))[1],
          vault: out.account.vault,
        }
        setState((s) => ({ ...s, account: acct, registry: { ...s.registry, [acct.passkey.credentialId]: acct } }))
        markUnlocked()
        toast.success(known ? `Welcome back, ${acct.passkey.label}` : 'Signed in', known ? undefined : 'Found your account for this fingerprint or face sign-in.')
        return
      }
      // No Solana relay: find the account through Stellar instead, which knows every Klyro passkey.
      const st = await signInWithAnyPasskey().catch((e: Error) => {
        // No account for that device: say so. Server unreachable: fall back to this device's own list.
        // Anything else (the person cancelled the prompt) stops here rather than asking again.
        if (e instanceof StellarError) return e.status === 401 ? e : null
        throw e
      })
      if (st && !(st instanceof Error)) {
        const { acct, known } = adoptStellarSession(st)
        toast.success(known ? `Welcome back, ${acct.passkey.label}` : 'Signed in', known ? undefined : 'Found your Klyro account for this fingerprint or face sign-in.')
        return
      }
      if (st instanceof Error) {
        toast.info('No account for this fingerprint or face sign-in', st.message)
        return
      }
      const id = await discoverPasskey()
      const acct = getState().registry[id]
      if (!acct) {
        toast.info('Set up on another device', 'The Klyro server is not reachable, so this device cannot look up your account.')
        return
      }
      setState((s) => ({ ...s, account: acct }))
      markUnlocked()
      toast.success(`Welcome back, ${acct.passkey.label}`)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  async function signInKnown(acct: Account) {
    if (acct.passkey.kind !== 'browser') return signInPasskey()
    if (unlocking !== acct.passkey.credentialId) {
      setUnlocking(acct.passkey.credentialId)
      setUnlockPin('')
      return
    }
    setBusy(true)
    try {
      await unlockBrowserKey(acct.passkey, unlockPin)
      if (await relayReady()) await serverSignIn(acct.passkey, unlockPin).catch(() => {})
      setState((s) => ({ ...s, account: acct }))
      markUnlocked()
      toast.success(`Welcome back, ${acct.passkey.label}`)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const passkeyNote = !caps
    ? 'Checking this device…'
    : !caps.webauthn
      ? 'This browser can’t use fingerprint or face sign-in.'
      : isPhone()
        ? 'Face ID, your fingerprint or your screen lock.'
        : 'Your browser shows a QR code: scan it with your phone. Keep Bluetooth on for both devices.'

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-16 items-center justify-between px-5 sm:px-8 2xl:px-16">
        <Logo />
        <div className="flex items-center gap-2">
          {onBack ? (
            <button type="button" onClick={onBack} className="flex items-center gap-1.5 rounded-full px-3 py-2 text-sm text-dim hover:text-fg">
              <ArrowLeft className="size-4" /> Back
            </button>
          ) : (
            <Link to="/" className="hidden items-center gap-1.5 rounded-full px-3 py-2 text-sm text-dim hover:text-fg sm:flex">
              <ArrowLeft className="size-4" /> Back to site
            </Link>
          )}
          <ThemeToggle />
        </div>
      </header>

      <main className="grid flex-1 gap-4 px-3 pb-3 sm:px-5 sm:pb-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <motion.section initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease }} className="flex items-center justify-center px-2 py-10 sm:px-8">
          <div className="w-full">
            <h1 className="font-display text-4xl leading-[1.05] font-semibold tracking-tight sm:text-5xl">Create your wallet</h1>
            <p className="mt-4 text-lg leading-relaxed text-dim">{method === 'phone' ? 'Use your phone: Face ID or your fingerprint protects your wallet.' : isPhone() ? 'Face ID or your fingerprint protects your wallet. No password, no seed phrase.' : 'Scan a QR code with your phone: Face ID or your fingerprint protects your wallet. No password, no seed phrase.'}</p>

            <AnimatePresence mode="wait">
              {steps ? (
                <motion.ol key="steps" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="card mt-8 divide-y divide-line">
                  {steps.map((s) => (
                    <li key={s.label} className="flex items-center gap-3.5 px-5 py-4">
                      <span
                        className={cx(
                          'grid size-7 place-items-center rounded-full transition-colors duration-300',
                          s.state === 'ok' ? 'bg-mint text-white' : s.state === 'run' ? 'bg-acid text-on-acid' : 'bg-raise text-faint',
                        )}
                      >
                        {s.state === 'ok' ? (
                          <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }}>
                            <Check className="size-4" strokeWidth={3} />
                          </motion.span>
                        ) : s.state === 'run' ? (
                          <Spin className="size-4" />
                        ) : (
                          <span className="size-1.5 rounded-full bg-current" />
                        )}
                      </span>
                      <span className={cx('font-medium', s.state === 'wait' && 'text-faint')}>{s.label}</span>
                    </li>
                  ))}
                </motion.ol>
              ) : (
                <motion.form
                  key="form"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  className="mt-8 space-y-5"
                  onSubmit={(e) => {
                    e.preventDefault()
                    create()
                  }}
                >
                  {method === 'phone' ? (
                    <>
                      <PhoneHandoff intro={isPhone() || !caps?.platform ? 'This device has no built-in fingerprint or face sign-in. Make your wallet on your phone instead: Face ID or your fingerprint protects it, and the fingerprint or face sign-in never leaves your phone.' : 'Make your wallet on your phone: Face ID or your fingerprint protects it, and the fingerprint or face sign-in never leaves your phone.'} />
                      {!isPhone() && caps?.webauthn && (
                        <button type="button" onClick={() => setMethod('passkey')} className="w-full text-center text-sm font-medium text-dim underline underline-offset-4 hover:text-fg">
                          Use this computer's fingerprint or face instead
                        </button>
                      )}
                    </>
                  ) : (
                  <>
                  <p className="text-sm leading-relaxed text-dim">{passkeyNote}</p>

                  <Field label="Wallet name" placeholder="Ada’s wallet" value={label} maxLength={32} onChange={(e) => setLabel(e.target.value)} />

                  <Button variant="primary" type="submit" disabled={busy || !caps} className="h-13 w-full text-base">
                    <Fingerprint className="size-5" strokeWidth={1.8} />
                    Create with fingerprint or face
                  </Button>
                  {caps?.webauthn && (
                    <Button type="button" disabled={busy} onClick={signInPasskey} className="h-13 w-full text-base">
                      <BlinkFace /> I already have a Klyro passkey
                    </Button>
                  )}
                  {!isPhone() && (
                    <button type="button" onClick={() => setMethod('phone')} className="w-full text-center text-sm font-medium text-dim underline underline-offset-4 hover:text-fg">
                      Use my phone instead
                    </button>
                  )}
                  {offerPin && !pinMode && (
                    <button type="button" onClick={() => setPinMode(true)} className="w-full text-center text-sm font-medium text-dim underline underline-offset-4 hover:text-fg">
                      Passkey not working? Use a PIN instead
                    </button>
                  )}
                  {pinMode && (
                    <div className="space-y-4 rounded-2xl border border-line p-4">
                      <p className="text-sm font-medium">Wallet with a PIN</p>
                      <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-dim">
                        <li>The key stays in this browser, locked by your PIN. Clearing this browser's site data deletes it.</li>
                        <li>
                          Until you add a fingerprint or face sign-in, you can send up to {BROWSER_CAP.perTx} USDC at a time and {BROWSER_CAP.daily} USDC a day.
                        </li>
                        <li>You can add a fingerprint or face sign-in later, and the limits lift.</li>
                      </ul>
                      <PinField label={`Choose a PIN (${MIN_PIN} digits)`} value={newPin} onChange={setNewPin} digits={MIN_PIN} />
                      <PinField label="Type it again" value={newPin2} onChange={setNewPin2} digits={MIN_PIN} />
                      <Button type="button" variant="primary" disabled={busy || newPin.length < MIN_PIN || newPin2.length < MIN_PIN} onClick={createWithPin} className="h-12 w-full">
                        Create wallet with PIN
                      </Button>
                      <button type="button" onClick={() => setPinMode(false)} className="w-full text-center text-sm text-dim hover:text-fg">
                        Try a fingerprint or face sign-in again
                      </button>
                    </div>
                  )}
                  </>
                  )}
                </motion.form>
              )}
            </AnimatePresence>


            {!steps && known.length > 0 && (
              <div className="mt-10">
                <p className="micro mb-2">Wallets on this device</p>
                <ul className="card divide-y divide-line">
                  {known.map((a) => {
                    const open = unlocking === a.passkey.credentialId
                    return (
                      <li key={a.passkey.credentialId}>
                        <button onClick={() => signInKnown(a)} disabled={busy} className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-raise">
                          <Avatar seed={(a.passkey.credentialId === getState().account?.passkey.credentialId && getState().stellar?.address) || a.address} name={a.passkey.label} size={36} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">{a.passkey.label}</span>
                            <span className="block truncate font-mono text-xs text-dim">{short(a.address, 8)}</span>
                          </span>
                          <span className="rounded-full bg-raise px-2.5 py-1 text-xs text-dim">{a.passkey.kind === 'browser' ? 'PIN' : 'Passkey'}</span>
                        </button>
                        <AnimatePresence>
                          {open && (
                            <motion.form
                              initial={{ height: 0, opacity: 0 }}
                              animate={{ height: 'auto', opacity: 1 }}
                              exit={{ height: 0, opacity: 0 }}
                              className="overflow-hidden"
                              onSubmit={(e) => {
                                e.preventDefault()
                                signInKnown(a)
                              }}
                            >
                              <div className="flex items-end gap-2 px-4 pb-4">
                                <div className="flex-1">
                                  <PinField label="PIN" value={unlockPin} onChange={setUnlockPin} autoFocus />
                                </div>
                                <Button variant="primary" type="submit" disabled={busy || unlockPin.length < 4} className="h-12">
                                  Unlock
                                </Button>
                              </div>
                            </motion.form>
                          )}
                        </AnimatePresence>
                      </li>
                    )
                  })}
                </ul>
              </div>
            )}

            <p className="mt-8 text-sm text-dim">
              Lost your device?{' '}
              <Link to="/recover-wallet" className="font-medium text-fg underline decoration-line-strong decoration-1 underline-offset-4 hover:decoration-fg hover:decoration-line-strong-ink">
                Recover a wallet
              </Link>
            </p>
            <p className="mt-6 text-xs leading-relaxed text-faint">Keys are bound to {location.hostname}.</p>
          </div>
        </motion.section>

        <motion.aside
          initial={{ opacity: 0, scale: 0.98 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.8, ease, delay: 0.1 }}
          className="theme-dark relative hidden flex-col justify-between overflow-hidden rounded-hero bg-panel p-10 text-fg lg:flex xl:p-14"
        >
          <div className="relative flex flex-1 items-center justify-center">
            <Core mode={busy ? 'scan' : done ? 'ok' : 'idle'} className="w-full max-w-[340px]" />
          </div>
          <ul className="relative grid gap-6 xl:grid-cols-3">
            {promises.map((p, i) => (
              <motion.li key={p.title} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.4 + i * 0.1, duration: 0.6, ease }}>
                <p className="font-display text-lg font-semibold">{p.title}</p>
                <p className="mt-1.5 text-sm leading-relaxed text-dim">{p.body}</p>
              </motion.li>
            ))}
          </ul>
        </motion.aside>
      </main>
    </div>
  )
}

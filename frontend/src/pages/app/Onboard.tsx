import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { AlertTriangle, ArrowLeft, Check, Fingerprint, KeyRound, Loader2, Smartphone, Usb } from 'lucide-react'
import { BlinkFace } from '../../components/BlinkFace'
import { Core } from '../../components/Core'
import { Logo } from '../../components/Logo'
import { PinField } from '../../components/PinField'
import { PhoneHandoff } from '../../components/PhoneHandoff'
import { toast } from '../../components/Toast'
import { Button, Field, ThemeToggle, cx, ease } from '../../components/ui'
import { fromB64, fromB64url, short, toB64 } from '../../lib/bytes'
import { lookupAccount, registerAccount, relayReady, serverSignIn } from '../../lib/backend'
import {
  capabilities,
  createBrowserKey,
  createPasskey,
  discoverPasskey,
  explainPasskeyError,
  MIN_PIN,
  unlockBrowserKey,
  type Capabilities,
  type PasskeyRecord,
} from '../../lib/passkey'
import { deriveSmartAccount, deriveVault } from '../../lib/solana'
import { BROWSER_CAP } from '../../lib/plan'
import { getState, log, markUnlocked, setState, type Account } from '../../lib/store'
import { StellarError, signInWithAnyPasskey } from '../../lib/stellar'

type Step = { label: string; state: 'wait' | 'run' | 'ok' }
type Method = 'passkey' | 'pin' | 'phone'

const promises = [
  { title: 'Nothing to write down', body: 'Your key lives in your device or browser, never in a phrase you have to store.' },
  { title: 'Recover without a phrase', body: 'Add guardians later. They can restore access after a timelock you control.' },
  { title: 'No gas tokens needed to start', body: 'Network fees are sponsored, so you can act before you hold XLM, SOL or any other gas token.' },
]

export default function Onboard() {
  const [label, setLabel] = useState('')
  const [pin, setPin] = useState('')
  const [pin2, setPin2] = useState('')
  const [busy, setBusy] = useState(false)
  const [caps, setCaps] = useState<Capabilities | null>(null)
  const [method, setMethod] = useState<Method>('passkey')
  const [steps, setSteps] = useState<Step[] | null>(null)
  const [unlocking, setUnlocking] = useState<string | null>(null)
  const [unlockPin, setUnlockPin] = useState('')
  const known = Object.values(getState().registry)
  const done = !!steps?.every((s) => s.state === 'ok')

  useEffect(() => {
    capabilities().then((c) => {
      setCaps(c)
      if (!c.webauthn || !c.platform) setMethod('phone')
    })
  }, [])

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
      log({ kind: 'create', title: 'Passkey wallet created', detail: 'ready for your Stellar account', status: 'signed', ref: address })
      toast.success('Wallet created', 'Your passkey is ready. Set up your Stellar account next.')
    }
  }

  async function create() {
    const name = label.trim() || 'My Klyro wallet'
    if (method === 'pin') {
      if (pin.length < MIN_PIN) return toast.error('PIN too short', `Use at least ${MIN_PIN} digits.`)
      if (pin !== pin2) return toast.error('PINs don’t match', 'Type the same PIN in both fields.')
    }
    setBusy(true)
    setSteps([
      { label: method === 'pin' ? 'Make a key in this browser' : 'Create passkey', state: 'run' },
      { label: 'Derive your smart account', state: 'wait' },
      { label: 'Derive your deposit address', state: 'wait' },
    ])
    try {
      await finish(method === 'pin' ? await createBrowserKey(name, pin) : await createPasskey(name), method === 'pin' ? pin : undefined)
    } catch (e) {
      setSteps(null)
      fail(e)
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
          passkey: { kind: out.signer.kind, credentialId: out.signer.credentialId, publicKey: toB64(fromB64url(out.signer.publicKey)), publicKeySpki: '', rpId: location.hostname, label: 'Synced passkey', createdAt: Date.now(), signCount: 0 },
          address: out.account.address,
          bump: deriveSmartAccount(fromB64url(out.signer.publicKey))[1],
          vault: out.account.vault,
        }
        setState((s) => ({ ...s, account: acct, registry: { ...s.registry, [acct.passkey.credentialId]: acct } }))
        markUnlocked()
        toast.success(known ? `Welcome back, ${acct.passkey.label}` : 'Signed in', known ? undefined : 'Found your account for this passkey.')
        return
      }
      // No Solana relay: find the account through Stellar instead, which knows every Klyro passkey.
      const st = await signInWithAnyPasskey().catch((e: Error) => {
        // No account for that passkey: say so. Server unreachable: fall back to this device's own list.
        // Anything else (the person cancelled the prompt) stops here rather than asking again.
        if (e instanceof StellarError) return e.status === 401 ? e : null
        throw e
      })
      if (st && !(st instanceof Error)) {
        const known = getState().registry[st.credentialId]
        const pk = fromB64(st.publicKey)
        const [address, bump] = deriveSmartAccount(pk)
        const acct: Account = known ?? {
          passkey: { kind: 'webauthn', credentialId: st.credentialId, publicKey: st.publicKey, publicKeySpki: '', rpId: location.hostname, label: st.label || 'Synced passkey', createdAt: Date.now(), signCount: 0 },
          address,
          bump,
          vault: deriveVault(address)[0],
        }
        setState((s) => ({ ...s, account: acct, registry: { ...s.registry, [acct.passkey.credentialId]: acct } }))
        markUnlocked()
        toast.success(known ? `Welcome back, ${acct.passkey.label}` : 'Signed in', known ? undefined : 'Found your Klyro account for this passkey.')
        return
      }
      if (st instanceof Error) {
        toast.info('No account for this passkey', st.message)
        return
      }
      const id = await discoverPasskey()
      const acct = getState().registry[id]
      if (!acct) {
        toast.info('Passkey made on another device', 'The Klyro server is not reachable, so this device cannot look up your account.')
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

  // No Face ID, fingerprint or Windows Hello here (Firefox on Linux, many desktops): offer the phone.
  const noBuiltIn = !!caps && (!caps.webauthn || !caps.platform)
  const passkeyNote = !caps
    ? 'Checking this device…'
    : !caps.webauthn
      ? 'This browser can’t use passkeys.'
      : caps.platform
        ? 'Face ID, Touch ID, Windows Hello or your password manager.'
        : 'No built-in passkey on this device. Your browser will ask for a USB security key or a password-manager passkey.'

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-16 items-center justify-between px-5 sm:px-8 2xl:px-16">
        <Logo />
        <div className="flex items-center gap-2">
          <Link to="/" className="hidden items-center gap-1.5 rounded-full px-3 py-2 text-sm text-dim hover:text-fg sm:flex">
            <ArrowLeft className="size-4" /> Back to site
          </Link>
          <ThemeToggle />
        </div>
      </header>

      <main className="grid flex-1 gap-4 px-3 pb-3 sm:px-5 sm:pb-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <motion.section initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease }} className="flex items-center justify-center px-2 py-10 sm:px-8">
          <div className="w-full max-w-md">
            <h1 className="font-display text-4xl leading-[1.05] font-semibold tracking-tight sm:text-5xl">Create your wallet</h1>
            <p className="mt-4 text-lg leading-relaxed text-dim">Pick how you want to sign. You can add the other method later.</p>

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
                          <Loader2 className="size-4 animate-spin" />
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
                  <div className={cx('grid gap-2', noBuiltIn ? 'grid-cols-3' : 'grid-cols-2')} role="radiogroup" aria-label="Signing method">
                    {(
                      [
                        ...(noBuiltIn ? [{ id: 'phone', icon: Smartphone, title: 'Phone', sub: 'Face ID, fingerprint' }] : []),
                        { id: 'passkey', icon: caps && !caps.platform ? Usb : Fingerprint, title: 'Passkey', sub: caps && !caps.platform ? 'Security key' : 'Biometrics' },
                        { id: 'pin', icon: KeyRound, title: 'Browser key', sub: 'PIN, no Bluetooth' },
                      ] as { id: Method; icon: typeof Fingerprint; title: string; sub: string }[]
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        role="radio"
                        aria-checked={method === m.id}
                        disabled={m.id === 'passkey' && caps?.webauthn === false}
                        onClick={() => setMethod(m.id)}
                        className={cx(
                          'relative rounded-2xl border p-4 text-left transition-colors disabled:opacity-40',
                          method === m.id ? 'border-fg bg-panel' : 'border-line hover:border-line-strong',
                        )}
                      >
                        {method === m.id && <motion.span layoutId="method-dot" className="absolute top-4 right-4 size-2.5 rounded-full bg-acid ring-4 ring-acid/30" />}
                        <m.icon className="size-5" strokeWidth={1.7} />
                        <span className="mt-3 block font-semibold">{m.title}</span>
                        <span className="block text-sm text-dim">{m.sub}</span>
                      </button>
                    ))}
                  </div>

                  {method === 'phone' ? (
                    <PhoneHandoff intro="This device has no built-in passkey. Make your wallet on your phone instead: Face ID or your fingerprint protects it, and the passkey never leaves your phone." />
                  ) : (
                  <>
                  <p className="text-sm leading-relaxed text-dim">
                    {method === 'passkey'
                      ? passkeyNote
                      : `Can't open a Stellar account, which needs a passkey. A P-256 key made in this browser and encrypted with your PIN (Argon2id, 64 MiB). Works in any browser without Bluetooth. Spending is capped at ${BROWSER_CAP.perTx} USDC per transfer and ${BROWSER_CAP.daily} USDC a day until you add a hardware passkey.`}
                  </p>

                  <Field label="Wallet name" placeholder="Ada’s wallet" value={label} maxLength={32} onChange={(e) => setLabel(e.target.value)} />

                  {method === 'pin' && (
                    <div className="grid gap-4 sm:grid-cols-2">
                      <PinField label="PIN" value={pin} onChange={setPin} hint={`${MIN_PIN} digits`} />
                      <PinField label="Confirm PIN" value={pin2} onChange={setPin2} />
                    </div>
                  )}

                  <Button variant="primary" type="submit" disabled={busy || !caps} className="h-13 w-full text-base">
                    {method === 'pin' ? <KeyRound className="size-5" strokeWidth={1.8} /> : <Fingerprint className="size-5" strokeWidth={1.8} />}
                    {method === 'pin' ? 'Create with PIN' : 'Create with passkey'}
                  </Button>
                  {caps?.webauthn && (
                    <Button type="button" disabled={busy} onClick={signInPasskey} className="h-13 w-full text-base">
                      <BlinkFace /> I already have a Klyro passkey
                    </Button>
                  )}
                  </>
                  )}
                </motion.form>
              )}
            </AnimatePresence>

            {!caps?.webauthn && caps && (
              <p className="mt-4 flex gap-3 rounded-2xl bg-warn/10 p-4 text-sm text-warn">
                <AlertTriangle className="size-5 shrink-0" /> This browser can’t use passkeys, so Klyro will use a browser key with a PIN.
              </p>
            )}

            {!steps && known.length > 0 && (
              <div className="mt-10">
                <p className="micro mb-2">Wallets on this device</p>
                <ul className="card divide-y divide-line">
                  {known.map((a) => {
                    const open = unlocking === a.passkey.credentialId
                    return (
                      <li key={a.passkey.credentialId}>
                        <button onClick={() => signInKnown(a)} disabled={busy} className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-raise">
                          <span className="grid size-9 place-items-center rounded-full bg-acid font-display font-bold text-on-acid">{a.passkey.label[0]?.toUpperCase()}</span>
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
              <Link to="/recover" className="font-medium text-fg underline decoration-acid decoration-2 underline-offset-4 hover:decoration-acid-ink">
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
          className="theme-dark relative hidden flex-col justify-between overflow-hidden rounded-[28px] bg-panel p-10 text-fg lg:flex xl:p-14"
        >
          <div className="grid-field pointer-events-none absolute inset-0 [mask-image:radial-gradient(circle_at_50%_40%,black,transparent_70%)]" />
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

/** Settings page: profile, username, phone, notifications, sign-in and account deletion. */
import { Modal } from '../../components/Modal'
import { disablePush, enablePush, pushOn, pushSupported } from '../../lib/push'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { AtSign, Bell, LifeBuoy, ChevronRight, Shuffle, Smile, Download, Eye, EyeOff, Fingerprint, Info, KeyRound, Lock, Mail, Monitor, Moon, ShieldCheck, Smartphone, Sun, Timer, Trash2, Usb, Volume2, Wallet } from 'lucide-react'
import { approve } from '../../components/Approval'
import { toast, ErrorToast } from '../../components/Toast'
import { Button, CopyText, Field, Segmented, Toggle, cx, ease, rise, useTheme } from '../../components/ui'
import { setThemeByTime, themeByTime } from '../../components/HomeExtras'
import { explainApiError, useFeatures } from '../../lib/api'
import { downloadBackup } from '../../lib/backup'
import { BalanceEye } from '../../components/Privacy'
import { Avatar, haptic } from '../../components/Pro'
import { useMyUsername } from '../../components/Username'
import { PhoneEditor } from '../../components/Phone'
import { capabilities, createPasskey, explainPasskeyError, type Capabilities } from '../../lib/passkey'
import { BROWSER_CAP, addSignerPlan } from '../../lib/plan'
import { ago } from '../../components/ui'
import { lock, resetDevice, setState, useStore } from '../../lib/store'
import { short } from '../../lib/bytes'
import { setSuccessSoundOn, successSound, successSoundOn } from '../../lib/successSound'
import { StellarError, cachedDeposit, ensureSignedIn, saveAvatar, signedInHere, stellarEmail } from '../../lib/stellar'
import { rememberAvatar, useAvatarVariant } from '../../lib/avatars'
import { UNLOCK_PIN_DIGITS, hasUnlockPin, setUnlockPin } from '../../lib/unlockPin'
import { pinProblem } from '../../lib/walletPin'
import { Busy, Spin } from '../../components/Spin'

/* ---------------------------------------------------------------- hardware passkey guide */

type Route = 'key' | 'device' | 'phone'

function firefoxLinux() {
  return /Firefox/.test(navigator.userAgent) && /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent)
}

const routes: { id: Route; icon: typeof Usb; title: string; sub: string }[] = [
  { id: 'key', icon: Usb, title: 'Security key', sub: 'YubiKey, Titan, SoloKey' },
  { id: 'device', icon: Monitor, title: 'This device', sub: 'Touch ID, Windows Hello' },
  { id: 'phone', icon: Smartphone, title: 'Your phone', sub: 'Needs Bluetooth' },
]

function steps(route: Route, caps: Capabilities | null): string[] {
  if (route === 'key')
    return [
      'Plug the key into a USB port, or hold it near the NFC reader on a phone.',
      'If the key has no PIN yet, your browser asks you to set one. Use 4 to 8 digits that you can remember.',
      firefoxLinux()
        ? 'On Firefox for Linux, security keys are the only hardware option. If nothing happens, check that your user can access the key (the libfido2 udev rules on most distros).'
        : 'When the browser asks where to save the fingerprint or face sign-in, pick “Security key” or “USB security key”.',
      'Touch the key when it blinks. That confirms you are present.',
    ]
  if (route === 'device')
    return caps?.platform
      ? ['Click the button below.', 'Confirm with Touch ID, Windows Hello, your device PIN, or your password manager.', 'The fingerprint or face sign-in stays in this device’s secure chip or syncs with your password manager.']
      : [
          'This browser didn’t report a built-in authenticator.',
          'On Linux, Chrome can save passkeys in Google Password Manager when you are signed in to Chrome. Firefox for Linux cannot.',
          'A password-manager extension such as Bitwarden, 1Password or KeePassXC can also hold the fingerprint or face sign-in.',
        ]
  return [
    'Turn on Bluetooth on both this computer and your phone. The browser uses it to check the phone is nearby.',
    'Click the button below, then choose “Use a phone or tablet”.',
    'Scan the QR code with your phone’s camera and confirm with Face ID or your fingerprint.',
  ]
}

function HardwareGuide() {
  const account = useStore((s) => s.account)!
  const [caps, setCaps] = useState<Capabilities | null>(null)
  const [route, setRoute] = useState<Route>('key')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    capabilities().then((c) => {
      setCaps(c)
      if (c.platform) setRoute('device')
    })
  }, [])

  async function add() {
    setBusy(true)
    try {
      const rec = await createPasskey(`${account.passkey.label}, ${routes.find((r) => r.id === route)!.title}`)
      const ok = await approve(addSignerPlan(rec.label, rec.publicKey, 'webauthn', rec.credentialId))
      if (ok) {
        // The hardware passkey becomes the main signer; the old one stays as a backup signer.
        setState((s) => {
          if (!s.account) return s
          const acct = { ...s.account, passkey: { ...rec, signCount: 0 }, signers: [s.account.passkey, ...(s.account.signers ?? [])] }
          return { ...s, account: acct, registry: { ...s.registry, [rec.credentialId]: acct } }
        })
        toast.success('Security key added', account.passkey.kind === 'browser' ? 'It now signs for this wallet, and the browser-key spending cap is lifted.' : 'It now signs for this wallet.')
      }
    } catch (e) {
      const x = explainPasskeyError(e)
      toast.error(x.title, x.body)
    } finally {
      setBusy(false)
    }
  }

  const list = steps(route, caps)
  return (
    <div className="p-5">
      <div className="grid gap-2 sm:grid-cols-3">
        {routes.map((r) => (
          <button
            key={r.id}
            onClick={() => setRoute(r.id)}
            className={cx('relative rounded-2xl border p-4 text-left transition-colors', route === r.id ? 'border-fg' : 'border-line hover:border-line-strong')}
          >
            {route === r.id && <motion.span layoutId="hw-route" className="absolute inset-0 rounded-2xl bg-acid/15" transition={{ type: 'spring', stiffness: 400, damping: 34 }} />}
            <r.icon className="relative size-5" strokeWidth={1.7} />
            <span className="relative mt-3 block font-semibold">{r.title}</span>
            <span className="relative block text-sm text-dim">{r.sub}</span>
          </button>
        ))}
      </div>
      <AnimatePresence mode="wait">
        <motion.ol key={route} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.25, ease }} className="mt-5 space-y-3">
          {list.map((t, i) => (
            <motion.li key={t} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.05 + i * 0.07 }} className="flex gap-3">
              <span className="grid size-7 shrink-0 place-items-center rounded-full bg-fg font-display text-sm font-semibold text-ink">{i + 1}</span>
              <span className="pt-0.5 leading-relaxed">{t}</span>
            </motion.li>
          ))}
        </motion.ol>
      </AnimatePresence>
      <Button variant="primary" className="mt-6 h-12 w-full" disabled={busy || caps?.webauthn === false} onClick={add}>
        {busy ? <Spin className="size-4" /> : <Fingerprint className="size-4" />} Add hardware passkey
      </Button>
    </div>
  )
}

/* ---------------------------------------------------------------- email */

function EmailCard() {
  const stellarAddr = useStore((s) => s.stellar?.address)
  const mail = useStore((s) => s.email)
  const [addr, setAddr] = useState(mail?.address ?? '')
  const [code, setCode] = useState('')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [receipts, setReceipts] = useState<boolean | null>(null)
  const live = !!useFeatures()?.email
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr.trim())
  const save = (address: string, verified: boolean) => setState((s) => ({ ...s, email: { address, verified } }))
  const fail = (e: unknown) => {
    const x = e instanceof StellarError ? { title: 'Could not do that', body: e.message } : explainApiError(e)
    toast.error(x.title, x.body)
  }

  // The server is the truth: a verified address shows as verified on every device.
  useEffect(() => {
    if (!stellarAddr || !signedInHere()) return
    stellarEmail.get(stellarAddr).then(
      (r) => {
        if (r.email) (save(r.email, r.verified), setAddr((a) => a || r.email!))
        setReceipts(r.receipts)
      },
      () => {},
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stellarAddr])

  async function send() {
    if (!stellarAddr) return
    setBusy(true)
    try {
      if (!live) return toast.info('Email isn’t available yet', 'This Klyro server can’t send emails right now. Try again later.')
      await ensureSignedIn()
      const r = await stellarEmail.start(stellarAddr, addr.trim())
      save(r.to, false)
      setSent(true)
      haptic()
      toast.success('Code sent', `Check ${r.to} for a 6-digit code.`)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  async function verify() {
    if (!stellarAddr) return
    setBusy(true)
    try {
      const r = await stellarEmail.verify(stellarAddr, code)
      save(r.email, true)
      setSent(false)
      setCode('')
      haptic('success')
      toast.success('Email verified', 'We’ll email you if someone signs in on a new device or starts a recovery.')
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    if (!stellarAddr) return
    setBusy(true)
    try {
      await ensureSignedIn()
      await stellarEmail.remove(stellarAddr)
      setState((s) => ({ ...s, email: null }))
      setAddr('')
      toast.success('Email removed')
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const same = mail && mail.address === addr.trim().toLowerCase()
  return (
    <div className="space-y-4 p-5">
      <p className="text-sm leading-relaxed text-dim">We email you a receipt when money arrives, and an alert when someone signs in on a new device, changes your sign-in devices, locks the wallet or starts a recovery.</p>
      {mail && (
        <div className="flex items-center gap-3 rounded-2xl border border-line px-4 py-3">
          <Mail className="size-4 shrink-0 text-dim" />
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{mail.address}</span>
          <span className={cx('shrink-0 rounded-full px-2 py-0.5 text-xs font-medium', mail.verified ? 'bg-mint/15 text-mint' : 'bg-warn/15 text-warn')}>{mail.verified ? 'Verified' : 'Not verified'}</span>
          {mail.verified && (
            <button onClick={remove} disabled={busy} className="shrink-0 text-xs text-dim underline-offset-2 hover:text-bad hover:underline">
              Remove
            </button>
          )}
        </div>
      )}
      {mail?.verified && receipts !== null && stellarAddr && (
        <div className="flex items-center gap-3 rounded-2xl border border-line px-4 py-3">
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">Receipts for money received</span>
            <span className="block text-xs text-dim">An email each time a payment lands in your wallet.</span>
          </span>
          <Toggle
            on={receipts}
            label="Email receipts for money received"
            onChange={async (on) => {
              setReceipts(on)
              try {
                await stellarEmail.receipts(stellarAddr, on)
              } catch (e) {
                setReceipts(!on)
                fail(e)
              }
            }}
          />
        </div>
      )}
      {!(mail?.verified && same) && (
        <div className="flex items-end gap-2">
          <Field label={mail?.verified ? 'Change email' : 'Email'} type="email" value={addr} onChange={(e) => setAddr(e.target.value)} placeholder="you@example.com" className="flex-1" autoComplete="email" />
          <Button variant={sent ? 'ghost' : 'primary'} className="h-11" disabled={!valid || busy} onClick={send}>
            {busy && !sent ? <Spin className="size-4" /> : sent ? 'Resend' : 'Send code'}
          </Button>
        </div>
      )}
      <AnimatePresence>
        {sent && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="flex items-end gap-2 overflow-hidden">
            <Field label="6-digit code" value={code} maxLength={6} inputMode="numeric" autoComplete="one-time-code" autoFocus onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} className="flex-1" />
            <Button variant="primary" className="h-11" disabled={code.length !== 6 || busy} onClick={verify}>
              Verify
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/* ---------------------------------------------------------------- page */

/* ---------------------------------------------------------------- side panel */

const SHEETS: Record<string, { icon: React.ReactNode; sub: string }> = {
  Signers: { icon: <Fingerprint />, sub: 'The keys that can approve payments from this wallet.' },
  Email: { icon: <Mail />, sub: 'Recovery alerts, and an optional email guardian.' },
  'Backup file': { icon: <Download />, sub: 'Open this wallet in another browser.' },
  'Unlock PIN': { icon: <KeyRound />, sub: 'A quick way back in after the wallet locks itself.' },
  'Account details': { icon: <Info />, sub: 'Addresses and keys, for support or developers.' },
}

/** Every Settings action opens in the same content-sized dialog (a bottom sheet on phones). */
function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Modal title={title} sub={SHEETS[title]?.sub} icon={SHEETS[title]?.icon} onClose={onClose}>
      {children}
    </Modal>
  )
}

/* ---------------------------------------------------------------- rows */

function Row({
  icon: Icon,
  title,
  sub,
  value,
  tone,
  onClick,
  to,
  control,
}: {
  icon: typeof Lock
  title: string
  sub?: string
  value?: React.ReactNode
  tone?: 'ok' | 'warn' | 'bad'
  onClick?: () => void
  to?: string
  control?: React.ReactNode
}) {
  const inner = (
    <>
      <span className={cx('grid size-10 shrink-0 place-items-center rounded-xl', tone === 'bad' ? 'bg-bad/12 text-bad' : 'bg-raise text-fg')}>
        <Icon className="size-[18px]" strokeWidth={1.8} />
      </span>
      <span className="min-w-[9rem] flex-1">
        <span className={cx('block font-medium', tone === 'bad' && 'text-bad')}>{title}</span>
        {sub && <span className="line-clamp-2 text-sm text-dim">{sub}</span>}
      </span>
      {value && (
        <span className="hidden items-center gap-2 text-sm text-dim sm:flex">
          {tone && tone !== 'bad' && <span className={cx('size-2 rounded-full', tone === 'ok' ? 'bg-mint' : 'bg-warn')} />}
          {value}
        </span>
      )}
      {control ? <span className="ml-14 sm:ml-0">{control}</span> : ((onClick || to) && <ChevronRight className="size-4 shrink-0 text-faint transition-transform group-hover:translate-x-0.5" />)}
    </>
  )
  const cls = cx('group flex w-full items-center gap-x-4 gap-y-3 px-4 py-4 text-left sm:px-5', control ? 'flex-wrap' : '')
  if (to)
    return (
      <Link to={to} className={cx(cls, 'transition-colors hover:bg-raise/60')}>
        {inner}
      </Link>
    )
  if (onClick)
    return (
      <button onClick={onClick} className={cx(cls, 'transition-colors hover:bg-raise/60')}>
        {inner}
      </button>
    )
  return <div className={cls}>{inner}</div>
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <motion.section variants={rise}>
      <h2 className="mb-2 px-1 text-sm font-medium text-dim">{title}</h2>
      <div className="card divide-y divide-line">{children}</div>
    </motion.section>
  )
}

/** System notifications when money arrives while Klyro is in another tab. In-app alerts are always on. */
function AlertsRow() {
  const supported = typeof Notification !== 'undefined'
  const [perm, setPerm] = useState(supported ? Notification.permission : 'denied')
  if (!supported) return null
  return (
    <Row
      icon={Bell}
      title="Payment alerts"
      sub={perm === 'denied' ? 'Blocked in your browser settings' : 'A notification when money arrives, even in another tab'}
      value={perm === 'granted' ? 'On' : perm === 'denied' ? 'Blocked' : 'Off'}
      tone={perm === 'granted' ? 'ok' : undefined}
      onClick={perm === 'default' ? () => Notification.requestPermission().then(setPerm) : undefined}
    />
  )
}

/** Web Push: approval requests from a computer reach this phone even with Klyro closed. */
function ApprovalPushRow() {
  const [on, setOn] = useState(pushOn())
  const [busy, setBusy] = useState(false)
  if (!pushSupported()) return null
  const flip = async () => {
    setBusy(true)
    try {
      if (on) {
        await disablePush()
        setOn(false)
      } else {
        await enablePush()
        setOn(true)
        toast.success('Notifications on', 'This device gets one when a swap lands, or your computer asks you to approve.')
      }
    } catch (e) {
      toast.error('Could not turn on notifications', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Row
      icon={Smartphone}
      title="Notifications on this device"
      sub={on ? 'When a swap lands, or your computer asks you to approve' : 'Get one when a swap lands, or your computer needs you to approve'}
      value={busy ? 'Working…' : on ? 'On' : 'Off'}
      tone={on ? 'ok' : undefined}
      onClick={busy ? undefined : flip}
    />
  )
}

type Panel = 'details' | 'face' | null

export default function Settings() {
  const account = useStore((s) => s.account)!
  const stellarAddress = useStore((s) => s.stellar?.address)
  const dep = cachedDeposit(stellarAddress ?? null)
  const autoLock = useStore((s) => s.autoLockMinutes)
  const sessionMinutes = useStore((s) => s.sessionMinutes)
  const hidden = useStore((s) => s.hideBalance)
  const [username] = useMyUsername()
  const confirmRef = useRef(false)
  const nav = useNavigate()
  const [armed, setArmed] = useState(false)
  const [panel, setPanel] = useState<Panel>(null)
  const { dark, toggle } = useTheme()

  return (
    <>
      {/* Profile */}
      <motion.div variants={rise} className="theme-dark relative mb-8 overflow-hidden rounded-hero bg-panel p-6 text-fg sm:p-8">
        <div className="relative flex flex-wrap items-center gap-5">
          <button type="button" onClick={() => stellarAddress && setPanel('face')} disabled={!stellarAddress} aria-label="Choose your face" className="rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acid enabled:cursor-pointer">
            <Avatar seed={stellarAddress ?? account.passkey.label} name={account.passkey.label} size={64} />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="font-display text-3xl font-semibold tracking-tight">{account.passkey.label}</h1>
            {dep ? <CopyText value={dep.address} display={`${short(dep.address, 8)}, memo ${dep.memo}`} className="mt-1 text-sm text-dim" /> : <Link to="/app/receive" className="mt-1 block text-sm text-dim underline underline-offset-2">Your deposit address</Link>}
          </div>
        </div>
      </motion.div>

      <div className="grid gap-8 xl:grid-cols-2 xl:items-start">
        <div className="min-w-0 space-y-8">
          <Group title="Security">
            <Row icon={ShieldCheck} title="Security" sub="Limits, lock, devices, guardians, sign-in keys and backup" to="/app/security" />
            <Row icon={LifeBuoy} title="Support" sub="Write to the Klyro team and read replies" to="/app/support" />
          </Group>

          <Group title="Account">
            {stellarAddress && <Row icon={Smile} title="Your face" sub="The face people see when you pay them" onClick={() => setPanel('face')} />}
            {stellarAddress && <Row icon={AtSign} title="Klyro ID" sub={username?.name ? `${username.name}@klyro. Share it, choose its networks or change it` : 'One name people can pay you by, free'} value={username?.name ? undefined : 'Not claimed'} to="/app/id" />}
            <PhoneEditor />
            <Row icon={Wallet} title="Account details" sub="Smart account, vault and signer keys" onClick={() => setPanel('details')} />
          </Group>
        </div>

        <div className="min-w-0 space-y-8">
          <Group title="Preferences">
            <Row
              icon={dark ? Moon : Sun}
              title="Appearance"
              control={
                <div className="inline-flex rounded-full bg-raise p-1">
                  {[
                    { on: !dark, label: 'Light' },
                    { on: dark, label: 'Dark' },
                  ].map((t) => (
                    <button key={t.label} onClick={(e) => !t.on && toggle(e)} className={cx('relative h-8 rounded-full px-4 text-xs font-medium', t.on ? 'text-on-acid' : 'text-dim hover:text-fg')}>
                      {t.on && <motion.span layoutId="theme-pill" className="absolute inset-0 rounded-full bg-acid" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
                      <span className="relative">{t.label}</span>
                    </button>
                  ))}
                </div>
              }
            />
            <ThemeByTimeRow />
            <SuccessSoundRow />
            <AlertsRow />
            <ApprovalPushRow />
            <Row icon={hidden ? EyeOff : Eye} title="Hide balances" sub="Or use the eye-slash button on Home and Tokens" control={<BalanceEye className="size-10" />} />
            <Row
              icon={Timer}
              title="Auto-lock"
              sub="After this long without activity"
              control={
                <Segmented
                  value={autoLock}
                  onChange={(v) => setState((s) => ({ ...s, autoLockMinutes: v }))}
                  options={[
                    { value: 5, label: '5m' },
                    { value: 10, label: '10m' },
                    { value: 30, label: '30m' },
                  ]}
                />
              }
            />
            <Row
              icon={KeyRound}
              title="Sign-in expires after"
              sub="Then your fingerprint or face or PIN is needed again"
              control={
                <Segmented
                  value={sessionMinutes}
                  onChange={(v) => setState((s) => ({ ...s, sessionMinutes: v }))}
                  options={[
                    { value: 15, label: '15m' },
                    { value: 60, label: '1h' },
                    { value: 480, label: '8h' },
                  ]}
                />
              }
            />
            <Row
              icon={Lock}
              title="Lock now"
              sub="Needs your fingerprint or face or PIN to open"
              control={
                <Button className="h-9" onClick={lock}>
                  Lock
                </Button>
              }
            />
          </Group>

          <Group title="Danger zone">
            <Row
              icon={Trash2}
              title="Delete my Klyro account"
              sub="Send your balance to another address, then delete the account"
              tone="bad"
              control={
                <Button variant="danger" className="h-9" onClick={() => nav('/app/delete-account')}>
                  Delete
                </Button>
              }
            />
            <Row
              icon={Trash2}
              title="Erase this browser"
              sub="Removes every Klyro wallet stored here"
              tone="bad"
              control={
                <Button
                  variant="danger"
                  className="h-9"
                  onClick={() => {
                    if (!confirmRef.current) {
                      confirmRef.current = true
                      setArmed(true)
                      setTimeout(() => ((confirmRef.current = false), setArmed(false)), 4000)
                      return
                    }
                    resetDevice()
                  }}
                >
                  {armed ? 'Tap again' : 'Erase'}
                </Button>
              }
            />
          </Group>
        </div>
      </div>

      <AnimatePresence>
        {panel === 'face' && stellarAddress && (
          <Sheet key="face" title="Your face" onClose={() => setPanel(null)}>
            <FacePicker address={stellarAddress} name={account.passkey.label} onDone={() => setPanel(null)} />
          </Sheet>
        )}
        {panel === 'details' && (
          <Sheet key="details" title="Account details" onClose={() => setPanel(null)}>
            <dl className="divide-y divide-line border-t border-line">
              {[
                ['Deposit address (Stellar)', dep ? dep.address : 'Open Receive to see it'],
                ...(dep ? [['Deposit memo (required)', dep.memo]] : []),
                ['Signer public key (P-256)', account.passkey.publicKey],
                ['Credential ID', account.passkey.credentialId],
              ].map(([k, v]) => (
                <div key={k} className="px-6 py-4">
                  <dt className="micro">{k}</dt>
                  <dd className="mt-1 break-all">
                    <CopyText value={v} />
                  </dd>
                </div>
              ))}
              <div className="grid grid-cols-3 gap-px bg-line text-sm">
                {[
                  ['PDA bump', String(account.bump)],
                  ['Bound to', account.passkey.rpId],
                  ['Created', ago(account.passkey.createdAt)],
                ].map(([k, v]) => (
                  <div key={k} className="bg-panel px-6 py-4">
                    <p className="micro">{k}</p>
                    <p className="mt-1 font-medium">{v}</p>
                  </div>
                ))}
              </div>
            </dl>
          </Sheet>
        )}
      </AnimatePresence>
    </>
  )
}

/** Set, change or remove this device's unlock PIN (only a hash is kept, on this device). */
const FACES_PER_PAGE = 12

/** Pick one of the faces drawn from your address. Everyone who sees your address sees this one. */
function FacePicker({ address, name, onDone }: { address: string; name: string; onDone: () => void }) {
  const current = useAvatarVariant(address)
  const [choice, setChoice] = useState(current)
  // Page 0 starts with your default face (variant 0); "More faces" shows the next twelve.
  const [page, setPage] = useState(() => Math.floor(current / FACES_PER_PAGE))
  const [busy, setBusy] = useState(false)
  const variants = Array.from({ length: FACES_PER_PAGE }, (_, i) => page * FACES_PER_PAGE + i).filter((v) => v <= 9999)
  const save = async () => {
    setBusy(true)
    try {
      await saveAvatar(choice)
      rememberAvatar(address, choice)
      haptic('success')
      toast.success('Face saved', 'People you pay will see it.')
      onDone()
    } catch (e) {
      toast.error('Could not save your face', e instanceof StellarError ? e.message : explainPasskeyError(e).title)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-5 px-6 pt-2 pb-6">
      <div className="flex items-center gap-4">
        <Avatar seed={address} name={name} variant={choice} size={72} />
        <p className="leading-relaxed text-dim">Pick the face people see next to your name when you pay them or they pay you.</p>
      </div>
      <div role="radiogroup" aria-label="Faces" className="grid grid-cols-4 gap-3 sm:grid-cols-6">
        {variants.map((v) => (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={choice === v}
            aria-label={v === 0 ? 'Your first face' : `Face ${v + 1}`}
            onClick={() => (haptic('tap'), setChoice(v))}
            className={cx('grid place-items-center rounded-full p-1 ring-2 transition', choice === v ? 'ring-acid' : 'ring-transparent hover:ring-line')}
          >
            <Avatar seed={address} name={name} variant={v} size={52} />
          </button>
        ))}
      </div>
      <div className="flex gap-3">
        <Button variant="ghost" className="h-12 flex-1" onClick={() => setPage((p) => (p + 1) * FACES_PER_PAGE > 9999 ? 0 : p + 1)}>
          <Shuffle className="size-4" /> More faces
        </Button>
        <Button variant="primary" className="h-12 flex-1" disabled={busy || choice === current} onClick={save}>
          {busy ? <Busy>Saving…</Busy> : 'Save'}
        </Button>
      </div>
    </div>
  )
}

function UnlockPinPanel({ credentialId, isSet, onChange }: { credentialId: string; isSet: boolean; onChange: (set: boolean) => void }) {
  const [pin, setPin] = useState('')
  const [pin2, setPin2] = useState('')
  const [busy, setBusy] = useState(false)
  const digitsOnly = (v: string) => v.replace(/\D/g, '').slice(0, UNLOCK_PIN_DIGITS)
  const problem = pin ? pinProblem(pin) : null
  const ready = !problem && pin.length === UNLOCK_PIN_DIGITS && pin === pin2
  return (
    <div className="space-y-5 px-6 pt-2 pb-6">
      <p className="leading-relaxed text-dim">
        When Klyro locks itself (after a while without use, or when your sign-in time runs out), reopen it with this PIN instead of your fingerprint or face. After you close the browser or lock it yourself, Klyro still asks for your fingerprint or face. The PIN only opens the app: sending money still needs your fingerprint or face.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={`${isSet ? 'New' : ''} PIN (${UNLOCK_PIN_DIGITS} digits)`.trim()} type="password" inputMode="numeric" autoComplete="new-password" value={pin} onChange={(e) => setPin(digitsOnly(e.target.value))} />
        <Field label="Confirm PIN" type="password" inputMode="numeric" autoComplete="new-password" value={pin2} onChange={(e) => setPin2(digitsOnly(e.target.value))} />
      </div>
      <ErrorToast message={problem} title="Choose another PIN" settle={600} />
      <ErrorToast message={pin2.length === UNLOCK_PIN_DIGITS && pin !== pin2 && "The PINs don't match."} title="Check your PIN" settle={600} />
      <Button
        variant="primary"
        className="h-12 w-full"
        disabled={!ready || busy}
        onClick={async () => {
          setBusy(true)
          await setUnlockPin(credentialId, pin)
          setBusy(false)
          toast.success(isSet ? 'Unlock PIN changed' : 'Unlock PIN set', 'Use it next time Klyro locks itself.')
          onChange(true)
        }}
      >
        {busy ? <Busy>Saving…</Busy> : isSet ? 'Change PIN' : 'Set unlock PIN'}
      </Button>
    </div>
  )
}

type SignInPanel = 'signers' | 'email' | 'backup' | 'pin' | null

/** Keys that sign, recovery email, unlock PIN and backup: the sign-in half of Security. */
export function SignInSecurity() {
  const account = useStore((s) => s.account)!
  const mail = useStore((s) => s.email)
  const signers = [account.passkey, ...(account.signers ?? [])]
  const browser = account.passkey.kind === 'browser'
  const [panel, setPanel] = useState<SignInPanel>(null)
  const [pinSet, setPinSet] = useState(() => hasUnlockPin(account.passkey.credentialId))
  return (
    <>
      <Group title="Sign-in and backup">
        <Row icon={Fingerprint} title="Signers" sub={`${signers.length} key${signers.length > 1 ? 's' : ''} can approve transactions`} value={browser ? 'Browser key' : 'Fingerprint or face'} tone={browser ? 'warn' : 'ok'} onClick={() => setPanel('signers')} />
        <Row icon={Mail} title="Email" sub={mail?.address ?? 'Alerts when a recovery starts'} value={mail?.verified ? 'Verified' : 'Not set'} tone={mail?.verified ? 'ok' : 'warn'} onClick={() => setPanel('email')} />
        <Row icon={KeyRound} title="Unlock PIN" sub="Reopen Klyro with a PIN after it locks itself" value={pinSet ? 'On' : 'Off'} tone={pinSet ? 'ok' : undefined} onClick={() => setPanel('pin')} />
        <Row icon={Download} title="Backup file" sub="Restore this wallet in another browser" onClick={() => setPanel('backup')} />
      </Group>
      <AnimatePresence>
        {panel === 'signers' && (
          <Sheet key="signers" title="Signers" onClose={() => setPanel(null)}>
            <ul className="divide-y divide-line border-y border-line">
              {signers.map((k, i) => (
                <li key={k.credentialId} className="flex items-center gap-3 px-6 py-4">
                  <span className={cx('grid size-11 place-items-center rounded-xl', i === 0 ? 'bg-acid text-on-acid' : 'bg-raise text-dim')}>
                    {k.kind === 'browser' ? <KeyRound className="size-5" /> : <Fingerprint className="size-5" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{k.label}</span>
                    <span className="block text-sm text-dim">
                      {k.kind === 'browser' ? 'Browser key with PIN' : 'Fingerprint or face'}, added {ago(k.createdAt)}
                    </span>
                  </span>
                  {i === 0 && <span className="rounded-full bg-mint/12 px-2.5 py-1 text-xs font-medium text-mint">Signs now</span>}
                </li>
              ))}
            </ul>
            {browser && (
              <p className="border-b border-line bg-warn/10 px-6 py-3 text-sm text-warn">
                Browser keys can send up to {BROWSER_CAP.perTx} USDC at a time and {BROWSER_CAP.daily} USDC a day.
              </p>
            )}
            <p className="px-6 pt-6 font-display text-lg font-semibold">Add a security key</p>
            <div className="[&>div]:px-6">
              <HardwareGuide />
            </div>
          </Sheet>
        )}
        {panel === 'email' && (
          <Sheet key="email" title="Email" onClose={() => setPanel(null)}>
            <div className="[&>div]:px-6 [&>div]:pt-2 [&>div]:pb-6">
              <EmailCard />
            </div>
          </Sheet>
        )}
        {panel === 'backup' && (
          <Sheet key="backup" title="Backup file" onClose={() => setPanel(null)}>
            <div className="space-y-5 px-6 pt-2 pb-6">
              <p className="leading-relaxed text-dim">
                {browser
                  ? 'The file holds your browser key, encrypted with your PIN. Anyone who has it can try to guess the PIN, so keep it somewhere private, like a password manager.'
                  : 'Your fingerprint or face never leaves your authenticator. The file only tells another browser which wallet your synced sign-in belongs to.'}
              </p>
              <Button variant="primary" className="h-12 w-full" onClick={() => (downloadBackup(account), toast.success('Backup downloaded'))}>
                <Download className="size-4" /> Download backup
              </Button>
              <p className="text-sm text-dim">
                Restore it from the sign-in screen under “Recover a wallet”.
              </p>
            </div>
          </Sheet>
        )}
        {panel === 'pin' && (
          <Sheet key="pin" title="Unlock PIN" onClose={() => setPanel(null)}>
            <UnlockPinPanel credentialId={account.passkey.credentialId} isSet={pinSet} onChange={(v) => (setPinSet(v), setPanel(null))} />
          </Sheet>
        )}
      </AnimatePresence>
    </>
  )
}

/** Dark from 7 pm to 7 am, light in the day. Picking Light or Dark by hand keeps working; this sets it again on the hour. */
function ThemeByTimeRow() {
  const [on, setOn] = useState(themeByTime)
  return <Row icon={Moon} title="Dark at night" sub="Dark from 7 pm to 7 am, light in the day" control={<Toggle on={on} label="Dark at night" onChange={(v) => (setThemeByTime(v), setOn(v))} />} />
}

/** The chime when a payment, swap or purchase goes through. Turning it on plays it once. */
function SuccessSoundRow() {
  const [on, setOn] = useState(successSoundOn)
  return <Row icon={Volume2} title="Success sound" sub="A short chime when a payment, swap or purchase goes through" control={<Toggle on={on} label="Success sound" onChange={(v) => (setSuccessSoundOn(v), setOn(v), v && successSound())} />} />
}

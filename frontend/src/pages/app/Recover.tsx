/** Getting a wallet back from a backup file or guardians, and the page where a guardian approves. */
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import QRCode from 'qrcode'
import { ArrowLeft, FileUp, Fingerprint, KeyRound, Users } from 'lucide-react'
import { Logo } from '../../components/Logo'
import { PinField } from '../../components/PinField'
import { toast } from '../../components/Toast'
import { Button, CopyText, Field, SkeletonPanel, ThemeToggle, cx, ease } from '../../components/ui'
import { readBackup, encodeRequest, type Backup } from '../../lib/backup'
import { isBase58Address } from '../../lib/bytes'
import { createBrowserKey, createPasskey, discoverPasskey, explainPasskeyError, unlockBrowserKey, MIN_PIN } from '../../lib/passkey'
import { markUnlocked, setState } from '../../lib/store'
import { approveWithWallet, getRecovery, me, openRecovery, relayReady, serverSignIn, type RecoveryView } from '../../lib/backend'
import type { PasskeyRecord } from '../../lib/passkey'
import { Spin } from '../../components/Spin'

type Tab = 'file' | 'guardians'

/** A guardian opens the link from the person recovering, reviews the request and approves with their own Solana wallet. */
function GuardianApprove({ id }: { id: string }) {
  const [view, setView] = useState<RecoveryView | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    getRecovery(id).then(setView).catch((e) => toast.error('Request not found', (e as Error).message))
  }, [id])
  if (!view) return <SkeletonPanel rows={2} />
  return (
    <div className="space-y-3">
      <p className="text-sm">
        Account <span className="font-mono">{view.account.slice(0, 8)}…</span> wants to move to a new {view.newSigner.kind === 'browser' ? 'browser key' : 'passkey'}. {view.approvals}/{view.threshold} guardians approved, {view.status}.
      </p>
      <p className="rounded-xl bg-warn/10 p-3 text-sm text-warn">Only approve if the owner asked you directly, outside this page. Approving lets the new key take over after the timelock unless the owner cancels.</p>
      {view.approvalMessage && <pre className="rounded-xl bg-raise p-3 font-mono text-xs text-dim whitespace-pre-wrap [overflow-wrap:anywhere]">{view.approvalMessage.text}</pre>}
      <Button
        variant="primary"
        className="h-12 w-full"
        disabled={busy || view.status !== 'pending' || !view.approvalMessage}
        onClick={async () => {
          setBusy(true)
          try {
            setView(await approveWithWallet(id, view))
            toast.success('Approved', 'Your approval was recorded on-chain.')
          } catch (e) {
            toast.error('Not approved', (e as Error).message)
          } finally {
            setBusy(false)
          }
        }}
      >
        {busy ? <Spin className="size-4" /> : <Users className="size-4" />} Approve with my Solana wallet
      </Button>
    </div>
  )
}

export default function Recover() {
  const requestId = /request=([0-9a-f-]{36})/.exec(location.hash)?.[1]
  const [tab, setTab] = useState<Tab>('file')
  if (requestId)
    return (
      <div className="flex min-h-dvh items-center px-5 sm:px-8 2xl:px-16">
        <div className="card w-full p-6 sm:p-8">
          <h1 className="mb-4 font-display text-2xl font-semibold">Approve a recovery</h1>
          <GuardianApprove id={requestId} />
        </div>
      </div>
    )
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-16 items-center justify-between px-5 sm:px-8 2xl:px-16">
        <Logo />
        <div className="flex items-center gap-2">
          <Link to="/app" className="flex items-center gap-1.5 rounded-full px-3 py-2 text-sm text-dim hover:text-fg">
            <ArrowLeft className="size-4" /> Back
          </Link>
          <ThemeToggle />
        </div>
      </header>
      {/* Full width: the heading and the two ways on the left, the chosen way on the right on wide screens. */}
      <main className="flex-1 px-5 py-10 sm:px-8 2xl:px-16">
        <div className="grid w-full gap-x-10 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:items-start">
          <div>
          <motion.h1 initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, ease }} className="font-display text-4xl font-semibold tracking-tight sm:text-5xl">
            Recover a wallet
          </motion.h1>
          <p className="mt-3 text-lg text-dim">Use a backup file if you have one. If not, your guardians can move the wallet to a new key.</p>
          <div className="mt-8 grid grid-cols-2 gap-2">
            {(
              [
                { id: 'file', icon: FileUp, title: 'Backup file', sub: 'Fastest' },
                { id: 'guardians', icon: Users, title: 'Guardians', sub: 'No file needed' },
              ] as const
            ).map((t) => (
              <button key={t.id} onClick={() => setTab(t.id)} className={cx('relative rounded-2xl border p-4 text-left', tab === t.id ? 'border-fg' : 'border-line hover:border-line-strong')}>
                {tab === t.id && <motion.span layoutId="recover-tab" className="absolute inset-0 rounded-2xl bg-acid/15" transition={{ type: 'spring', stiffness: 400, damping: 34 }} />}
                <t.icon className="relative size-5" strokeWidth={1.7} />
                <span className="relative mt-3 block font-semibold">{t.title}</span>
                <span className="relative block text-sm text-dim">{t.sub}</span>
              </button>
            ))}
          </div>
          </div>
          <AnimatePresence mode="wait">
            <motion.div key={tab} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.25 }} className="card mt-5 p-5 sm:p-6 lg:mt-0">
              {tab === 'file' ? <FromFile /> : <FromGuardians />}
            </motion.div>
          </AnimatePresence>
        </div>
      </main>
    </div>
  )
}

function FromFile() {
  const [backup, setBackup] = useState<Backup | null>(null)
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const nav = useNavigate()

  async function pick(f: File | undefined) {
    if (!f) return
    try {
      setBackup(await readBackup(f))
    } catch (e) {
      toast.error('Can’t read that file', e instanceof Error ? e.message : undefined)
    }
  }

  async function restore() {
    if (!backup) return
    setBusy(true)
    try {
      const a = backup.account
      if (a.passkey.kind === 'browser') await unlockBrowserKey(a.passkey, pin)
      else {
        const id = await discoverPasskey()
        const ids = [a.passkey, ...(a.signers ?? [])].map((k) => k.credentialId)
        if (!ids.includes(id)) throw new Error('That sign-in doesn’t belong to this wallet.')
      }
      setState((s) => ({ ...s, account: a, registry: { ...s.registry, [a.passkey.credentialId]: a } }))
      markUnlocked()
      toast.success('Wallet restored', a.passkey.label)
      nav('/app')
    } catch (e) {
      const x = explainPasskeyError(e)
      toast.error(x.title, x.body)
    } finally {
      setBusy(false)
    }
  }

  return backup ? (
    <div className="space-y-4">
      <p>
        <span className="font-semibold">{backup.account.passkey.label}</span>
        <span className="block font-mono text-sm text-dim">{backup.account.address}</span>
      </p>
      {backup.account.passkey.kind === 'browser' ? (
        <PinField label="PIN for this wallet" value={pin} onChange={setPin} autoFocus />
      ) : (
        <p className="text-sm text-dim">Confirm with the fingerprint or face sign-in you used for this wallet. It must be synced to this device or on a security key.</p>
      )}
      <Button variant="primary" className="h-12 w-full" disabled={busy || (backup.account.passkey.kind === 'browser' && pin.length < MIN_PIN)} onClick={restore}>
        {busy ? <Spin className="size-4" /> : <KeyRound className="size-4" />} Restore wallet
      </Button>
    </div>
  ) : (
    <label
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => (e.preventDefault(), pick(e.dataTransfer.files[0]))}
      className="flex cursor-pointer flex-col items-center rounded-2xl border-2 border-dashed border-line-strong p-10 text-center transition-colors hover:border-fg"
    >
      <FileUp className="size-8 text-dim" strokeWidth={1.4} />
      <span className="mt-3 font-medium">Drop your backup file here</span>
      <span className="text-sm text-dim">or click to choose a .json file</span>
      <input type="file" accept="application/json,.json" className="sr-only" onChange={(e) => pick(e.target.files?.[0])} />
    </label>
  )
}

function FromGuardians() {
  const [address, setAddress] = useState('')
  const [method, setMethod] = useState<'passkey' | 'pin'>('passkey')
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [code, setCode] = useState('')
  const [qr, setQr] = useState('')

  useEffect(() => {
    if (code) QRCode.toString(code, { type: 'svg', margin: 0, color: { dark: '#111114', light: '#0000' } }).then(setQr)
  }, [code])

  const [live, setLive] = useState<{ view: RecoveryView; rec: PasskeyRecord } | null>(null)
  const navigate = useNavigate()

  async function start() {
    setBusy(true)
    try {
      const rec = method === 'pin' ? await createBrowserKey('Recovered wallet', pin) : await createPasskey('Recovered wallet')
      if (await relayReady()) {
        // Real request on-chain: the new key signs it (proof of possession); guardians approve; a timelock runs.
        const view = await openRecovery(address.trim(), rec, method === 'pin' ? pin : undefined)
        localStorage.setItem('klyro.pendingRecovery', JSON.stringify({ address: address.trim(), signer: rec, id: view.id }))
        setLive({ view, rec })
        toast.success('Recovery requested', 'Share the guardian link. The owner has been alerted and can cancel.')
        return
      }
      setCode(encodeRequest({ v: 1, account: address.trim(), newPublicKey: rec.publicKey, kind: rec.kind ?? 'webauthn', createdAt: Date.now() }))
      localStorage.setItem('klyro.pendingRecovery', JSON.stringify({ address: address.trim(), signer: rec }))
      toast.success('New key ready', 'Send the recovery code to your guardians.')
    } catch (e) {
      const x = explainPasskeyError(e)
      toast.error(x.title, x.body)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (!live || live.view.status === 'executed') return
    const t = setInterval(async () => {
      const v = await getRecovery(live.view.id).catch(() => null)
      if (v) setLive((l) => (l ? { ...l, view: v } : l))
    }, 4000)
    return () => clearInterval(t)
  }, [live])

  async function finish() {
    if (!live) return
    setBusy(true)
    try {
      await serverSignIn(live.rec, method === 'pin' ? pin : undefined)
      const m = await me()
      const acct = { passkey: live.rec, address: m.address, bump: 0, vault: m.vault }
      setState((s) => ({ ...s, account: acct, registry: { ...s.registry, [live.rec.credentialId]: acct } }))
      localStorage.removeItem('klyro.pendingRecovery')
      markUnlocked()
      navigate('/app')
    } catch (e) {
      toast.error('Sign-in failed', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (live) {
    const v = live.view
    const link = `${location.origin}/recover#request=${v.id}`
    return (
      <div className="space-y-4">
        <p className="text-sm">
          Request <span className="font-mono">{v.id.slice(0, 8)}</span>, <span className="font-semibold" data-testid="recovery-status">{v.status}</span>, {v.approvals}/{v.threshold} guardian approvals
        </p>
        <p className="text-sm text-dim">{v.executableAt ? `Timelock ends ${new Date(v.executableAt).toLocaleString()}. The account owner can still cancel until then.` : 'Send this link to your guardians. Each approves with their own Solana wallet.'}</p>
        <CopyText value={link} display={link.length > 48 ? `${link.slice(0, 48)}…` : link} className="w-full justify-center" />
        {v.status === 'executed' ? (
          <Button variant="primary" className="h-12 w-full" disabled={busy} onClick={finish}>
            {busy ? <Spin className="size-4" /> : <KeyRound className="size-4" />} Recovered: sign in with the new key
          </Button>
        ) : v.status === 'cancelled' || v.status === 'stale' ? (
          <p className="rounded-xl bg-bad/10 p-3 text-sm text-bad">This request was {v.status === 'stale' ? 'replaced or voided' : 'cancelled by the owner'}.</p>
        ) : null}
      </div>
    )
  }

  if (code)
    return (
      <div className="space-y-5">
        <ol className="space-y-3">
          {['Send this code or QR to your guardians.', 'Each guardian approves it from their own wallet.', 'After the timelock, your new key controls the same wallet address.'].map((t, i) => (
            <li key={t} className="flex gap-3">
              <span className={cx('grid size-7 shrink-0 place-items-center rounded-full font-display text-sm font-semibold', i === 0 ? 'bg-acid text-on-acid' : 'bg-raise text-dim')}>{i + 1}</span>
              <span className="pt-0.5">{t}</span>
            </li>
          ))}
        </ol>
        <motion.div initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="mx-auto w-fit rounded-2xl bg-white p-4">
          <div className="size-48 [&_svg]:size-full" dangerouslySetInnerHTML={{ __html: qr }} />
        </motion.div>
        <CopyText value={code} display={`${code.slice(0, 24)}…`} className="w-full justify-center" />
        <p className="rounded-xl bg-raise p-3 text-sm text-dim">No Klyro server is reachable, so this request was not sent on-chain. The new key is saved in this browser.</p>
      </div>
    )

  const ok = isBase58Address(address) && (method === 'passkey' || pin.length === MIN_PIN)
  return (
    <div className="space-y-4">
      <Field label="Wallet address" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Your smart account address" spellCheck={false} hint="It’s on any receipt or in a guardian’s list." />
      <div className="flex gap-2">
        {(['passkey', 'pin'] as const).map((m) => (
          <button key={m} onClick={() => setMethod(m)} className={cx('flex-1 rounded-full border px-4 py-2.5 text-sm font-medium', method === m ? 'border-fg bg-fg text-ink' : 'border-line text-dim')}>
            {m === 'passkey' ? 'New passkey' : 'New browser key'}
          </button>
        ))}
      </div>
      {method === 'pin' && <PinField label="New PIN" value={pin} onChange={setPin} />}
      <Button variant="primary" className="h-12 w-full" disabled={!ok || busy} onClick={start}>
        {busy ? <Spin className="size-4" /> : <Fingerprint className="size-4" />} Create recovery request
      </Button>
    </div>
  )
}

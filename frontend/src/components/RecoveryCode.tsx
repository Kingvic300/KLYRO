/** The recovery code in Security: make one, see what it covers, protect each network with it, replace it or turn it off. */
import { useState } from 'react'
import { Check, KeyRound } from 'lucide-react'
import { btcDevice, btcAddressOf, btcKey } from '../lib/btc'
import { gnoKey } from '../lib/gno'
import { gnoAddressOf } from '../lib/gnoChain'
import { evmCode, knownOwner, recoveryCode, rememberOwner, type OwnersPrepared } from '../lib/recoveryCode'
import { evmOwnerOf, newCode, readCode } from '../lib/recoveryKey'
import { explainPasskeyError } from '../lib/passkey'
import { btc, evmWallet, gnoWallet, myAddress, type EvmNetwork } from '../lib/stellar'
import { useStore } from '../lib/store'
import { Spin } from './Spin'
import { SignInPrompt, usePrivate } from './StellarGate'
import { toast } from './Toast'
import { NetworkLogo } from './TokenLogo'
import { Button, CopyText, Field, Panel, SkeletonLines } from './ui'

export const reasonOf = (e: unknown) => {
  const x = explainPasskeyError(e)
  return e instanceof Error && !x.body ? e.message : (x.body ?? x.title)
}

async function load(wallet: string) {
  const [saved, cfg, coin, gno] = await Promise.all([recoveryCode.get(wallet), evmWallet.config(), btc.get(wallet).catch(() => null), gnoWallet.get(wallet).catch(() => null)])
  const networks = cfg.enabled ? (cfg.networks ?? []) : []
  return { code: saved.code, networks, evm: networks.length ? await evmWallet.home(wallet) : null, btc: coin?.address ?? null, gno: gno?.address ?? null }
}
type Home = Awaited<ReturnType<typeof load>>

export function RecoveryCodePanel() {
  const home = usePrivate(load)
  const [making, setMaking] = useState(false)
  const d = home.data
  return (
    <Panel label="Recovery code" aside={<KeyRound className="size-3.5 text-dim" />}>
      {home.needsSignIn ? (
        <SignInPrompt onSignIn={home.signIn} what="your recovery code" />
      ) : !d ? (
        <div className="p-5">{home.error ? <p className="text-sm text-bad">{home.error}</p> : <SkeletonLines lines={4} />}</div>
      ) : making ? (
        <Make home={d} onClose={() => (setMaking(false), home.reload())} />
      ) : (
        <Covered home={d} onMake={() => setMaking(true)} reload={home.reload} />
      )}
    </Panel>
  )
}

/** One network or coin: its logo, whether the code covers it, and what to do about it. */
function Line({ network, name, note, ok, children }: { network: string; name: string; note: string; ok?: boolean; children?: React.ReactNode }) {
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <NetworkLogo network={network} className="size-7" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{name}</span>
        <span className="block text-xs text-dim">{note}</span>
      </span>
      {ok ? <Check className="size-4 shrink-0 text-mint" aria-label="Covered" /> : children}
    </li>
  )
}

function Covered({ home, onMake, reload }: { home: Home; onMake: () => void; reload: () => void }) {
  const wallet = myAddress()!
  const [review, setReview] = useState<{ p: OwnersPrepared; net: EvmNetwork; owner: string | null } | null>(null)
  const [ask, setAsk] = useState<EvmNetwork | null>(null)
  const [typed, setTyped] = useState('')
  const [off, setOff] = useState(false)
  const [busy, setBusy] = useState('')
  const { code } = home
  const run = async (what: string, f: () => Promise<unknown>) => {
    setBusy(what)
    try {
      await f()
    } catch (e) {
      toast.error('Not done', reasonOf(e))
    } finally {
      setBusy('')
    }
  }
  const prepare = (net: EvmNetwork, owner: string | null) =>
    run(net.id, async () => {
      const p = await evmCode.prepare(wallet, net.id, owner)
      if (p.done) return reload()
      setReview({ p, net, owner })
    })
  /** The code's address must come from this device, never from the server. Another device types the code once. */
  const protect = (net: EvmNetwork) => {
    const known = knownOwner(wallet)
    if (known && known === code?.evmOwner) return prepare(net, known)
    setAsk(net)
  }
  const typedCode = () => {
    const secret = readCode(typed)
    if (!secret) return toast.error('Check the code', 'It has a typing mistake.')
    const owner = evmOwnerOf(secret)
    secret.fill(0)
    if (owner !== code?.evmOwner) return toast.error('Not your current code', 'You may have replaced it with a newer one.')
    rememberOwner(wallet, owner)
    const net = ask!
    setTyped('')
    setAsk(null)
    void prepare(net, owner)
  }

  if (review) {
    const { p, net, owner } = review
    return (
      <div className="space-y-4 p-5 text-sm">
        <p className="flex items-center gap-2 font-medium"><NetworkLogo network={net.name} className="size-6" /> {p.preview.title}</p>
        <p className="text-dim">{p.preview.summary}</p>
        {p.preview.risks.map((r) => <p key={r.code} role="alert" className="text-bad">{r.title}. {r.explain}</p>)}
        <Button variant="primary" className="w-full" disabled={p.blocked || !!busy} onClick={() => run('confirm', async () => {
          await evmCode.confirm(p, net, wallet, home.evm!.address, owner)
          toast.success(owner ? `${net.name} is covered by your code` : `Your code no longer opens ${net.name}`)
          setReview(null)
          reload()
        })}>
          {busy ? <><Spin className="size-4" /> Working…</> : 'Confirm with fingerprint or face'}
        </Button>
        <Button className="w-full" disabled={!!busy} onClick={() => setReview(null)}>Cancel</Button>
      </div>
    )
  }
  if (ask)
    return (
      <div className="space-y-4 p-5 text-sm">
        <p>Type your recovery code to cover {ask.name} with it. It stays on this device.</p>
        <Field label="Recovery code" value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} />
        <Button variant="primary" className="w-full" disabled={!typed.trim()} onClick={typedCode}>Continue</Button>
        <Button className="w-full" onClick={() => (setAsk(null), setTyped(''))}>Cancel</Button>
      </div>
    )

  const lines = home.networks.map((net) => {
    const at = home.evm?.networks.find((n) => n.id === net.id)
    const has = at?.recovery ?? null
    const want = code?.evmOwner ?? null
    const empty = !Object.values(at?.balances ?? {}).some((v) => Number(v) > 0)
    if (!code && !has) return null
    const wait = busy === net.id
    if (at?.error) return <Line key={net.id} network={net.name} name={net.name} note="Could not be read right now." />
    if (has === want) return <Line key={net.id} network={net.name} name={net.name} note="Covered" ok />
    if (!want) return <Line key={net.id} network={net.name} name={net.name} note="Your old code still opens it"><Button variant="danger" disabled={!!busy} onClick={() => prepare(net, null)}>{wait ? 'Wait…' : 'Remove'}</Button></Line>
    if (empty) return <Line key={net.id} network={net.name} name={net.name} note="No money there yet. Come back and cover it when there is." />
    return <Line key={net.id} network={net.name} name={net.name} note={has ? 'Still opens with your old code' : 'Not covered yet'}><Button disabled={!!busy} onClick={() => protect(net)}>{wait ? 'Wait…' : has ? 'Replace' : 'Cover'}</Button></Line>
  })
  const missing = !!code && ((home.btc && !code.btc) || (home.gno && !code.gno))
  return (
    <div className="space-y-4 p-5">
      <p className="text-sm text-dim">
        {code ? 'If you lose every device, your code opens the money below. Guardians and email recovery do not reach these networks.' : 'Guardians and email recovery bring back your account on Stellar. A recovery code brings back your money on Base, Monad, Bitcoin and Gno.land. Without one, losing every device loses that money.'}
      </p>
      {(code || lines.some(Boolean)) && (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {lines}
          {code && home.btc && <Line network="Bitcoin" name="Bitcoin" note={code.btc ? 'Covered' : 'Not in this code'} ok={code.btc} />}
          {code && home.gno && <Line network="Gno" name="Gno.land" note={code.gno ? 'Covered' : 'Not in this code'} ok={code.gno} />}
        </ul>
      )}
      {missing && <p className="text-sm text-warn">Make a new code on the phone that holds your {home.btc && !code!.btc ? 'Bitcoin' : 'Gno'} wallet to cover it too.</p>}
      {off ? (
        <div className="space-y-3 rounded-xl border border-line p-4 text-sm">
          <p>Turn the code off? If you then lose every device, the money on these networks is gone. Your saved code stops working for Bitcoin and Gno at once. Base and Monad each need one more confirmation here.</p>
          <div className="flex gap-2">
            <Button className="flex-1" disabled={!!busy} onClick={() => setOff(false)}>Keep it</Button>
            <Button variant="danger" className="flex-1" disabled={!!busy} onClick={() => run('off', async () => (await recoveryCode.remove(wallet), setOff(false), reload()))}>{busy ? 'Wait…' : 'Turn off'}</Button>
          </div>
        </div>
      ) : (
        <div className="flex gap-2">
          <Button variant={code ? 'ghost' : 'primary'} className="flex-1" disabled={!!busy} onClick={onMake}>{code ? 'Make a new code' : 'Make a recovery code'}</Button>
          {code && <Button variant="danger" disabled={!!busy} onClick={() => setOff(true)}>Turn off</Button>}
        </div>
      )}
    </div>
  )
}

/** Shows a new code, checks it was written down, then encrypts the phone's Bitcoin and Gno keys with it and saves them. */
function Make({ home, onClose }: { home: Home; onClose: () => void }) {
  const wallet = myAddress()!
  const account = useStore((s) => s.account)
  const [code] = useState(newCode)
  const [step, setStep] = useState<'warn' | 'show' | 'check'>('warn')
  const [last, setLast] = useState('')
  const [busy, setBusy] = useState('')
  const groups = code.split('-')
  const phone = btcDevice().ok
  const coins = [home.btc && 'Bitcoin', home.gno && 'Gno'].filter(Boolean).join(' and ')

  /** The coin's key from this phone, only if it is the one that holds the wallet's address. */
  const keyOf = async (name: string, address: string | null, get: () => Promise<Uint8Array>, addressOf: (k: Uint8Array) => string) => {
    if (!address || !account || !phone) return null
    setBusy(`Confirm to add your ${name} key…`)
    const k = await get()
    try {
      if (addressOf(k) === address) return Array.from(k, (b) => b.toString(16).padStart(2, '0')).join('')
      toast.info(`${name} is not covered`, `Your ${name} wallet was made with another device's sign-in. Make the code there.`)
      return null
    } finally {
      k.fill(0)
    }
  }
  const save = async () => {
    const secret = readCode(code)!
    try {
      const btcHex = await keyOf('Bitcoin', home.btc, () => btcKey(account!.passkey), btcAddressOf)
      const gnoHex = await keyOf('Gno', home.gno, () => gnoKey(account!.passkey), gnoAddressOf)
      setBusy('Confirm to save it…')
      await recoveryCode.save(secret, { v: 1, wallet, evm: home.evm?.address ?? null, btc: btcHex, gno: gnoHex })
      toast.success('Recovery code saved', home.networks.length ? 'Now cover each network that holds money.' : undefined)
      onClose()
    } catch (e) {
      toast.error('Not saved', reasonOf(e))
    } finally {
      secret.fill(0)
      setBusy('')
    }
  }

  if (step === 'warn')
    return (
      <div className="space-y-4 p-5 text-sm">
        <ul className="space-y-2.5">
          <li>You get one code. Write it on paper or keep it in a password manager.</li>
          <li><span className="font-medium">Anyone who has it can take your money on Base, Monad, Bitcoin and Gno.land,</span> at once and without you. Never share it, not even with Klyro staff.</li>
          <li>Klyro cannot see it, and cannot give it back if you lose it. You can always make a new one here.</li>
          {home.code && <li>Your old code stops working for Bitcoin and Gno when you save the new one. On Base and Monad it works until you tap Replace.</li>}
        </ul>
        {coins && !phone && <p role="alert" className="rounded-xl bg-warn/10 px-4 py-3 text-warn">This is not a phone, so {coins} will not be covered. Make the code on your phone to include it.</p>}
        <Button variant="primary" className="w-full" onClick={() => setStep('show')}>Show my code</Button>
        <Button className="w-full" onClick={onClose}>Cancel</Button>
      </div>
    )
  if (step === 'show')
    return (
      <div className="space-y-4 p-5 text-sm">
        <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Your recovery code">
          {groups.map((g, i) => <li key={i} className="rounded-xl bg-raise py-3 text-center font-mono text-base tracking-widest">{g}</li>)}
        </ol>
        <CopyText value={code} display="Copy the code" />
        <p className="text-dim">It is shown only now. Nothing is saved until the next step.</p>
        <Button variant="primary" className="w-full" onClick={() => setStep('check')}>I have saved it</Button>
        <Button className="w-full" onClick={onClose}>Cancel</Button>
      </div>
    )
  return (
    <div className="space-y-4 p-5 text-sm">
      <p>To check, type the whole code from where you saved it.</p>
      <Field label="Your recovery code" value={last} onChange={(e) => setLast(e.target.value)} autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} />
      <Button variant="primary" className="w-full" disabled={!!busy || last.length < 32} onClick={() => {
        const got = readCode(last)
        if (!got || evmOwnerOf(got) !== evmOwnerOf(readCode(code)!)) return toast.error('That is not the code', 'Check it, or go back to see the code again.')
        void save()
      }}>
        {busy ? <><Spin className="size-4" /> {busy}</> : 'Save with fingerprint or face'}
      </Button>
      <Button className="w-full" disabled={!!busy} onClick={() => setStep('show')}>See the code again</Button>
      <Button variant="quiet" className="w-full" disabled={!!busy} onClick={onClose}>Cancel</Button>
    </div>
  )
}

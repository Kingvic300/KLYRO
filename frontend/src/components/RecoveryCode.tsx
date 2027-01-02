/** The recovery code in Security: make one (whole, or in two halves with Klyro as guardian), see what it covers, protect each network with it, replace it or turn it off. */
import { useState } from 'react'
import { Check, KeyRound, ShieldCheck } from 'lucide-react'
import { btcWalletKey, gnoWalletKey, NotHolder } from '../lib/backupPasskey'
import { btcDevice } from '../lib/btc'
import { coverage, type Coverage } from '../lib/coverage'
import { evmCode, knownOwner, recoveryCode, rememberOwner, secretFrom, type OwnersPrepared } from '../lib/recoveryCode'
import { evmOwnerOf, newCode, readCode, readHalf, splitCode, suiOwnerOf } from '../lib/recoveryKey'
import { explainPasskeyError } from '../lib/passkey'
import { myAddress, myPasskey, rememberSuiCode, signSuiTransfer, sui, suiCodes, type EvmNetwork } from '../lib/stellar'
import { useStore } from '../lib/store'
import { rememberDrive } from '../lib/drive'
import { DriveRow, SaveToDrive, useGoogle } from './DriveHalf'
import { Busy, Spin } from './Spin'
import { SignInPrompt, usePrivate } from './StellarGate'
import { toast } from './Toast'
import { NetworkLogo } from './TokenLogo'
import { Button, CopyText, cx, Field, Panel, SkeletonLines } from './ui'

export const reasonOf = (e: unknown) => {
  const x = explainPasskeyError(e)
  return e instanceof Error && !x.body ? e.message : (x.body ?? x.title)
}

const load = (wallet: string) => coverage(wallet, true)
type Home = Coverage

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

const listed = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)
const evmNames = (networks: EvmNetwork[]) => listed(networks.map((n) => n.name))

/** One way to keep the code. */
function Way({ on, onPick, icon, title, note }: { on: boolean; onPick: () => void; icon: React.ReactNode; title: string; note: string }) {
  return (
    <button type="button" role="radio" aria-checked={on} onClick={onPick} className={cx('flex items-center gap-3 rounded-xl border px-4 py-3 text-left', on ? 'border-acid bg-acid/10' : 'border-line hover:border-line-strong')}>
      <span className={cx('shrink-0', on ? 'text-acid-ink' : 'text-dim')}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{title}</span>
        <span className="block text-xs text-dim">{note}</span>
      </span>
      {on && <Check className="size-4 shrink-0 text-acid-ink" aria-hidden />}
    </button>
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
  const [onSui, setOnSui] = useState<Awaited<ReturnType<typeof sui.cover>> | null>(null)
  /** The code is needed on this device before going on. */
  const [ask, setAsk] = useState<{ name: string; go: () => Promise<unknown> } | null>(null)
  const [typed, setTyped] = useState('')
  const [off, setOff] = useState(false)
  const [busy, setBusy] = useState('')
  const google = useGoogle()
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
  const coverSui = (owner: string | null) =>
    run('sui', async () => {
      const p = await sui.cover(wallet, myPasskey()!.publicKey, owner)
      if (p.done) return reload()
      setOnSui(p)
    })
  const protectSui = () => (suiCodes(wallet).includes(code!.sui!) ? coverSui(code!.sui!) : setAsk({ name: 'Sui', go: () => coverSui(code!.sui!) }))
  /** The code's address must come from this device, never from the server. Another device types the code once. */
  const protect = (net: EvmNetwork) => {
    const known = knownOwner(wallet)
    if (known && known === code?.evmOwner) return prepare(net, known)
    setAsk({ name: net.name, go: () => prepare(net, code!.evmOwner) })
  }
  const typedCode = () => run('typed', async () => {
    const secret = await secretFrom(typed)
    const owner = evmOwnerOf(secret)
    const suiOwner = suiOwnerOf(secret)
    secret.fill(0)
    if (owner !== code?.evmOwner) return toast.error('Not your current code', 'You may have replaced it with a newer one.')
    rememberOwner(wallet, owner)
    rememberSuiCode(wallet, suiOwner)
    const { go } = ask!
    setTyped('')
    setAsk(null)
    await go()
  })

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
          {busy ? <><Spin className="size-4" /> Working…</> : 'Confirm'}
        </Button>
        <Button className="w-full" disabled={!!busy} onClick={() => setReview(null)}>Cancel</Button>
      </div>
    )
  }
  if (onSui) {
    const p = onSui
    return (
      <div className="space-y-4 p-5 text-sm">
        <p className="flex items-center gap-2 font-medium"><NetworkLogo network="Sui" className="size-6" /> {p.preview.title}</p>
        <p className="text-dim">{p.preview.summary}</p>
        {p.preview.risks.map((r) => <p key={r.code} role="alert" className="text-bad">{r.title}. {r.explain}</p>)}
        <Button variant="primary" className="w-full" disabled={p.blocked || !!busy} onClick={() => run('confirm', async () => {
          const s = await signSuiTransfer(p)
          await sui.submit(p.id!, s.publicKey, s.assertion)
          // The first of two steps leads straight to the second.
          const next = p.request.signer ? null : await sui.cover(wallet, s.publicKey, code?.sui ?? null)
          setOnSui(next && !next.done ? next : null)
          if (p.request.signer) toast.success(p.request.code ? 'Sui is covered by your code' : 'Your code no longer opens Sui')
          if (!next || next.done) reload()
        })}>
          {busy ? <><Spin className="size-4" /> Working…</> : 'Confirm'}
        </Button>
        <Button className="w-full" disabled={!!busy} onClick={() => (setOnSui(null), reload())}>Cancel</Button>
      </div>
    )
  }
  if (ask)
    return (
      <div className="space-y-4 p-5 text-sm">
        <p>Type your {code?.halves ? 'half of the recovery code' : 'recovery code'} to cover {ask.name} with it. It stays on this device.</p>
        <Field label={code?.halves ? 'Your half' : 'Recovery code'} value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} />
        <Button variant="primary" className="w-full" disabled={!typed.trim() || !!busy} onClick={typedCode}>{busy ? <Busy>Checking…</Busy> : 'Continue'}</Button>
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
    if (!want) return <Line key={net.id} network={net.name} name={net.name} note="Your old code still opens it"><Button variant="danger" disabled={!!busy} onClick={() => prepare(net, null)}>{wait ? <Busy>Wait…</Busy> : 'Remove'}</Button></Line>
    if (empty) return <Line key={net.id} network={net.name} name={net.name} note="No money there yet. Come back and cover it when there is." />
    return <Line key={net.id} network={net.name} name={net.name} note={has ? 'Still opens with your old code' : 'Not covered yet'}><Button disabled={!!busy} onClick={() => protect(net)}>{wait ? <Busy>Wait…</Busy> : has ? 'Replace' : 'Cover'}</Button></Line>
  })
  const suiLine = () => {
    const s = home.sui
    const want = code?.sui ?? null
    if (!s || (!code && !s.code)) return null
    if (code && !want) return <Line network="Sui" name="Sui" note="Make a new code to cover it" />
    if ((s.code ?? null) === want) return <Line network="Sui" name="Sui" note="Covered" ok />
    if (!want) return <Line network="Sui" name="Sui" note="Your old code still opens it"><Button variant="danger" disabled={!!busy} onClick={() => coverSui(null)}>{busy === 'sui' ? <Busy>Wait…</Busy> : 'Remove'}</Button></Line>
    if (!Object.values(s.balances).some((v) => Number(v) > 0)) return <Line network="Sui" name="Sui" note="No money there yet. Come back and cover it when there is." />
    return <Line network="Sui" name="Sui" note={s.code ? 'Still opens with your old code' : 'Not covered yet'}><Button disabled={!!busy} onClick={protectSui}>{busy === 'sui' ? <Busy>Wait…</Busy> : s.code ? 'Replace' : 'Cover'}</Button></Line>
  }
  const missing = !!code && ((home.btc && !code.btc) || (home.gno && !code.gno))
  return (
    <div className="space-y-4 p-5">
      <p className="text-sm text-dim">
        {code?.halves ? 'Klyro guards the money below with you. If you lose every device, recover your Klyro account first, then your half and Klyro’s open it. Neither works alone.' : code ? 'If you lose every device, your code opens the money below. Email recovery alone does not reach these networks.' : 'Guardians and email recovery bring back your account on Stellar. A recovery code brings back your money on Base, Monad, Injective, Bitcoin and Gno.land. Without one, losing every device loses that money.'}
      </p>
      {(code || lines.some(Boolean) || !!home.sui?.code) && (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {lines}
          {suiLine()}
          {code && home.btc && <Line network="Bitcoin" name="Bitcoin" note={code.btc ? 'Covered' : 'Not in this code'} ok={code.btc} />}
          {code && home.solana && <Line network="Solana" name="Solana" note={code.btc ? 'Covered, with Bitcoin' : 'Not in this code'} ok={code.btc} />}
          {code && home.gno && <Line network="Gno" name="Gno.land" note={code.gno ? 'Covered' : 'Not in this code'} ok={code.gno} />}
        </ul>
      )}
      {missing && <p className="text-sm text-warn">Make a new code on the phone that holds your {home.btc && !code!.btc ? 'Bitcoin' : 'Gno'} wallet to cover it too.</p>}
      {google && <DriveRow key={code?.evmOwner ?? ''} client={google} wallet={wallet} code={code} />}
      {off ? (
        <div className="space-y-3 rounded-xl border border-line p-4 text-sm">
          <p>Turn the code off? If you then lose every device, the money on these networks is gone. Your saved code stops working for Bitcoin and Gno at once. {evmNames(home.networks)} each need one more confirmation here.</p>
          <div className="flex gap-2">
            <Button className="flex-1" disabled={!!busy} onClick={() => setOff(false)}>Keep it</Button>
            <Button variant="danger" className="flex-1" disabled={!!busy} onClick={() => run('off', async () => (await recoveryCode.remove(wallet), setOff(false), reload()))}>{busy ? <Busy>Wait…</Busy> : 'Turn off'}</Button>
          </div>
        </div>
      ) : (
        <div className="flex gap-2">
          <Button variant={code ? 'ghost' : 'primary'} className="flex-1" disabled={!!busy} onClick={onMake}>{code ? 'Make a new code' : 'Protect these networks'}</Button>
          {code && <Button variant="danger" disabled={!!busy} onClick={() => setOff(true)}>Turn off</Button>}
        </div>
      )}
    </div>
  )
}

/** Shows a new code (or the person's half of it), checks it was written down, then encrypts the phone's Bitcoin and Gno keys with it and saves them. */
function Make({ home, onClose }: { home: Home; onClose: () => void }) {
  const wallet = myAddress()!
  const account = useStore((s) => s.account)
  const [full] = useState(newCode)
  const [halves] = useState(() => splitCode(readCode(full)!))
  const [split, setSplit] = useState(true)
  /** What the person keeps. */
  const code = split ? halves.mine : full
  const [step, setStep] = useState<'warn' | 'show' | 'check' | 'drive'>('warn')
  const google = useGoogle()
  /** Removes older copies from Drive. Only once the new code is saved: until then the old one is the one that works. */
  const [tidy, setTidy] = useState<(() => Promise<void>) | null>(null)
  const [last, setLast] = useState('')
  const [busy, setBusy] = useState('')
  const groups = code.split('-')
  const phone = btcDevice().ok
  const coins = [home.btc && 'Bitcoin', home.gno && 'Gno'].filter(Boolean).join(' and ')
  const names = listed([...home.networks.map((n) => n.name), ...(home.sui ? ['Sui'] : []), 'Bitcoin', 'Gno.land'])

  /** The coin's key from this phone, only if it opens the wallet's address. */
  const keyOf = async (name: string, address: string | null, get: (address: string) => Promise<Uint8Array>) => {
    if (!address || !account || !phone) return null
    setBusy(`Confirm to add your ${name} key…`)
    let k: Uint8Array
    try {
      k = await get(address)
    } catch (e) {
      if (!(e instanceof NotHolder)) throw e
      toast.info(`${name} is not covered`, e.message)
      return null
    }
    const hex = Array.from(k, (b) => b.toString(16).padStart(2, '0')).join('')
    k.fill(0)
    return hex
  }
  const save = async () => {
    const secret = readCode(full)!
    try {
      const btcHex = await keyOf('Bitcoin', home.btc, (a) => btcWalletKey(account!.passkey, a))
      const gnoHex = await keyOf('Gno', home.gno, (a) => gnoWalletKey(account!.passkey, a))
      setBusy('Confirm to save it…')
      await recoveryCode.save(secret, { v: 1, wallet, evm: home.evm?.address ?? null, btc: btcHex, gno: gnoHex }, split ? halves.klyro : undefined)
      if (split && tidy) {
        rememberDrive(wallet, evmOwnerOf(secret))
        void tidy().catch(() => {})
      }
      toast.success(split ? 'Klyro is guarding these networks with you' : 'Recovery code saved', home.networks.length ? 'Now cover each network that holds money.' : undefined)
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
        <div role="radiogroup" aria-label="How to keep it" className="grid gap-2">
          <Way on={split} onPick={() => setSplit(true)} icon={<ShieldCheck className="size-5" />} title="Two halves, with Klyro as guardian" note="You keep one half, Klyro keeps the other. Recommended." />
          <Way on={!split} onPick={() => setSplit(false)} icon={<KeyRound className="size-5" />} title="Keep the whole code yourself" note="Works without Klyro’s help, and for anyone who finds it." />
        </div>
        <ul className="space-y-2.5">
          {split ? (
            <>
              <li>Your half and Klyro’s must come together. Neither can open anything alone, so Klyro cannot take your money and a found half is useless.</li>
              <li>If you lose every device: recover your Klyro account by email or with guardians, which takes the wait set there. Then type your half.</li>
              <li><span className="font-medium">Klyro cannot give your half back if you lose it.</span> Write it down, keep it in Google Drive, or give it to someone you trust. Keep it off the phone you could lose.</li>
              {!home.guarded && <li className="text-warn">Your Klyro account has no guardian yet, so nothing could bring it back first. Turn on email recovery above too.</li>}
            </>
          ) : (
            <>
              <li>You get one code. Write it on paper or keep it in a password manager.</li>
              <li><span className="font-medium">Anyone who has it can take your money on {names},</span> at once and without you. Never share it, not even with Klyro staff.</li>
              <li>Klyro cannot see it, and cannot give it back if you lose it. You can always make a new one here.</li>
            </>
          )}
          {home.code && <li>Your old code stops working for Bitcoin and Gno when you save the new one. On {evmNames(home.networks)} it works until you tap Replace.</li>}
        </ul>
        {coins && !phone && <p role="alert" className="rounded-xl bg-warn/10 px-4 py-3 text-warn">This is not a phone, so {coins} will not be covered. Make the code on your phone to include it.</p>}
        <Button variant="primary" className="w-full" onClick={() => setStep('show')}>{split ? 'Show my half' : 'Show my code'}</Button>
        <Button className="w-full" onClick={onClose}>Cancel</Button>
      </div>
    )
  if (step === 'show')
    return (
      <div className="space-y-4 p-5 text-sm">
        <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label={split ? 'Your half of the recovery code' : 'Your recovery code'}>
          {groups.map((g, i) => <li key={i} className="rounded-xl bg-raise py-3 text-center font-mono text-base tracking-widest">{g}</li>)}
        </ol>
        <CopyText value={code} display={split ? 'Copy my half' : 'Copy the code'} />
        {split && google && <SaveToDrive client={google} wallet={wallet} half={code} onSaved={(f) => (setTidy(() => f), setStep('drive'))} />}
        <p className="text-dim">It is shown only now. Nothing is saved with Klyro until the next step.</p>
        <Button variant={split && google ? 'ghost' : 'primary'} className="w-full" onClick={() => setStep('check')}>{split && google ? 'I wrote it down instead' : 'I have saved it'}</Button>
        <Button className="w-full" onClick={onClose}>Cancel</Button>
      </div>
    )
  if (step === 'drive')
    return (
      <div className="space-y-4 p-5 text-sm">
        <p className="flex items-center gap-2 font-medium"><Check className="size-4 shrink-0 text-mint" aria-hidden /> Your half is in your Google Drive</p>
        <p>One step left: give Klyro the other half. Until you do, nothing is protected.</p>
        <p className="text-dim">Keep that Google account safe: turn on its 2-step verification. If email recovery also uses it, add a second guardian above, so one stolen account cannot start a recovery alone.</p>
        <Button variant="primary" className="w-full" disabled={!!busy} onClick={save}>{busy ? <><Spin className="size-4" /> {busy}</> : 'Finish with fingerprint or face'}</Button>
        <Button className="w-full" disabled={!!busy} onClick={() => setStep('show')}>See my half again</Button>
        <Button variant="quiet" className="w-full" disabled={!!busy} onClick={onClose}>Cancel</Button>
      </div>
    )
  return (
    <div className="space-y-4 p-5 text-sm">
      <p>To check, type {split ? 'your half' : 'the whole code'} from where you saved it.</p>
      <Field label={split ? 'Your half' : 'Your recovery code'} value={last} onChange={(e) => setLast(e.target.value)} autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} />
      <Button variant="primary" className="w-full" disabled={!!busy || last.length < 32} onClick={() => {
        const read = split ? readHalf : readCode
        const got = read(last)
        if (!got || got.join() !== read(code)!.join()) return toast.error('That is not the code', 'Check it, or go back to see the code again.')
        void save()
      }}>
        {busy ? <><Spin className="size-4" /> {busy}</> : 'Save with fingerprint or face'}
      </Button>
      <Button className="w-full" disabled={!!busy} onClick={() => setStep('show')}>See the code again</Button>
      <Button variant="quiet" className="w-full" disabled={!!busy} onClick={onClose}>Cancel</Button>
    </div>
  )
}

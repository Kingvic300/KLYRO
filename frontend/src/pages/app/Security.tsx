/** Security page: limits, allowlist, lock, devices, app sessions, sign-in keys, guardians and activity. */
import { Busy } from '../../components/Spin'
import { AmountField, useMoney } from '../../components/Money'
import { TokenLogo } from '../../components/TokenLogo'
import { useEffect, useMemo, useState } from 'react'
import { useLocation, useParams } from 'react-router-dom'
import { motion } from 'motion/react'
import { Activity, AppWindow, Zap, ArrowUpCircle, Cpu, Eye, Fingerprint, KeyRound, ListChecks, Lock, LockOpen, Plus, ShieldAlert, Smartphone, ShieldCheck, SlidersHorizontal, Trash2, Users } from 'lucide-react'
import { reviewStellar } from '../../components/StellarReview'
import { SignInPrompt, StellarGate, usePrivate, useStellarConfig, useStellarState } from '../../components/StellarGate'
import { useStarknetState } from '../../components/StarknetState'
import { Button, CopyText, Dot, Empty, Field, PageHead, Panel, Segmented, Toggle, ago, cx, SkeletonLines, SkeletonPanel } from '../../components/ui'
import { PinField } from '../../components/PinField'
import { toast, ErrorToast } from '../../components/Toast'
import { capabilities, createPasskey, explainPasskeyError } from '../../lib/passkey'
import { WALLET_PIN_DIGITS, forgetWalletPin, pinProblem, saveWalletPin, walletPin } from '../../lib/walletPin'
import { useStore } from '../../lib/store'
import { forgetTapToPay, saveTapToPay, tapToPay } from '../../lib/tapToPay'
import { useNgnRate } from '../../lib/worth'
import { isStarknetAddress, isStellarAddress, myAddress, networkOf, secretBytes, starknetSessionAction, type Sent, newStellarSessionKey, sessionState, short, stellar, type AccountState, type Asset, type StellarAction, type TimelineItem } from '../../lib/stellar'
import { EmailRecoveryPanel, saveGuardians, useEmailGuardian } from '../../components/EmailRecovery'
import { DeviceNetworksPanel } from '../../components/DeviceNetworks'
import { RecoveryCodePanel } from '../../components/RecoveryCode'
import { NightGuardPanel } from '../../components/NightGuard'
import { AssetPicker } from '../../components/AssetPicker'
import { SignInSecurity } from './Settings'

export default function Security() {
  const { tab } = useParams()
  return (
    <>
      <PageHead title="Security">Your account's policies. The contract enforces them on every key that signs: limits, allowlist, emergency lock, devices, app sessions, sign-in keys and guardians.</PageHead>
      {/* Sign-in keys and backup live on this device: they show even before the chain answers. */}
      {tab === 'signin' ? (
        <SignInSecurity />
      ) : (
        <StellarGate>
          <SecurityCenter />
        </StellarGate>
      )}
    </>
  )
}

type Tab = 'lock' | 'paying' | 'devices' | 'signin' | 'recovery' | 'activity'
const TABS: Tab[] = ['lock', 'paying', 'devices', 'signin', 'recovery', 'activity']

function SecurityCenter() {
  const { state, reload, error } = useStellarState()
  const { tab: raw } = useParams()
  const { hash } = useLocation()
  // Old links (/app/security#wallet-pin) still land on the right tab.
  const tab: Tab = TABS.includes(raw as Tab) ? (raw as Tab) : hash === '#wallet-pin' || hash === '#tap-to-pay' ? 'paying' : 'lock'
  const sn = useStarknetState()
  /*
   * One wallet, one set of protections: the wallet has an account on each network from the day it
   * is created, and a change made here is made on all of them with one fingerprint or face confirmation.
   */
  const act: Act = async (a, starknetForm) => {
    const whole = starknetForm ?? (MIRRORED.has(a.type) && networkOf(a) === 'stellar' && !((a.type === 'set_limit' || a.type === 'remove_limit') && a.asset === 'XLM') ? true : undefined)
    const r = await reviewStellar(a, whole ? { everywhere: whole } : {})
    if (r) (reload(), sn.reload())
    return r
  }
  if (error) return <Panel label="Security"><ErrorToast message={error} title="Could not read the account" /><p className="p-5 text-sm text-dim">Nothing to show right now.</p></Panel>
  if (!state)
    return (
      <div className="grid gap-5 lg:grid-cols-2">
        <SkeletonPanel rows={3} />
        <SkeletonPanel rows={3} />
      </div>
    )
  return (
    <motion.div key={tab} initial="hidden" animate="show" className="grid gap-5 lg:grid-cols-2">
      {tab === 'paying' && (
        <>
          <TapToPayPanel act={act} />
          <WalletPinPanel act={act} />
        </>
      )}
      {tab === 'devices' && (
        <>
          <DevicesPanel state={state} act={act} missing={sn.state ? state.devices.filter((d) => !sn.state!.passkeys.includes(d.publicKey)) : []} onSynced={sn.reload} />
          <DeviceNetworksPanel devices={state.devices} />
          <SessionsPanel act={act} />
          <SharedPanel />
        </>
      )}
      {tab === 'recovery' && (
        <>
          <EmailRecoveryPanel state={state} act={act} />
          <RecoveryCodePanel />
          <div className="lg:col-span-2">
            {/* Started again when the guardians change elsewhere on this page. */}
            <GuardiansPanel key={state.recoveryConfig?.guardians.join() ?? ''} state={state} act={act} />
          </div>
        </>
      )}
      {tab === 'activity' && (
        <>
          <div className="lg:col-span-2">
            <UpgradePanel state={state} act={act} />
          </div>
          <Timeline />
        </>
      )}
      {tab === 'lock' && (
        <>
          <LockPanel state={state} act={act} />
          <NightGuardPanel />
          <LimitsPanel state={state} act={act} />
          <AllowlistPanel state={{ ...state, allowlist: [...state.allowlist, ...(sn.state?.allowlist ?? [])] }} act={act} />
        </>
      )}
    </motion.div>
  )
}

/** Reviews and signs `a`. `starknetForm`: also make it on Starknet in this form (a session's derived key). */
type Act = (a: StellarAction, starknetForm?: StellarAction) => Promise<Sent | null>
/** Settings that apply to the whole wallet (Stellar and Starknet). */
const MIRRORED = new Set(['lock', 'unlock', 'add_passkey', 'remove_passkey', 'set_allowlist', 'set_limit', 'remove_limit'])

function LockPanel({ state, act }: { state: AccountState; act: Act }) {
  const locked = !!state.lock
  return (
    <Panel label="Emergency lock" aside={locked ? <Lock className="size-3.5 text-bad" /> : <ShieldCheck className="size-3.5 text-mint" />} className="lg:col-span-2">
      <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="max-w-2xl">
          <p className={cx('flex items-center gap-2 font-medium', locked ? 'text-bad' : 'text-mint')}>
            <Dot tone={locked ? 'bad' : 'acid'} /> {locked ? `Locked ${ago(state.lock!.at * 1000)} by ${state.lock!.byGuardian ? `guardian ${short(state.lock!.by)}` : 'you'}` : 'Transfers are on'}
          </p>
          <p className="mt-1 text-sm text-dim">
            {locked
              ? 'Every transfer, approval and app session is refused by the contract. Only your fingerprint or face can unlock.'
              : 'Lost your phone, or think an app or key is compromised? Lock stops every outgoing transfer and app session at once. Your guardians can lock it too.'}
          </p>
        </div>
        {locked ? (
          <Button variant="ghost" onClick={() => act({ type: 'unlock' })}>
            <LockOpen className="size-4" /> Unlock
          </Button>
        ) : (
          <Button variant="danger" onClick={() => act({ type: 'lock' })}>
            <Lock className="size-4" /> Lock now
          </Button>
        )}
      </div>
    </Panel>
  )
}

function LimitsPanel({ state, act }: { state: AccountState; act: Act }) {
  const money = useMoney()
  const [asset, setAsset] = useState<Asset>('USDC')
  const cur = state.limits[asset]
  const [perTx, setPerTx] = useState('')
  const [daily, setDaily] = useState('')
  useEffect(() => {
    setPerTx(cur?.perTx ?? '')
    setDaily(cur?.daily ?? '')
  }, [asset, cur?.perTx, cur?.daily])
  const valid = Number(perTx) > 0 && Number(daily) >= Number(perTx)
  return (
    <Panel label="Spending limits" aside={<SlidersHorizontal className="size-3.5 text-dim" />}>
      <div className="space-y-4 p-5">
        <div className="flex gap-1 rounded-full bg-raise p-1">
          {(['USDC', 'XLM'] as Asset[]).map((a) => (
            <button key={a} onClick={() => setAsset(a)} className={cx('flex-1 rounded-full px-3 py-1.5 text-sm', asset === a ? 'bg-panel text-fg shadow-sm' : 'text-dim')}>
              {a}
            </button>
          ))}
        </div>
        {cur ? (
          <div>
            <div className="flex justify-between text-xs text-dim">
              <span>Sent today</span>
              <span className="font-mono">
                {money(cur.spentToday, asset)} of {money(cur.daily, asset)}
              </span>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-raise">
              <div className="h-full rounded-full bg-acid" style={{ width: `${Math.min(100, (Number(cur.spentToday) / Number(cur.daily)) * 100)}%` }} />
            </div>
          </div>
        ) : (
          <p className="text-sm text-warn">No {asset} limit. Any key that can sign could send it all.</p>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <AmountField label="Per transfer" asset={asset} value={perTx} onChange={setPerTx} />
          <AmountField label="Per day (UTC)" asset={asset} value={daily} onChange={setDaily} />
        </div>
        <div className="flex gap-2">
          <Button variant="primary" className="flex-1" disabled={!valid} onClick={() => act({ type: 'set_limit', asset, perTx, daily })}>
            {cur ? 'Update limit' : 'Set limit'}
          </Button>
          {cur && (
            <Button variant="quiet" onClick={() => act({ type: 'remove_limit', asset })}>
              Remove
            </Button>
          )}
        </div>
        <p className="text-xs text-dim">Held by the contract for every signer, including app sessions. A limited token also refuses approvals.</p>
      </div>
    </Panel>
  )
}

function AllowlistPanel({ state, act }: { state: AccountState; act: Act }) {
  const [addr, setAddr] = useState('')
  const [label, setLabel] = useState('')
  const ok = isStellarAddress(addr.trim()) || isStarknetAddress(addr.trim())
  return (
    <Panel label="Address allowlist" aside={<ListChecks className="size-3.5 text-dim" />}>
      <div className="space-y-4 p-5">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-sm">Only send to approved addresses</p>
            <p className="mt-1 text-xs text-dim">When on, the contract refuses every transfer and approval to anyone not listed, whoever signs.</p>
          </div>
          <Toggle on={state.allowlistOn} onChange={(on) => act({ type: 'set_allowlist', on })} label="Allowlist" />
        </div>
        <ul className="divide-y divide-line rounded-xl border border-line">
          {state.allowlist.length === 0 && <li className="px-4 py-3 text-sm text-dim">No addresses yet. Add the people you pay below, then turn this on so money can only go to them.</li>}
          {state.allowlist.map((a) => (
            <li key={a} className="flex items-center justify-between gap-2 px-4 py-2.5">
              <CopyText value={a} display={short(a)} />
              <button onClick={() => act({ type: 'disallow', address: a })} className="text-faint hover:text-bad" aria-label="Remove">
                <Trash2 className="size-4" />
              </button>
            </li>
          ))}
        </ul>
        <div className="grid gap-2 sm:grid-cols-[1fr_9rem]">
          <Field label="Address" placeholder="G…, C… or 0x…" value={addr} onChange={(e) => setAddr(e.target.value)} hint={addr && !ok ? 'Not an address Klyro can send to.' : undefined} />
          <Field label="Name" placeholder="Mum" value={label} onChange={(e) => setLabel(e.target.value)} />
        </div>
        <Button className="w-full" disabled={!ok} onClick={async () => (await act({ type: 'allow', address: addr.trim(), label: label || undefined })) && (setAddr(''), setLabel(''))}>
          <Plus className="size-4" /> Add to allowlist
        </Button>
      </div>
    </Panel>
  )
}

function DevicesPanel({ state, act, missing, onSynced }: { state: AccountState; act: Act; missing: AccountState['devices']; onSynced: () => void }) {
  const mine = useStore((s) => s.account?.passkey.credentialId)
  const [label, setLabel] = useState('')
  // Devices added before the wallet had its Starknet account: add them there too, once.
  const finish = async () => {
    for (const d of missing) if (!(await reviewStellar({ type: 'add_passkey', publicKey: d.publicKey, credentialId: d.credentialId ?? undefined, label: d.label }, { network: 'starknet' }))) break
    onSynced()
  }
  return (
    <Panel label="Devices" aside={<Fingerprint className="size-3.5 text-dim" />}>
      <div className="space-y-4 p-5">
        {missing.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">
            <span>{missing.length === 1 ? `${missing[0]!.label} can't use all of your wallet yet.` : `${missing.length} devices can't use all of your wallet yet.`}</span>
            <Button className="h-8 px-3 text-xs" onClick={finish}>Finish setting up</Button>
          </div>
        )}
        <ul className="divide-y divide-line rounded-xl border border-line">
          {state.devices.map((d) => (
            <li key={d.publicKey} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-sm">
                  {d.label}
                  {d.credentialId === mine && <span className="rounded-full bg-acid/20 px-2 py-0.5 text-xs text-acid-ink">This device</span>}
                </p>
                <p className="text-xs text-dim">
                  {d.addedAt ? `Added ${ago(new Date(d.addedAt).getTime())}` : 'Added before labels'}
                  {d.lastUsedAt ? `, last used ${ago(new Date(d.lastUsedAt).getTime())}` : ''}
                </p>
              </div>
              <Button variant="danger" className="h-8 px-3 text-xs" disabled={state.devices.length <= 1} onClick={() => act({ type: 'remove_passkey', publicKey: d.publicKey })}>
                Revoke
              </Button>
            </li>
          ))}
        </ul>
        <div>
          <p className="text-sm font-medium">Add a backup passkey</p>
          <p className="mt-1 text-xs text-dim">A second way in, if you lose this device. Keep it somewhere else: another phone, a security key or another password manager.</p>
        </div>
        <Field label="Name" placeholder="Old phone, YubiKey…" value={label} onChange={(e) => setLabel(e.target.value)} />
        <Button
          className="w-full"
          disabled={!label.trim() || state.devices.length >= 5}
          onClick={async () => {
            try {
              const rec = await createPasskey(label.trim(), { not: state.devices.flatMap((d) => (d.credentialId ? [d.credentialId] : [])) })
              if (await act({ type: 'add_passkey', publicKey: rec.publicKey, credentialId: rec.credentialId, label: label.trim() })) {
                setLabel('')
                toast.success('Backup passkey added', 'Now check each network below.')
              }
            } catch (e) {
              const x = explainPasskeyError(e)
              if (e instanceof Error && e.name === 'InvalidStateError') toast.error('Already here', 'This place already holds one of your passkeys. Choose another phone, a security key or another password manager.')
              else toast.error(x.title, x.body)
            }
          }}
        >
          <KeyRound className="size-4" /> Create and add it
        </Button>
        <p className="text-xs text-dim">Up to 5. Every sign-in device has full control, so revoke any you no longer hold. Your last one can't be removed. After you revoke one, update each network below too.</p>
      </div>
    </Panel>
  )
}

function SessionsPanel({ act }: { act: Act }) {
  const money = useMoney()
  const tl = usePrivate((a) => stellar.timeline(a, 'session'))
  const [label, setLabel] = useState('')
  const [asset, setAsset] = useState<Asset>('USDC')
  const [limit, setLimit] = useState('10')
  const [hours, setHours] = useState('24')
  const [recipient, setRecipient] = useState('')
  const [secret, setSecret] = useState<{ pub: string; secret: string } | null>(null)
  const sessions = useMemo(() => {
    const created = new Map<string, { label: string; limit: string; asset: string; expiresAt: number; at: string }>()
    const revoked = new Set<string>()
    for (const e of [...(tl.data?.items ?? [])].reverse()) {
      const a = (e.detail as { action?: StellarAction } | null)?.action
      if (e.status !== 'confirmed' || !a) continue
      if (a.type === 'create_session') created.set(a.sessionKey, { label: a.label ?? 'App', limit: a.limit, asset: a.asset, expiresAt: a.expiresAt, at: e.at })
      if (a.type === 'revoke_session') revoked.add(a.sessionKey)
    }
    return [...created.entries()].filter(([k, v]) => !revoked.has(k) && v.expiresAt * 1000 > Date.now())
  }, [tl.data])
  const okRecipient = !recipient || isStellarAddress(recipient.trim())
  return (
    <Panel label="App sessions" aside={<AppWindow className="size-3.5 text-dim" />}>
      <div className="space-y-4 p-5">
        <p className="text-sm text-dim">Give a game, AI agent or trading app a key that can spend up to a limit, for a while, without asking you each time. It can never change your settings.</p>
        {tl.needsSignIn ? (
          <SignInPrompt onSignIn={tl.signIn} what="your app sessions" />
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {sessions.length === 0 && <li className="px-4 py-3 text-sm text-dim">No active sessions.</li>}
            {sessions.map(([k, v]) => (
              <li key={k} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <div className="min-w-0 text-sm">
                  <p>{v.label}</p>
                  <p className="text-xs text-dim">
                    up to {money(v.limit, v.asset)}, ends {new Date(v.expiresAt * 1000).toLocaleString()}
                  </p>
                </div>
                <Button variant="danger" className="h-8 px-3 text-xs" onClick={async () => (await act({ type: 'revoke_session', sessionKey: k })) && tl.reload()}>
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="App name" placeholder="Chess game" value={label} onChange={(e) => setLabel(e.target.value)} />
          <AmountField label="Can spend up to" asset={asset} value={limit} onChange={setLimit} picker={<AssetPicker value={asset} onChange={setAsset} className="px-2.5 py-0.5" />} />
          <Field label="For (hours, max 720)" inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value.replace(/\D/g, ''))} />
          <Field label="Only to (optional)" placeholder="G… or C…" value={recipient} onChange={(e) => setRecipient(e.target.value)} hint={!okRecipient ? 'Not a valid address.' : undefined} />
        </div>
        <Button
          className="w-full"
          disabled={!label.trim() || !(Number(limit) > 0) || !(Number(hours) > 0) || Number(hours) > 720 || !okRecipient}
          onClick={async () => {
            const k = newStellarSessionKey()
            const r = await act({ type: 'create_session', sessionKey: k.publicKey, asset, limit, expiresAt: sessionEnd(Number(hours) * 3600), recipient: recipient.trim() || null, label: label.trim() })
            if (r) {
              setSecret({ pub: k.publicKey, secret: k.secret })
              tl.reload()
            }
          }}
        >
          <Plus className="size-4" /> Create session key
        </Button>
        {secret && (
          <div className="space-y-2 rounded-xl border border-warn/40 bg-warn/10 p-4 text-sm">
            <p className="font-medium text-warn">Give this secret to the app, once. Klyro does not keep it.</p>
            <CopyText value={secret.secret} display={`${secret.secret.slice(0, 10)}…`} />
            <p className="text-xs text-dim">Public key {short(secret.pub)}. Anyone with the secret can spend within the session's limit until it ends or you revoke it.</p>
            <Button variant="quiet" className="h-8 px-0" onClick={() => setSecret(null)}>
              I've saved it
            </Button>
          </div>
        )}
      </div>
    </Panel>
  )
}

/** Apps that may read this account's balance and payments. Nothing shows until there is one. */
function SharedPanel() {
  const address = useStore((s) => s.stellar!.address)
  const apps = usePrivate((a) => stellar.sharedApps(a))
  if (!apps.data?.items.length) return null
  return (
    <Panel label="Apps that can see your balance" aside={<Eye className="size-3.5 text-dim" />}>
      <div className="space-y-4 p-5">
        <p className="text-sm text-dim">These apps can see what is listed under their name. They can't move money.</p>
        <ul className="divide-y divide-line rounded-xl border border-line">
          {apps.data.items.map((a) => (
            <li key={a.appId} className="flex items-center justify-between gap-3 px-4 py-2.5">
              <div className="min-w-0 text-sm">
                <p className="truncate">{a.name}</p>
                <p className="text-xs text-dim">
                  {a.networks ? 'Your address and balance on every network, and Stellar payments' : 'Your Stellar balance and payments'}, since {new Date(a.since).toLocaleDateString()}
                </p>
              </div>
              <Button
                variant="danger"
                className="h-8 px-3 text-xs"
                onClick={() =>
                  stellar.stopSharing(address, a.appId).then(
                    () => {
                      toast.success('Stopped', `${a.name} can no longer see your balance or payments.`)
                      apps.reload()
                    },
                    (e: Error) => toast.error('Not stopped', e.message),
                  )
                }
              >
                Stop
              </Button>
            </li>
          ))}
        </ul>
      </div>
    </Panel>
  )
}

function GuardiansPanel({ state, act }: { state: AccountState; act: Act }) {
  const cfg = state.recoveryConfig
  const [list, setList] = useState<string[]>(cfg?.guardians ?? [])
  const [add, setAdd] = useState('')
  const [threshold, setThreshold] = useState(cfg?.threshold ?? 2)
  const [hours, setHours] = useState(String(cfg ? Math.round(cfg.timelockSecs / 3600) : 48))
  const t = Math.min(threshold, list.length || 1)
  const klyro = useEmailGuardian()
  return (
    <Panel label="Guardians and recovery" aside={<Users className="size-3.5 text-dim" />}>
      <div className="space-y-4 p-5">
        {state.recovery && (
          <div className="rounded-xl border border-warn/40 bg-warn/10 p-4 text-sm">
            <p className="flex items-center gap-2 font-medium text-warn">
              <ShieldAlert className="size-4" /> A recovery is in progress
            </p>
            <p className="mt-1 text-xs text-dim">
              {state.recovery.approvals.length} approval(s).{' '}
              {state.recovery.executableAt ? `Can run after ${new Date(state.recovery.executableAt * 1000).toLocaleString()}.` : 'Threshold not met yet.'} If this wasn't you, cancel it now.
            </p>
            <Button variant="danger" className="mt-3" onClick={() => act({ type: 'cancel_recovery' }, { type: 'cancel_recovery' })}>
              Cancel recovery
            </Button>
          </div>
        )}
        <p className="text-sm text-dim">Trusted people on Klyro, or your other wallets. Enough of them together can move your Klyro account on Stellar to a new sign-in device, after a wait you can cancel. Any one can lock it in an emergency. Money on Sui follows if enough of them are Klyro wallets. Base, Monad, Injective, Bitcoin and Gno.land need the recovery code above. If you lose your fingerprint or face, start at {location.host}/recover-wallet.</p>
        <ul className="divide-y divide-line rounded-xl border border-line">
          {list.length === 0 && <li className="px-4 py-3 text-sm text-dim">No guardians yet. Add a person you trust or another wallet of yours below, so you can get back in if you lose this device.</li>}
          {list.map((g) => (
            <li key={g} className="flex items-center justify-between px-4 py-2.5">
              {g === klyro ? <span className="text-sm">Klyro, with a code sent to your email</span> : <CopyText value={g} display={short(g)} />}
              <button onClick={() => setList(list.filter((x) => x !== g))} className="text-faint hover:text-bad" aria-label="Remove">
                <Trash2 className="size-4" />
              </button>
            </li>
          ))}
        </ul>
        <div className="flex gap-2">
          <Field className="flex-1" label="Guardian address" placeholder="G…" value={add} onChange={(e) => setAdd(e.target.value)} />
          <Button className="mt-6" disabled={!isStellarAddress(add.trim()) || list.includes(add.trim()) || list.length >= 7} onClick={() => (setList([...list, add.trim()]), setAdd(''))}>
            Add
          </Button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={`Approvals needed (of ${list.length})`} inputMode="numeric" value={String(t)} onChange={(e) => setThreshold(Number(e.target.value.replace(/\D/g, '')) || 1)} />
          <Field label="Wait before recovery" inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value.replace(/\D/g, ''))} suffix="hours" />
        </div>
        <Button
          variant="primary"
          className="w-full"
          disabled={Number(hours) < 1 || Number(hours) > 720}
          onClick={() => saveGuardians(act, list, t, Number(hours) * 3600)}
        >
          Save guardians
        </Button>
      </div>
    </Panel>
  )
}

function UpgradePanel({ state, act }: { state: AccountState; act: Act }) {
  const cfg = useStellarConfig()
  const latest = cfg?.latestWasm
  const current = state.wasmHash
  const behind = !!latest && !!current && latest !== current
  const pending = state.pendingUpgrade ?? null
  // eslint-disable-next-line react-hooks/purity
  const ready = !!pending && pending.at * 1000 <= Date.now()
  return (
    <Panel label="Account version" aside={<Cpu className="size-3.5 text-dim" />}>
      <div className="space-y-3 p-5 text-sm">
        <dl className="space-y-1.5">
          <div className="flex justify-between gap-3">
            <dt className="text-dim">Running</dt>
            <dd className="font-mono text-xs">{current ? `${current.slice(0, 12)}…` : '…'}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-dim">Latest from Klyro</dt>
            <dd className="font-mono text-xs">{latest ? `${latest.slice(0, 12)}…` : '…'}</dd>
          </div>
        </dl>
        {pending ? (
          <>
            <p className="text-dim">
              {ready ? 'The announced upgrade can be installed now.' : `An upgrade was announced. It can be installed ${new Date(pending.at * 1000).toLocaleString()}.`} Until you install it, you or a guardian can cancel it.
            </p>
            <div className="flex gap-2">
              {ready && (
                <Button variant="primary" className="flex-1" onClick={() => act({ type: 'upgrade', wasmHash: pending.wasmHash })}>
                  <ArrowUpCircle className="size-4" /> Install upgrade
                </Button>
              )}
              <Button className="flex-1" onClick={() => act({ type: 'cancel_upgrade' })}>
                Cancel upgrade
              </Button>
            </div>
          </>
        ) : behind ? (
          <>
            <p className="text-dim">A newer account version is available. It is announced first and installed 24 hours later, so a mistaken or stolen approval can be cancelled. Your sign-in devices, settings and funds stay, and only you can approve it.</p>
            <Button variant="primary" className="w-full" onClick={() => act({ type: 'propose_upgrade', wasmHash: latest! })}>
              <ArrowUpCircle className="size-4" /> Announce upgrade
            </Button>
          </>
        ) : (
          <p className="flex items-center gap-2 text-mint">
            <ShieldCheck className="size-4" /> {current ? 'Up to date' : 'Checking…'}
          </p>
        )}
      </div>
    </Panel>
  )
}

const KIND_LABEL: Record<string, string> = { sign_in: 'Sign-ins', device: 'Devices', transfer: 'Transfers', policy: 'Settings', lock: 'Lock', session: 'Sessions', recovery: 'Recovery', kyc: 'Verification', approval: 'Approvals', account: 'Account' }

export function Timeline() {
  const [kind, setKind] = useState<string>('')
  const tl = usePrivate((a) => stellar.timeline(a, kind || undefined), [kind])
  return (
    <Panel label="Security timeline" aside={<Activity className="size-3.5 text-dim" />} className="lg:col-span-2">
      {tl.needsSignIn ? (
        <SignInPrompt onSignIn={tl.signIn} what="your security timeline" />
      ) : (
        <div className="p-5">
          <div className="mb-4 flex flex-wrap gap-1.5">
            {['', ...Object.keys(KIND_LABEL)].map((k) => (
              <button key={k} onClick={() => setKind(k)} className={cx('rounded-full border px-3 py-1 text-xs', kind === k ? 'border-acid bg-acid/15 text-acid-ink' : 'border-line text-dim hover:text-fg')}>
                {k ? KIND_LABEL[k] : 'All'}
              </button>
            ))}
          </div>
          {!tl.data ? (
            <SkeletonLines lines={5} />
          ) : tl.data.items.length === 0 ? (
            <Empty icon={<Activity className="size-5" />} title="Nothing yet" />
          ) : (
            <ol className="relative space-y-3 border-l border-line pl-5">
              {tl.data.items.map((e: TimelineItem) => (
                <li key={e.id} className="relative">
                  <span className={cx('absolute top-1.5 -left-[25px] size-2.5 rounded-full ring-4 ring-[var(--k-panel)]', e.status === 'failed' ? 'bg-bad' : e.kind === 'lock' ? 'bg-warn' : 'bg-mint')} />
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <p className={cx('text-sm', e.status === 'failed' && 'text-bad')}>{e.title}</p>
                    <span className="text-xs text-faint">{new Date(e.at).toLocaleString()}</span>
                  </div>
                  <p className="text-xs text-dim">
                    {KIND_LABEL[e.kind] ?? e.kind}
                    {e.explorer && (
                      <>
                        {', '}
                        <a href={e.explorer} target="_blank" rel="noreferrer" className="hover:text-acid-ink">
                          transaction
                        </a>
                      </>
                    )}
                    {typeof (e.detail as { error?: string } | null)?.error === 'string' && <>, {(e.detail as { error: string }).error}</>}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </Panel>
  )
}

/**
 * A wallet PIN for this computer, which has no fingerprint or face sign-in of its own: an allowance (one token, a cap,
 * an expiry) the phone approves once, spent here with a PIN. Only shown on such computers.
 */
function WalletPinPanel({ act }: { act: Act }) {
  const money = useMoney()
  const address = myAddress()
  const [show, setShow] = useState(false)
  const [w, setW] = useState(() => walletPin(address))
  const [left, setLeft] = useState<number | 'missing' | null>(null)
  const [asset, setAsset] = useState<'USDC' | 'XLM'>('USDC')
  const [limit, setLimit] = useState('50')
  const [days, setDays] = useState<7 | 30>(30)
  const [pin, setPin] = useState('')
  const [pin2, setPin2] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    capabilities().then((c) => setShow(!c.webauthn || !c.platform), () => {})
  }, [])
  useEffect(() => {
    if (!w || !address) return setLeft(null)
    let live = true
    ;(async () => {
      // A new allowance can take a few seconds to show on the network: ask again before concluding.
      for (let i = 0; i < 5 && live; i++) {
        const st = await sessionState(address, w.sessionKey).catch(() => null)
        if (st) return live && setLeft(Number(st.limit) - Number(st.spent)) // whole tokens
        await new Promise((r) => setTimeout(r, 2000))
      }
      if (live) setLeft('missing') // never forget the PIN silently: say so, and let the person remove it
    })()
    return () => {
      live = false
    }
  }, [w, address])
  if (!show || !address) return null

  const problem = pin ? pinProblem(pin) : null
  const ready = !problem && pin.length === WALLET_PIN_DIGITS && pin === pin2 && Number(limit) > 0
  const set = async () => {
    setBusy(true)
    try {
      const key = newStellarSessionKey()
      const expiresAt = sessionEnd(days * 86_400)
      // Approved on the phone (this computer has no fingerprint or face sign-in); only then is the PIN saved here.
      const a: StellarAction = { type: 'create_session', sessionKey: key.publicKey, asset, limit, expiresAt, recipient: null, label: 'Wallet PIN (computer)' }
      const sn = starknetSessionAction(a, secretBytes(key.secret))
      const r = await act(a, sn ?? undefined)
      if (!r) return
      await saveWalletPin(address, pin, { sessionKey: key.publicKey, starkKey: sn?.type === 'create_session' ? sn.sessionKey : undefined, secret: key.secret, asset, limit, expiresAt })
      setW(walletPin(address))
      setPin('')
      setPin2('')
      toast.success('Wallet PIN set', `Pay up to ${limit} ${asset} from this computer with your PIN.`)
    } catch (e) {
      toast.error('Could not set the wallet PIN', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const remove = async () => {
    if (!w) return
    if (left === 'missing') {
      forgetWalletPin(address)
      return setW(null)
    }
    const r = await act({ type: 'revoke_session', sessionKey: w.sessionKey }, w.starkKey ? { type: 'revoke_session', sessionKey: w.starkKey } : undefined)
    if (r) {
      forgetWalletPin(address)
      setW(null)
      toast.success('Wallet PIN removed', 'This computer can no longer pay without your phone.')
    }
  }
  return (
    <div id="wallet-pin" className="lg:col-span-2">
      <Panel label="Wallet PIN for this computer" aside={<KeyRound className="size-3.5 text-dim" />}>
        {w ? (
          <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-sm">
              {left === 'missing' ? (
                <>
                  <p className="font-medium">Allowance not found on your wallet</p>
                  <p className="text-dim">It may have been removed from another device. Remove the PIN here and set it again.</p>
                </>
              ) : (
                <>
                  <p className="font-medium">
                    {left === null ? '…' : money(left.toFixed(2).replace(/\.?0+$/, ''), w.asset)} of {money(w.limit, w.asset)} left
                  </p>
                  <p className="text-dim">Pays from this computer with your PIN until {new Date(w.expiresAt * 1000).toLocaleDateString()}. Bigger payments go to your phone.</p>
                </>
              )}
            </div>
            <Button variant="danger" onClick={remove}>
              Remove wallet PIN
            </Button>
          </div>
        ) : (
          <div className="grid lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
            {/* How it works, and what this allowance means */}
            <div className="space-y-5 border-b border-line bg-raise/40 p-5 sm:p-6 lg:border-r lg:border-b-0">
              <p className="text-sm text-dim">This computer has no fingerprint or face sign-in, so every payment goes to your phone. A wallet PIN lets you pay small amounts right here.</p>
              <ol className="space-y-3 text-sm">
                {[
                  ['Choose an allowance', 'A token, a cap and how long it lasts.'],
                  ['Approve it once on your phone', 'Your wallet records the cap itself.'],
                  ['Pay here with your PIN', 'Anything above the cap still goes to your phone.'],
                ].map(([t, d], i) => (
                  <li key={t} className="flex gap-3">
                    <span className="grid size-6 shrink-0 place-items-center rounded-full bg-fg text-xs font-semibold text-ink">{i + 1}</span>
                    <span>
                      <span className="block font-medium">{t}</span>
                      <span className="text-dim">{d}</span>
                    </span>
                  </li>
                ))}
              </ol>
              <div className="rounded-2xl border border-line bg-panel p-4">
                <p className="micro">This computer could spend</p>
                <p className="mt-1 font-display text-3xl font-semibold tabular-nums">
                  {Number(limit) > 0 ? Number(limit).toLocaleString() : '0'} <span className="text-lg text-dim">{asset}</span>
                </p>
                <p className="mt-1 text-xs text-dim">until {new Date(Date.now() + days * 86_400_000).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}, then it stops by itself.</p>
              </div>
            </div>

            {/* The form */}
            <div className="space-y-5 p-5 sm:p-6">
              <div className="space-y-3">
                <p className="text-sm font-medium">Allowance</p>
                <div className="flex flex-wrap items-center gap-3">
                  <Segmented value={asset} onChange={setAsset} options={[{ value: 'USDC', label: 'USDC', icon: <TokenLogo symbol="USDC" className="size-4" /> }, { value: 'XLM', label: 'XLM', icon: <TokenLogo symbol="XLM" className="size-4" /> }]} />
                  <Segmented value={days} onChange={setDays} options={[{ value: 7, label: '7 days' }, { value: 30, label: '30 days' }]} />
                </div>
                <AmountField label="Up to" asset={asset} value={limit} onChange={setLimit} />
                <div className="flex flex-wrap gap-2">
                  {(asset === 'USDC' ? ['10', '25', '50', '100'] : ['50', '100', '250', '500']).map((v) => (
                    <button key={v} type="button" onClick={() => setLimit(v)} className={cx('h-8 rounded-full border px-3 text-xs font-medium transition-colors', limit === v ? 'border-acid-ink bg-acid/15 text-fg' : 'border-line text-dim hover:border-line-strong hover:text-fg')}>
                      {money(v, asset)}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-3 border-t border-line pt-5">
                <p className="text-sm font-medium">Your PIN</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <PinField label={`New PIN (${WALLET_PIN_DIGITS} digits)`} digits={WALLET_PIN_DIGITS} value={pin} onChange={setPin} />
                  <PinField label="Confirm PIN" digits={WALLET_PIN_DIGITS} value={pin2} onChange={setPin2} />
                </div>
                <ErrorToast message={problem} title="Choose another PIN" settle={600} />
                <ErrorToast message={pin2.length === WALLET_PIN_DIGITS && pin !== pin2 && "The PINs don't match."} title="Check your PIN" settle={600} />
                <p className="text-xs text-dim">Only this computer knows the PIN. If you forget it, remove it here and set a new one.</p>
              </div>
              <Button variant="primary" className="h-12 w-full text-base" disabled={!ready || busy} onClick={set}>
                {busy ? (
                  <>
                    <Smartphone className="size-4" /> Approve on your phone…
                  </>
                ) : (
                  'Set wallet PIN'
                )}
              </Button>
            </div>
          </div>
        )}
      </Panel>
    </div>
  )
}

const PER_PAY = [2_000, 5_000, 10_000]
const TOTAL = [20_000, 50_000, 100_000]

/** Tap to pay: small payments from this device skip the passkey, inside an allowance the wallet enforces. */
function TapToPayPanel({ act }: { act: Act }) {
  const address = myAddress()
  const rate = useNgnRate()
  const [t, setT] = useState(() => tapToPay(address))
  const [left, setLeft] = useState<number | 'missing' | null>(null)
  const [per, setPer] = useState(5_000)
  const [total, setTotal] = useState(20_000)
  const [days, setDays] = useState<7 | 30>(30)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!t || !address) return setLeft(null)
    let live = true
    ;(async () => {
      for (let i = 0; i < 5 && live; i++) {
        const st = await sessionState(address, t.sessionKey).catch(() => null)
        if (st) return live && setLeft(Number(st.limit) - Number(st.spent))
        await new Promise((r) => setTimeout(r, 2000))
      }
      if (live) setLeft('missing')
    })()
    return () => {
      live = false
    }
  }, [t, address])
  if (!address) return null
  const usdc = (ngn: number) => (rate ? (Math.floor((ngn / rate) * 100) / 100).toFixed(2) : '')
  const ngn = (u: string | number) => (rate ? `₦${Math.round(Number(u) * rate).toLocaleString()}` : `${u} USDC`)

  const turnOn = async () => {
    if (!rate) return
    setBusy(true)
    try {
      const key = newStellarSessionKey()
      const expiresAt = sessionEnd(days * 86_400)
      const limit = usdc(total)
      const a: StellarAction = { type: 'create_session', sessionKey: key.publicKey, asset: 'USDC', limit, expiresAt, recipient: null, label: 'Tap to pay (this device)' }
      const sn = starknetSessionAction(a, secretBytes(key.secret))
      const r = await act(a, sn ?? undefined)
      if (!r) return
      await saveTapToPay(address, { sessionKey: key.publicKey, starkKey: sn?.type === 'create_session' ? sn.sessionKey : undefined, secret: key.secret, asset: 'USDC', limit, perPay: usdc(per), expiresAt })
      setT(tapToPay(address))
      toast.success('Tap to pay is on', `Payments up to ₦${per.toLocaleString()} go without your fingerprint or face.`)
    } catch (e) {
      toast.error('Could not turn on tap to pay', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const turnOff = async () => {
    if (!t) return
    if (left !== 'missing') {
      const r = await act({ type: 'revoke_session', sessionKey: t.sessionKey }, t.starkKey ? { type: 'revoke_session', sessionKey: t.starkKey } : undefined)
      if (!r) return
    }
    await forgetTapToPay(address)
    setT(null)
    toast.success('Tap to pay is off', 'Every payment asks for your fingerprint or face again.')
  }
  const chips = <V extends number>(opts: V[], v: V, set: (x: V) => void) => (
    <div className="flex flex-wrap gap-1.5">
      {opts.map((o) => (
        <button key={o} type="button" onClick={() => set(o)} aria-pressed={v === o} className={cx('h-9 rounded-full border px-3.5 text-sm transition-colors', v === o ? 'border-acid-ink bg-acid/15 font-medium' : 'border-line text-dim hover:text-fg')}>
          ₦{o.toLocaleString()}
        </button>
      ))}
    </div>
  )

  return (
    <div id="tap-to-pay" className="lg:col-span-2">
      <Panel label="Tap to pay" aside={<Zap className="size-3.5 text-dim" />}>
        {t ? (
          <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-sm">
              {left === 'missing' ? (
                <>
                  <p className="font-medium">Allowance not found on your wallet</p>
                  <p className="text-dim">It may have been removed from another device. Turn tap to pay off here and on again.</p>
                </>
              ) : (
                <>
                  <p className="font-medium">
                    On, payments up to {ngn(t.perPay)} skip the fingerprint or face sign-in, {left === null ? '…' : ngn(left)} of {ngn(t.limit)} left
                  </p>
                  <p className="text-dim">Until {new Date(t.expiresAt * 1000).toLocaleDateString()}. Bigger payments, and anything after the allowance is used, ask for your fingerprint or face. You still get 5 seconds to undo.</p>
                </>
              )}
            </div>
            <Button variant="danger" onClick={turnOff}>
              Turn off
            </Button>
          </div>
        ) : (
          <div className="space-y-4 p-5">
            <p className="text-sm text-dim">
              Pay small amounts in USDC with one tap, no Face ID or fingerprint. Your fingerprint or face approves an allowance once; your wallet refuses anything beyond it, and the key that spends it can't be copied off this device.
            </p>
            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <span className="micro mb-1.5 block">Each payment up to</span>
                {chips(PER_PAY, per, setPer)}
              </div>
              <div>
                <span className="micro mb-1.5 block">In total</span>
                {chips(TOTAL, total, setTotal)}
              </div>
              <div>
                <span className="micro mb-1.5 block">Lasts</span>
                <Segmented value={days} onChange={setDays} options={[{ value: 7, label: '7 days' }, { value: 30, label: '30 days' }]} />
              </div>
            </div>
            {per > total && <p className="text-xs text-warn">The total is smaller than one payment.</p>}
            <Button variant="primary" disabled={busy || !rate || per > total} onClick={turnOn}>
              <Zap className="size-4" /> {busy ? <Busy>Confirm with your fingerprint or face…</Busy> : rate ? `Turn on (≈ ${usdc(total)} USDC allowance)` : 'Loading the naira rate…'}
            </Button>
          </div>
        )}
      </Panel>
    </div>
  )
}

/**
 * When a session should end, at most 30 days out. The network's clock runs a little behind this
 * one and the contract refuses anything past 30 days by its own clock, so stay an hour inside it.
 */
function sessionEnd(secs: number) {
  return Math.floor(Date.now() / 1000) + Math.min(secs, 30 * 86_400 - 3600)
}

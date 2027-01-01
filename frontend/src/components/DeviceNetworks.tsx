/** Security, Devices: whether every device can use the wallet on each network, and what to do where one can't yet. */
import { useState } from 'react'
import { Check, Globe } from 'lucide-react'
import { coverPasskey, opens, passkeyVaults, sameKey } from '../lib/backupPasskey'
import { btcDevice } from '../lib/btc'
import { evmDevices, type OwnersPrepared } from '../lib/recoveryCode'
import { btc, evmWallet, gnoWallet, myAddress, signSuiTransfer, sui, type Device, type EvmNetwork } from '../lib/stellar'
import { useStore } from '../lib/store'
import { reasonOf } from './RecoveryCode'
import { GasTopUp } from './GasTopUp'
import { Busy, Spin } from './Spin'
import { SignInPrompt, usePrivate } from './StellarGate'
import { toast } from './Toast'
import { NetworkLogo } from './TokenLogo'
import { Button, Panel, SkeletonLines } from './ui'

async function load(wallet: string) {
  const [cfg, coin, gno, vaults, onSui] = await Promise.all([evmWallet.config(), btc.get(wallet).catch(() => null), gnoWallet.get(wallet).catch(() => null), passkeyVaults(wallet), sui.config().then((c) => (c.enabled ? sui.home(wallet, true).catch(() => 'unread' as const) : null))])
  const networks = cfg.enabled ? (cfg.networks ?? []) : []
  return { networks, evm: networks.length ? await evmWallet.home(wallet) : null, btc: coin?.address ?? null, gno: gno?.address ?? null, vaults, sui: onSui }
}

function Row({ network, name, note, ok, children }: { network: string; name: string; note: string; ok?: boolean; children?: React.ReactNode }) {
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <NetworkLogo network={network} className="size-7" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{name}</span>
        <span className="block text-xs text-dim">{note}</span>
      </span>
      {ok ? <Check className="size-4 shrink-0 text-mint" aria-label="Ready" /> : children}
    </li>
  )
}

export function DeviceNetworksPanel({ devices }: { devices: Device[] }) {
  // Read again when the devices change, here or on another phone.
  const home = usePrivate(load, [devices.map((d) => d.publicKey).join()])
  const wallet = myAddress()!
  const me = useStore((s) => s.account?.passkey)
  const [review, setReview] = useState<{ p: OwnersPrepared; net: EvmNetwork } | null>(null)
  const [keeping, setKeeping] = useState<Awaited<ReturnType<typeof sui.keep>> | null>(null)
  const [busy, setBusy] = useState('')
  const [step, setStep] = useState('')
  const d = home.data
  const run = async (what: string, f: () => Promise<unknown>) => {
    setBusy(what)
    try {
      await f()
    } catch (e) {
      toast.error('Not done', reasonOf(e))
    } finally {
      setBusy('')
      setStep('')
    }
  }

  const all = devices.length > 1 ? `All ${devices.length} devices` : 'Only this device'

  const body = () => {
    if (home.needsSignIn) return <SignInPrompt onSignIn={home.signIn} what="your devices on each network" />
    if (!d) return <div className="p-5">{home.error ? <p className="text-sm text-bad">{home.error}</p> : <SkeletonLines lines={4} />}</div>
    if (review) {
      const { p, net } = review
      return (
        <div className="space-y-4 p-5 text-sm">
          <p className="flex items-center gap-2 font-medium"><NetworkLogo network={net.name} className="size-6" /> {p.preview.title}</p>
          <p className="text-dim">{p.preview.summary}</p>
          {p.preview.risks.map((r) => <p key={r.code} role="alert" className="text-bad">{r.title}. {r.explain}</p>)}
          {p.preview.gas?.short && <GasTopUp network={net} gas={p.preview.gas} onArrived={() => run('again', async () => setReview({ p: await evmDevices.prepare(wallet, net.id), net }))} />}
          <Button variant="primary" className="w-full" disabled={p.blocked || !!busy} onClick={() => run('confirm', async () => {
            await evmDevices.confirm(p, net, wallet, d.evm!.address)
            toast.success(`${net.name} is up to date`)
            setReview(null)
            home.reload()
          })}>
            {busy ? <><Spin className="size-4" /> Working…</> : 'Confirm'}
          </Button>
          <Button className="w-full" disabled={!!busy} onClick={() => setReview(null)}>Cancel</Button>
        </div>
      )
    }
    if (keeping) {
      const p = keeping
      return (
        <div className="space-y-4 p-5 text-sm">
          <p className="flex items-center gap-2 font-medium"><NetworkLogo network="Sui" className="size-6" /> {p.preview.title}</p>
          <p className="text-dim">{p.preview.summary}</p>
          {p.preview.risks.map((r) => <p key={r.code} role="alert" className="text-bad">{r.title}. {r.explain}</p>)}
          <Button variant="primary" className="w-full" disabled={p.blocked || !!busy} onClick={() => run('confirm', async () => {
            const s = await signSuiTransfer(p)
            await sui.submit(p.id!, s.publicKey, s.assertion)
            // The first of two steps leads straight to the second.
            const next = p.signer ? null : await sui.keep(wallet, me!.publicKey)
            setKeeping(next && !next.done ? next : null)
            if (p.signer) toast.success('Sui is up to date', 'Your address there stayed the same.')
            home.reload()
          })}>
            {busy ? <><Spin className="size-4" /> Working…</> : 'Confirm'}
          </Button>
          <Button className="w-full" disabled={!!busy} onClick={() => (setKeeping(null), home.reload())}>Cancel</Button>
        </div>
      )
    }
    const others = devices.filter((x) => !me || !sameKey(x.publicKey, me.publicKey))
    const coins = [d.btc && ('btc' as const), d.gno && ('gno' as const)].filter((x): x is 'btc' | 'gno' => !!x)
    const names = coins.map((c) => (c === 'btc' ? 'Bitcoin' : 'Gno.land')).join(' and ')
    const uncovered = others.filter((x) => x.credentialId && coins.some((c) => opens(d.vaults, x.publicKey, c) !== true))
    const iOpen = me ? coins.some((c) => opens(d.vaults, me.publicKey, c) !== false) : false
    return (
      <div className="space-y-4 p-5">
        <ul className="divide-y divide-line rounded-xl border border-line">
          <Row network="Stellar" name="Stellar" note={all} ok />
          {d.sui === 'unread' ? (
            <Row network="Sui" name="Sui" note="Could not be read right now." />
          ) : d.sui?.keep ? (
            <Row network="Sui" name="Sui" note={d.sui.keep.steps === 1 ? 'Your devices changed. A revoked one may still work here until you update it.' : 'Your devices changed. Keep the address you have, with two approvals.'}>
              <Button className="h-9 px-3 text-xs" disabled={!!busy || !me} onClick={() => run('sui', async () => {
                const p = await sui.keep(wallet, me!.publicKey)
                if (p.done) return home.reload()
                setKeeping(p)
              })}>{busy === 'sui' ? <Busy>Wait…</Busy> : 'Update'}</Button>
            </Row>
          ) : d.sui ? (
            <Row network="Sui" name="Sui" note={all} ok />
          ) : null}
          {d.networks.map((net) => {
            const at = d.evm?.networks.find((n) => n.id === net.id)
            const empty = !Object.values(at?.balances ?? {}).some((v) => Number(v) > 0)
            if (!at || at.error) return <Row key={net.id} network={net.name} name={net.name} note="Could not be read right now." />
            if (at.inSync) return <Row key={net.id} network={net.name} name={net.name} note={all} ok />
            // A fee is needed, and an account that was never used holds nothing to lose.
            if (empty) return <Row key={net.id} network={net.name} name={net.name} note={at.deployed ? 'Devices not up to date, and nothing there to pay the fee' : 'No money there yet. Come back when there is.'} />
            return (
              <Row key={net.id} network={net.name} name={net.name} note={at.deployed ? 'Your devices changed and are not up to date here' : 'Only your first device can use it'}>
                <Button className="h-9 px-3 text-xs" disabled={!!busy} onClick={() => run(net.id, async () => {
                  const p = await evmDevices.prepare(wallet, net.id)
                  if (p.done) return home.reload()
                  setReview({ p, net })
                })}>{busy === net.id ? <Busy>Wait…</Busy> : 'Update'}</Button>
              </Row>
            )
          })}
          {coins.map((c) => {
            const left = uncovered.filter((x) => opens(d.vaults, x.publicKey, c) !== true).length
            return <Row key={c} network={c === 'btc' ? 'Bitcoin' : 'Gno'} name={c === 'btc' ? 'Bitcoin' : 'Gno.land'} note={left ? 'Not every device can open it' : all} ok={!left} />
          })}
        </ul>
        {uncovered.length > 0 && (
          <div className="space-y-3 rounded-xl border border-line p-4 text-sm">
            <p>{names} keys live on the phone that made them. Give another device a locked copy, and that device can send from the same address.</p>
            {!btcDevice().ok ? (
              <p className="text-dim">Open this page on that phone to do it.</p>
            ) : !iOpen ? (
              <p className="text-dim">This device cannot open them itself. Do this on the phone that made them.</p>
            ) : (
              uncovered.map((x) => (
                <Button key={x.publicKey} className="w-full" disabled={!!busy || !me} onClick={() => run(x.publicKey, async () => {
                  await coverPasskey(wallet, me!, { publicKey: x.publicKey, credentialId: x.credentialId!, label: x.label }, { btc: d.btc, gno: d.gno }, setStep)
                  toast.success(`${x.label} can open ${names}`)
                  home.reload()
                })}>
                  {busy === x.publicKey ? <><Spin className="size-4" /> {step || 'Working…'}</> : `Add ${x.label}`}
                </Button>
              ))
            )}
            <p className="text-xs text-dim">Keep that device next to you: it has to confirm too. A device you give a copy to can always open {names}, even after you revoke it. If you lose one, move that money to a new address.</p>
          </div>
        )}
      </div>
    )
  }
  // One device needs nothing, unless one that was revoked is still on a network.
  const suiStale = !!d?.sui && d.sui !== 'unread' && !!d.sui.keep
  if (devices.length < 2 && !review && !keeping && !suiStale && !d?.evm?.networks.some((n) => n.inSync === false)) return null
  return <Panel label="Your devices on each network" aside={<Globe className="size-3.5 text-dim" />}>{body()}</Panel>
}

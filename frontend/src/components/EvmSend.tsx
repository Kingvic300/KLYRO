import { FromChips, TheyReceive } from './SendCard'
import { AmountPad, Approx, useMoney } from './Money'
import { bridgeWait } from '../lib/wait'
import { maxSpend } from '../lib/max'
/**
 * Sending from the wallet's smart wallet on Ethereum, Base and Monad: the server prepares and pays the
 * gas, this device checks the transaction and its passkey signs. One address on all three.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button, CopyText, Field, Panel, Segmented, SkeletonPanel } from './ui'
import { Select } from './Select'
import { SignInPrompt, usePrivate } from './StellarGate'
import { SuccessScreen } from './SuccessScreen'
import { toast } from './Toast'
import { useStore } from '../lib/store'
import { bridge, evmWallet, sendEvm, short, type EvmAsset, type EvmNetwork, type EvmOrigin, type EvmPrepared } from '../lib/stellar'
import { Spin } from './Spin'
import { BRIDGE_CHAIN } from './PayFrom'
import { bareName, ids, isTypedId } from '../lib/ids'
import { injectiveAddress } from '../lib/injective'

type BridgeQuote = Awaited<ReturnType<typeof bridge.quote>>

/** `fallback`: shown where this server has EVM sending switched off. */
export function EvmAccount({ fallback }: { fallback: ReactNode }) {
  const [networks, setNetworks] = useState<EvmNetwork[] | null>(null)
  useEffect(() => {
    evmWallet.config().then((c) => setNetworks(c.enabled ? (c.networks ?? []) : []), () => setNetworks([]))
  }, [])
  if (!networks) return <SkeletonPanel rows={2} />
  if (!networks.length) return fallback
  return <Send networks={networks} />
}

function Send({ networks }: { networks: EvmNetwork[] }) {
  const rec = useStore((s) => s.account?.passkey ?? s.stellarPasskey)
  const wallet = useStore((s) => s.stellar!.address)
  const home = usePrivate((a) => evmWallet.home(a))
  const [netId, setNetId] = useState(networks[0]!.id)
  const [asset, setAsset] = useState<EvmAsset>('USDC')
  // Until the person picks a network themselves, start on the one that holds the money.
  const [picked, setPicked] = useState(false)
  // What was typed: an address, or a Klyro ID, which is looked up for the network being sent on.
  const [typed, setTo] = useState('')
  const [who, setWho] = useState<{ key: string; id: string; address: string } | null>(null)
  const [whoError, setWhoError] = useState('')
  const [amount, setAmount] = useState('')
  const money = useMoney('ETH', 'MON', 'INJ')
  const names = networks.map((n) => n.name).join(', ').replace(/, ([^,]*)$/, ' and $1')
  const [review, setReview] = useState<EvmPrepared | null>(null)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState<{ amount: string; symbol: string; to: string; network: string; explorer: string; bridged?: string } | null>(null)
  // Sending to another network: the same USDC send, to a bridge's deposit address, so it arrives on the other network.
  const [opts, setOpts] = useState<Awaited<ReturnType<typeof bridge.options>> | null>(null)
  const [mode, setMode] = useState<'same' | 'stellar' | 'other'>('same')
  const [destAsset, setDestAsset] = useState('')
  const [quote, setQuote] = useState<BridgeQuote | null>(null)
  useEffect(() => {
    bridge.options().then(setOpts, () => setOpts(null))
  }, [])
  const net = networks.find((n) => n.id === netId)!
  const symbol = asset === 'native' ? net.native : 'USDC'
  const balance = home.data?.networks.find((n) => n.id === netId)?.balances?.[symbol]
  const canBridge = asset === 'USDC' && !!opts?.evmOrigins?.some((o) => o.chain === netId && o.assets.includes('USDC'))
  const canStellar = asset === 'USDC' && !!net.toStellar
  const stellarMode = mode === 'stellar' && canStellar
  const other = mode === 'other' && canBridge && !stellarMode
  const shownMode = stellarMode ? 'stellar' : other ? 'other' : 'same'
  const dests = useMemo(() => (opts?.destinations ?? []).filter((d) => d.symbol === 'USDC' && d.chain !== (BRIDGE_CHAIN[netId] ?? netId)), [opts, netId])
  const dest = dests.find((d) => d.assetId === destAsset)
  const byId = !stellarMode && !other && isTypedId(typed)
  const key = `${netId}:${bareName(typed)}`
  // inj1… is another spelling of a 0x address: what is checked and sent to is the 0x form.
  const to = byId ? (who?.key === key ? who.address : '') : !stellarMode && !other && netId === 'injective' ? (injectiveAddress(typed) ?? typed) : typed
  useEffect(() => {
    setWhoError('')
    if (!byId) return
    let live = true
    const t = setTimeout(() => ids.resolve(wallet, typed, netId).then((r) => live && setWho({ key, id: r.id, address: r.address }), (e: Error) => live && setWhoError(e.message)), 400)
    return () => {
      live = false
      clearTimeout(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [byId, key, wallet])
  const valid = stellarMode ? true : other ? !!dest && to.trim().length > 10 : /^0x[0-9a-fA-F]{40}$/.test(to.trim())
  const held = (id: string, sym: string) => Number(home.data?.networks.find((n) => n.id === id)?.balances?.[sym] ?? 0)
  useEffect(() => {
    if (picked || !home.data) return
    const sym = asset === 'native' ? null : 'USDC'
    if (!sym) return
    const best = [...networks].sort((a, b) => held(b.id, sym) - held(a.id, sym))[0]
    if (best && held(best.id, sym) > held(netId, sym)) setNetId(best.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [home.data, picked, asset])
  const have = Number(balance ?? 0)
  const want = Number(amount) || 0
  // Once an amount is typed, move to a network that can pay all of it (unless the person chose one themselves).
  const [autoNote, setAutoNote] = useState('')
  useEffect(() => {
    if (picked || !home.data || asset !== 'USDC' || !(want > 0) || held(netId, 'USDC') >= want) return
    const fits = networks.filter((n) => held(n.id, 'USDC') >= want).sort((a, b) => held(b.id, 'USDC') - held(a.id, 'USDC'))[0]
    if (fits) {
      setNetId(fits.id)
      setAutoNote(`Paying from ${fits.name}, where you have enough.`)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want, home.data, picked, asset])
  const lacking = balance !== undefined && want > have
  // The fee comes out of what you hold in the same token, so the whole balance can't be sent.
  const most = Number(maxSpend(String(have), symbol, netId))
  const keepsFee = balance !== undefined && want > most && want <= have
  // Where else the same coin is, so a shortfall says what to do instead of just failing.
  const total = networks.reduce((n, x) => n + held(x.id, symbol), 0)
  const splitAcross = asset === 'USDC' && want > 0 && total >= want && !networks.some((n) => held(n.id, symbol) >= want)
  const elsewhere = networks.filter((n) => n.id !== netId && held(n.id, symbol) > 0).map((n) => `${held(n.id, symbol)} ${symbol} on ${n.name}`)
  // Anything edited makes the review stale.
  const edit = <T,>(set: (v: T) => void) => (v: T) => (set(v), setReview(null), setQuote(null))

  async function prepare() {
    if (!rec) return
    setBusy(true)
    try {
      if (stellarMode) {
        // USDC to this wallet's own Stellar account, burned through Circle. The server may not pick another account.
        setReview(await evmWallet.prepare({ wallet, publicKey: rec.publicKey, network: netId, asset: 'USDC', amount, burn: { recipient: wallet } }))
      } else if (other) {
        // Ask for the bridge's quote, check what came back is what this wallet should pay, then prepare that payment.
        const q = await bridge.quote(wallet, { from: netId as EvmOrigin, asset: 'USDC', amount, destAsset, recipient: to.trim() })
        const pay = q.pay
        const mine = home.data?.address.toLowerCase()
        if (!pay || pay.chain !== netId || pay.asset !== 'USDC' || Number(pay.amount) !== Number(amount) || !mine || pay.from.toLowerCase() !== mine || !/^0x[0-9a-fA-F]{40}$/.test(pay.to))
          throw new Error('The bridge quote did not match this wallet. Nothing was sent.')
        setReview(await evmWallet.prepare({ wallet, publicKey: rec.publicKey, network: netId, to: pay.to, asset, amount }))
        setQuote(q)
      } else setReview(await evmWallet.prepare({ wallet, publicKey: rec.publicKey, network: netId, to: to.trim(), asset, amount }))
    } catch (e) {
      toast.error('Cannot send', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function confirm() {
    setBusy(true)
    try {
      const pay = other ? quote?.pay : undefined
      if (other && !pay) throw new Error('The quote is missing. Review it again.')
      const r = await sendEvm(review!, stellarMode ? { network: net, asset: 'USDC', amount, burn: true } : { network: net, to: pay ? pay.to : to.trim(), asset, amount })
      // Tell the bridge which transaction paid it; it also watches the chain itself, so a miss here is harmless.
      if (pay && quote) await bridge.deposit(wallet, quote.order.id, r.hash).catch(() => null)
      setSent({ amount, symbol, to: stellarMode ? wallet : to.trim(), network: net.name, explorer: r.explorer, bridged: stellarMode ? 'your Stellar account' : pay && dest ? dest.chainName : undefined })
      setReview(null)
      setQuote(null)
      setTo('')
      setAmount('')
      home.reload()
    } catch (e) {
      toast.error('Not sent', (e as Error).message)
      setReview(null)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel className="lg:col-span-3" label={names}>
      {sent && <SuccessScreen verb="Sent" big={money(sent.amount, sent.symbol)} sub={sent.bridged ? `from ${sent.network} to ${sent.bridged}` : `on ${sent.network}`} chip={{ label: 'To', name: short(sent.to), seed: sent.to }} footer={sent.bridged ? `On its way to ${sent.bridged}. It can take a few minutes.` : 'Confirmed on chain'} onDone={() => setSent(null)} />}
      {home.needsSignIn ? (
        <SignInPrompt onSignIn={home.signIn} what={`your ${names} wallet`} />
      ) : (
        <div className="space-y-4 p-5 text-sm">
          {home.data && <CopyText value={home.data.address} />}
          {home.error && <p className="text-bad">{home.error}</p>}
          <FromChips
            value={`${netId}:${asset}`}
            onChange={(k) => {
              const [n, a] = k.split(':') as [string, EvmAsset]
              setPicked(true)
              edit(setNetId)(n)
              edit(setAsset)(a)
            }}
            coins={networks.flatMap((n) => (['USDC', 'native'] as const).map((a) => ({ key: `${n.id}:${a}`, symbol: a === 'native' ? n.native : 'USDC', network: n.name, balance: home.data?.networks.find((x) => x.id === n.id)?.balances?.[a === 'native' ? n.native : 'USDC'] })))}
          />
          <AmountPad asset={symbol} value={amount} onChange={edit(setAmount)} have={balance === undefined ? null : have} most={maxSpend(String(have), symbol, netId)} />
          {keepsFee && <p className="text-xs text-warn">Keep a little {symbol} for the network fee: send at most {money(most, symbol)}.</p>}
          {autoNote && !lacking && <p className="text-xs text-dim">{autoNote}</p>}
          {lacking && splitAcross && (
            <p role="alert" className="text-xs text-warn">
              No single network has {amount} {symbol}, but together you do: {elsewhere.length ? `${have} ${symbol} on ${net.name} and ${elsewhere.join(' and ')}` : ''}. Send it in parts, one network at a time.
            </p>
          )}
          {lacking && !splitAcross && (
            <p role="alert" className="text-xs text-bad">
              You have {have} {symbol} on {net.name}, not {amount}.
              {elsewhere.length > 0 ? ` You also have ${elsewhere.join(' and ')}. Klyro does not move it between networks for you: switch to that network to send it, or lower the amount.` : ''}
            </p>
          )}
          {(canBridge || canStellar) && (
            <Segmented
              value={shownMode}
              options={[
                { value: 'same', label: `On ${net.name}` },
                ...(canStellar ? [{ value: 'stellar', label: 'To Stellar' }] : []),
                ...(canBridge ? [{ value: 'other', label: 'Another network' }] : []),
              ]}
              onChange={(v) => (setMode(v as 'same' | 'stellar' | 'other'), setReview(null), setQuote(null))}
            />
          )}
          {stellarMode && <p className="text-xs text-dim">Sends your USDC from {net.name} to your own Klyro account on Stellar, through Circle. No bridge fee: you only pay the network fee shown on the next step.</p>}
          {other && (
            <Select
              label="Send to"
              value={destAsset}
              onChange={(v) => edit(setDestAsset)(v)}
              placeholder="Choose a network"
              options={dests.map((d) => ({ value: d.assetId, label: `USDC on ${d.chainName}` }))}
              searchable
            />
          )}
          {!stellarMode && <Field label={other ? `${dest?.chainName ?? 'Their'} address` : 'To'} placeholder={other ? 'Their address on that network' : netId === 'injective' ? 'inj1…, 0x… or name@klyro' : '0x… or name@klyro'} value={typed} onChange={(e) => edit(setTo)(e.target.value.trim())} hint={byId ? (whoError ? <span className="text-bad">{whoError}</span> : to ? <span className="break-all">{who!.id}: <span className="font-mono">{to}</span></span> : 'Looking them up…') : undefined} />}
          <TheyReceive value={symbol} options={[symbol]} />
          {review ? (
            <div className="space-y-2 rounded-xl border border-line p-3">
              <p className="font-medium">{review.preview.title} <Approx amount={amount} symbol={symbol} /></p>
              <p className="text-dim">{review.preview.summary}</p>
              {stellarMode ? <p className="font-mono text-xs break-all">{wallet}</p> : <p className="font-mono text-xs break-all">{to}</p>}
              {stellarMode && <p className="text-xs text-dim">Once sent, this cannot be cancelled. Circle confirms it, then your Stellar balance goes up, usually in about a minute.</p>}
              {other && quote && dest && (
                <div className="space-y-1 rounded-lg bg-raise p-2.5 text-xs">
                  <p>
                    They receive about <span className="font-medium">{money(quote.order.expectedOut, 'USDC')}</span> on {dest.chainName}, at least {quote.order.minOut}.
                  </p>
                  <p className="text-dim">Bridge fee about {money(Math.max(0, Number(amount) - Number(quote.order.expectedOut)).toFixed(2), 'USDC')}, taken out of the amount. Usually takes {bridgeWait(dest.chain)}.</p>
                  <p className="text-dim">Once sent, this cannot be cancelled. If the bridge cannot finish, it refunds to your {net.name} wallet.</p>
                </div>
              )}
              {review.preview.risks.map((r) => (
                <p key={r.code} className={r.level === 'block' ? 'text-bad' : 'text-warn'}>
                  {r.title}: {r.explain}
                </p>
              ))}
              <p className="text-xs text-warn">Your Klyro spending limits and lock do not apply on {net.name}.</p>
              <div className="flex gap-2">
                <Button variant="quiet" disabled={busy} onClick={() => (setReview(null), setQuote(null))}>
                  Cancel
                </Button>
                <Button variant="primary" className="flex-1" disabled={busy || review.blocked} onClick={confirm}>
                  {busy && <Spin className="size-4" />}
                  {review.blocked ? 'Blocked' : 'Confirm'}
                </Button>
              </div>
            </div>
          ) : (
            <Button variant="primary" className="w-full" disabled={busy || !rec || rec.kind === 'browser' || !valid || !(Number(amount) > 0) || lacking} onClick={prepare}>
              {busy && <Spin className="size-4" />}
              Review send
            </Button>
          )}
          {rec?.kind === 'browser' && <p className="text-xs text-dim">Sending here needs fingerprint or face sign-in. This device uses a browser key.</p>}
        </div>
      )}
    </Panel>
  )
}

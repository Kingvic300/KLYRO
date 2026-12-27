/**
 * "Move all to USDC" on the Tokens page: every coin the wallet holds becomes USDC in the Klyro balance, with nothing kept back.
 * XLM is swapped on Stellar; coins on Sui, Base, Monad and Ethereum and Bitcoin go through the bridge. The network fee is read
 * first and taken off the amount, so what is sent and its fee use the whole balance. Each coin is reviewed and approved by itself.
 */
import { useEffect, useRef, useState } from 'react'
import { Check, X } from 'lucide-react'
import { parseUnits } from 'viem'
import { injGives } from '../lib/injective'
import { allInj, bridgeAll } from '../lib/sweep'
import { fmtUnits } from '../lib/sweepMath'
import { btc, crossChain, evmWallet, myAddress, onSignedIn, receiveCrypto, stellarSwap, sui, type ReceiveOrder, type EvmNetwork, type ReceiveSource } from '../lib/stellar'
import { useStore } from '../lib/store'
import { bridgeWait } from '../lib/wait'
import { BtcSwap } from './BtcSwap'
import { INJ_ROAD } from './InjSwap'
import { EvmPay } from './EvmPay'
import { useFarCoins, type FarCoin } from './PayFrom'
import { Busy, Spin } from './Spin'
import { useWalletBalances } from './StarknetState'
import { reviewStellar } from './StellarReview'
import { SuiSend, type SuiAsset } from './SuiSend'
import { toast } from './Toast'
import { TokenLogo } from './TokenLogo'
import { Button, Panel, cx } from './ui'

const SLIPPAGE_BPS = 50
/** With this much USDC on Stellar the network fee is paid from it, and all the XLM can go. */
const FEE_USDC = 0.1
/** Otherwise the fee comes out of the XLM. */
const FEE_XLM = 0.2

interface Leg {
  key: string
  symbol: string
  network: string
  balance: string
  /** One of these, or XLM on Stellar. */
  far?: FarCoin
  btc?: { address: string; source: ReceiveSource }
  inj?: { network: EvmNetwork; balance: string; from: string }
}
type Outcome = { state: 'done' | 'left'; note: string }

/** Everything that is not USDC in the Klyro balance yet, dollars on other networks last. */
export function useToUsdc() {
  const { byNetwork, reload } = useWalletBalances()
  const far = useFarCoins()
  const [coin, setCoin] = useState<Leg | null>(null)
  const readBtc = () => {
    const wallet = myAddress()
    if (!wallet) return
    Promise.all([btc.get(wallet), receiveCrypto.options()]).then(([w, o]) => {
      const source = o.available ? o.sources.find((s) => s.chain === 'btc' && s.symbol === 'BTC') : undefined
      setCoin(w.enabled && w.address && w.sats > 0 && source ? { key: 'btc', symbol: 'BTC', network: 'Bitcoin', balance: fmtUnits(BigInt(w.sats), 8), btc: { address: w.address, source } } : null)
    }, () => {})
  }
  useEffect(readBtc, [])
  // Sui and Bitcoin are private too: read again once the person has confirmed it's them.
  const again = useRef(() => {})
  again.current = () => (far.reload(), readBtc())
  useEffect(() => onSignedIn(() => again.current()), [])
  const usdc = Number(byNetwork.stellar?.USDC ?? 0)
  const xlm = String(byNetwork.stellar?.XLM ?? '0')
  const swap = usdc >= FEE_USDC ? xlm : fmtUnits(parseUnits(xlm, 7) - parseUnits(String(FEE_XLM), 7), 7)
  const legs: Leg[] = [
    ...(Number(swap) > 0 ? [{ key: 'xlm', symbol: 'XLM', network: 'Stellar', balance: swap }] : []),
    ...far.coins.map((c) => ({ key: c.key, symbol: c.symbol, network: c.chainName, balance: c.balance, far: c })),
    ...(far.inj ? [{ key: 'inj', symbol: 'INJ', network: 'Injective', balance: far.inj.balance, inj: far.inj }] : []),
    ...(coin ? [coin] : []),
  ].sort((a, b) => Number(a.symbol === 'USDC') - Number(b.symbol === 'USDC'))
  return { legs, needsSignIn: far.needsSignIn, signIn: far.signIn, reload: () => (reload(), far.reload(), readBtc()) }
}

const fmt = (s: string) => Number(s).toLocaleString(undefined, { maximumFractionDigits: 6 })
/** Net of Klyro's fee, before the network's own. */
async function estimate(l: Leg): Promise<number> {
  if (l.inj) {
    const d = await crossChain.injective(myAddress()!)
    if (Number(l.balance) < Number(d.minInj)) throw new Error(`Too little to move: it takes at least ${d.minInj} INJ.`)
    if (!d.usdcPerInj) throw new Error('No price for INJ right now. Try again in a minute.')
    return injGives(Number(l.balance), d)
  }
  if (!l.far && !l.btc) return Number((await stellarSwap.quote('XLM', 'USDC', l.balance, SLIPPAGE_BPS)).amountOut)
  const source = (l.far?.source ?? l.btc?.source)!
  const amount = fmtUnits(parseUnits(l.balance, source.decimals), source.decimals, 9)
  const r = await receiveCrypto.price(myAddress()!, { sourceAsset: source.assetId, amount, refundTo: (l.far?.from ?? l.btc?.address)! })
  return Number(r.price.netUsdc)
}

/** Brings a part of the panel into view when `when` changes: it opens under the net worth card, off a phone's screen. */
function useShown(when: unknown) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }, [when])
  return ref
}

export function AllToUsdc({ legs, needsSignIn, signIn, reload, onClose, className }: { legs: Leg[]; needsSignIn: boolean; signIn: () => void; reload: () => void; onClose: () => void; className?: string }) {
  // Coins found while the panel is open are added; it is fixed once moving starts, so a balance refresh after the first coin doesn't change the rest.
  const [plan, setPlan] = useState(legs)
  const asked = useRef(new Set<string>())
  const [worth, setWorth] = useState<Record<string, number | string>>({})
  const [on, setOn] = useState<Record<string, boolean>>(() => Object.fromEntries(legs.map((l) => [l.key, l.symbol !== 'USDC'])))
  const [out, setOut] = useState<Record<string, Outcome>>({})
  const [going, setGoing] = useState(false)
  const top = useShown(null)
  const fresh = going ? [] : legs.filter((l) => !plan.some((p) => p.key === l.key))
  const found = fresh.map((l) => l.key).join()
  useEffect(() => {
    if (!found) return
    setPlan((p) => [...p, ...fresh].sort((a, b) => Number(a.symbol === 'USDC') - Number(b.symbol === 'USDC')))
    setOn((s) => ({ ...Object.fromEntries(fresh.map((l) => [l.key, l.symbol !== 'USDC'])), ...s }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [found])

  useEffect(() => {
    for (const l of plan) {
      if (asked.current.has(l.key)) continue
      asked.current.add(l.key)
      estimate(l).then(
        (n) => {
          const small = !(n > 0)
          setWorth((s) => ({ ...s, [l.key]: small ? 'Too little to move: the fees are more than it is worth.' : n }))
          if (small) setOn((s) => ({ ...s, [l.key]: false }))
        },
        (e: Error) => (setWorth((s) => ({ ...s, [l.key]: e.message })), setOn((s) => ({ ...s, [l.key]: false }))),
      )
    }
  }, [plan])

  const chosen = plan.filter((l) => on[l.key] && typeof worth[l.key] === 'number')
  const next = chosen.find((l) => !out[l.key])
  const settle = (l: Leg, o: Outcome) => (setOut((s) => ({ ...s, [l.key]: o })), o.state === 'done' && reload())
  const total = chosen.reduce((a, l) => a + (worth[l.key] as number), 0)
  const loading = plan.some((l) => worth[l.key] === undefined)

  return (
    <Panel className={className} label="Move all to USDC">
      <div ref={top} className="space-y-4 p-5">
        <p className="text-sm text-dim">Every coin you tick becomes USDC in your Klyro balance, with nothing kept back. You see the exact fee and approve each one with your fingerprint or face.</p>
        {needsSignIn && !going && (
          <div className="space-y-3 rounded-2xl border border-line p-4">
            <p className="text-sm">Confirm it's you to include your coins on other networks.</p>
            <Button onClick={signIn}>Confirm</Button>
          </div>
        )}
        {!plan.length && !needsSignIn && <p className="text-sm">No other coins found yet. If you hold some, they show here once they load.</p>}
        <ul className={cx('divide-y divide-line rounded-2xl border border-line', !plan.length && 'hidden')}>
          {plan.map((l) => {
            const w = worth[l.key]
            const o = out[l.key]
            return (
              <li key={l.key}>
                <label className="flex items-center gap-3 px-4 py-3 text-sm">
                  <input type="checkbox" className="size-4 accent-[var(--k-accent)]" checked={!!on[l.key]} disabled={going || typeof w !== 'number'} onChange={(e) => setOn((s) => ({ ...s, [l.key]: e.target.checked }))} />
                  <TokenLogo symbol={l.symbol} network={l.network} className="size-8" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium tabular-nums [overflow-wrap:anywhere]">{fmt(l.balance)} {l.symbol}</span>
                    <span className={cx('block text-xs', o?.state === 'left' || typeof w === 'string' ? 'text-warn' : 'text-dim')}>
                      {o?.note ?? (typeof w === 'string' ? w : w === undefined ? 'Getting a price…' : `${l.network}. About ${fmt(w.toFixed(2))} USDC.`)}
                    </span>
                  </span>
                  {o && (o.state === 'done' ? <Check className="size-4 shrink-0 text-mint" aria-label="Moved" /> : <X className="size-4 shrink-0 text-warn" aria-label="Not moved" />)}
                </label>
              </li>
            )
          })}
        </ul>
        {going && next ? (
          <Step key={next.key} leg={next} onDone={(note) => settle(next, { state: 'done', note })} onSkip={(note) => settle(next, { state: 'left', note })} />
        ) : going ? (
          <Button variant="primary" className="w-full" onClick={onClose}>Done</Button>
        ) : (
          <>
            {chosen.length > 0 && <p className="text-sm tabular-nums">About <b>{fmt(total.toFixed(2))} USDC</b> in all, before network fees.</p>}
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" className="flex-1" disabled={loading || !chosen.length} onClick={() => setGoing(true)}>
                {loading ? <Busy>Getting prices…</Busy> : chosen.length ? `Move ${chosen.length} ${chosen.length === 1 ? 'coin' : 'coins'}` : 'Nothing to move'}
              </Button>
              <Button onClick={onClose}>Cancel</Button>
            </div>
          </>
        )}
        <p className="text-xs text-dim">GNOT, Solana tokens, USDC on Injective and watched wallets are not moved here. Use Swap for those.</p>
      </div>
    </Panel>
  )
}

interface StepProps {
  leg: Leg
  onDone: (note: string) => void
  onSkip: (note: string) => void
}
function Step(p: StepProps) {
  if (p.leg.far) return <FarStep {...p} coin={p.leg.far} />
  if (p.leg.inj) return <InjStep {...p} coin={p.leg.inj} />
  if (p.leg.btc)
    return (
      <div className="space-y-2">
        <BtcSwap all from={p.leg.btc.address} source={p.leg.btc.source} onPick={() => {}} onDone={() => p.onDone(`On its way. It usually takes ${bridgeWait('btc')}.`)} />
        <Skip {...p} />
      </div>
    )
  return <XlmStep {...p} />
}
const Skip = ({ leg, onSkip }: StepProps) => (
  <button type="button" className="text-sm text-dim underline underline-offset-4 hover:text-fg" onClick={() => onSkip('Skipped.')}>
    Skip {leg.symbol} on {leg.network}
  </button>
)

function XlmStep(p: StepProps) {
  const { leg, onDone } = p
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    try {
      // A fresh quote right before signing, so the minimum reflects the current price.
      const q = await stellarSwap.quote('XLM', 'USDC', leg.balance, SLIPPAGE_BPS)
      const sent = await reviewStellar({ type: 'swap', from: 'XLM', to: 'USDC', amount: leg.balance, minOut: q.minOut, deadline: q.deadline! })
      if (sent) onDone(`Swapped to at least ${fmt(q.minOut)} USDC.`)
    } catch (e) {
      toast.error('Not swapped', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-2">
      <Button variant="primary" className="w-full" disabled={busy} onClick={go}>{busy ? <Busy>Working…</Busy> : `Review ${fmt(leg.balance)} XLM`}</Button>
      <Skip {...p} />
    </div>
  )
}

/** All the INJ: sent to this account's own swap address on Injective, where Klyro turns it into USDC. */
function InjStep(p: StepProps & { coin: NonNullable<Leg['inj']> }) {
  const { coin, onDone, onSkip } = p
  const rec = useStore((s) => s.account?.passkey ?? s.stellarPasskey)
  const [ready, setReady] = useState<{ to: string; amount: string; gives: number } | null>(null)
  const [error, setError] = useState('')
  const at = useShown(ready?.amount)
  useEffect(() => {
    if (!rec) return
    let live = true
    const wallet = myAddress()!
    Promise.all([crossChain.injective(wallet), allInj({ ...coin, symbol: 'INJ', chainName: 'Injective' }, rec.publicKey, { evm: evmWallet.prepare }, wallet)]).then(
      ([d, amount]) => {
        if (!live) return
        if (Number(amount) < Number(d.minInj)) return setError(`Too little to move: it takes at least ${d.minInj} INJ after the fee.`)
        setReady({ to: d.evmAddress, amount, gives: injGives(Number(amount), d) })
      },
      (e: Error) => live && setError(e.message),
    )
    return () => {
      live = false
    }
  }, [coin, rec])
  if (error)
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-warn">{error}</p>
        <Button onClick={() => onSkip(error)}>Skip it</Button>
      </div>
    )
  if (!ready) return <div ref={at}><p className="flex items-center gap-2 text-sm text-dim"><Spin className="size-4" /> Working out the fee for all your INJ…</p></div>
  return (
    <div ref={at}>
      <EvmPay network={coin.network} to={ready.to} asset="native" amount={ready.amount} forWhom={INJ_ROAD(ready.gives)} onSent={() => onDone('On its way. It usually takes a few minutes.')} onCancel={() => onSkip('Not moved.')} />
    </div>
  )
}

/** A coin on Sui or an EVM network: its fee is read, the bridge is asked for exactly the rest, and that is sent. */
function FarStep(p: StepProps & { coin: FarCoin }) {
  const { coin, onDone, onSkip } = p
  const rec = useStore((s) => s.account?.passkey ?? s.stellarPasskey)
  const [order, setOrder] = useState<ReceiveOrder | null>(null)
  const [error, setError] = useState('')
  const [turn, setTurn] = useState(0)
  const at = useShown(order?.id)
  useEffect(() => {
    if (!rec) return
    let live = true
    setOrder(null)
    setError('')
    bridgeAll(coin, rec.publicKey, { evm: evmWallet.prepare, sui: sui.prepare, create: receiveCrypto.create }, myAddress()!).then((o) => live && setOrder(o), (e: Error) => live && setError(e.message))
    return () => {
      live = false
    }
  }, [coin, rec, turn])
  if (error)
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-warn">{error}</p>
        <div className="flex gap-2">
          <Button onClick={() => setTurn((n) => n + 1)}>Try again</Button>
          <Button variant="quiet" onClick={() => onSkip(error)}>Skip it</Button>
        </div>
      </div>
    )
  if (!order) return <div ref={at}><p className="flex items-center gap-2 text-sm text-dim"><Spin className="size-4" /> Working out the fee for all your {coin.symbol} on {coin.chainName}…</p></div>
  const what = `All your ${coin.symbol} on ${coin.chainName}. You get about ${order.netUsdc} USDC in your Klyro balance, at least ${order.minNetUsdc}, after Klyro's fee. If the swap can't finish, your ${coin.symbol} goes back to your ${coin.chainName} wallet.`
  const props = { to: order.deposit.address, amount: order.amount, onCancel: () => onSkip('Not moved.') }
  const sent = () => onDone(`On its way. It usually takes ${bridgeWait()}.`)
  return (
    <div ref={at} className="space-y-3">
      {coin.network ? (
        <EvmPay {...props} network={coin.network} asset={coin.symbol === 'USDC' ? 'USDC' : 'native'} forWhom={what} onSent={sent} />
      ) : (
        <>
          <p className="text-sm">{what}</p>
          <SuiSend {...props} asset={coin.symbol as SuiAsset} onSent={sent} />
        </>
      )}
    </div>
  )
}

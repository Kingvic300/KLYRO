import { useEffect, useState } from 'react'
import { motion } from 'motion/react'
import { AlertTriangle, ArrowRightLeft, Globe, HeartPulse, Plus, Search, Star, Trash2 } from 'lucide-react'
import { useStellarState } from '../../components/StellarGate'
import { Button, CopyText, Dot, Empty, Field, PageHead, Panel, Segmented, SkeletonPanel, cx } from '../../components/ui'
import { reviewStellar } from '../../components/StellarReview'
import { setState, uid, useStore } from '../../lib/store'
import { CHAINS, EVM_CHAINS, bridge, cachedDeposit, detectChains, market, myAddress, short, evm, signSuiTransfer, stellar, sui, type BridgeDestination, type BridgeOrder, type ChainId } from '../../lib/stellar'
import { Link, useSearchParams } from 'react-router-dom'
import { toast, ErrorToast } from '../../components/Toast'
import { Select } from '../../components/Select'
import { ChainAccounts } from '../../components/ChainAccounts'
import { canSend, CAPABILITY_LABEL, profileOf, protections, useChainProfiles } from '../../lib/capabilities'

export default function Chains() {
  return (
    <>
      <PageHead title="Networks">
        Your passkey controls an account on every network Klyro runs; each says below what it can do and what protects it. Watch other wallets on Bitcoin, Ethereum and every EVM network, Solana, Tron, Sui, Aptos and Starknet to see everything in one place. Watched wallets are read-only: Klyro never holds their keys.
      </PageHead>
      <motion.div initial="hidden" animate="show" className="grid gap-5 lg:grid-cols-3">
        <ChainAccounts className="lg:col-span-3" />
        <SuiAccount />
        <BaseAccount />
        <Unified />
        <Health />
        <AddWallet />
        <Discover />
      </motion.div>
    </>
  )
}

function Unified() {
  const wallets = useStore((s) => s.watchWallets)
  const { address, state } = useStellarState()
  const [rows, setRows] = useState<Record<string, { symbol: string; amount: number; network?: string }[] | 'error'>>({})
  useEffect(() => {
    wallets.forEach((w) => market.balances(w.chain, w.address).then((r) => setRows((x) => ({ ...x, [w.id]: r.holdings })), () => setRows((x) => ({ ...x, [w.id]: 'error' }))))
  }, [wallets])
  return (
    <Panel className="lg:col-span-2" label="Balances on every network" aside={<Globe className="size-3.5 text-dim" />}>
      <ul className="divide-y divide-line">
        {address && (
          <li className="flex items-start justify-between gap-3 px-5 py-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">Klyro wallet · Stellar</p>
              {cachedDeposit(address) ? (
                <CopyText value={cachedDeposit(address)!.address} display={`${short(cachedDeposit(address)!.address)} · memo ${cachedDeposit(address)!.memo}`} className="text-xs" />
              ) : (
                <Link to="/app/receive" className="text-xs text-dim underline underline-offset-2">Deposit address</Link>
              )}
            </div>
            <p className="text-right font-mono text-sm">
              {Object.entries(state?.balances ?? {}).map(([k, v]) => (
                <span key={k} className="block">
                  {Number(v).toLocaleString(undefined, { maximumFractionDigits: 4 })} {k}
                </span>
              ))}
            </p>
          </li>
        )}
        {wallets.map((w) => {
          const r = rows[w.id]
          return (
            <li key={w.id} className="flex items-start justify-between gap-3 px-5 py-3">
              <div className="min-w-0">
                <p className="text-sm font-medium">
                  {w.label} · {w.chain === 'evm' ? 'Every EVM network' : CHAINS[w.chain].name} <span className="text-xs font-normal text-dim">watch-only</span>
                </p>
                <CopyText value={w.address} display={short(w.address)} className="text-xs" />
              </div>
              <div className="flex items-start gap-3">
                <p className="text-right font-mono text-sm">
                  {r === 'error' ? (
                    <span className="text-bad">unavailable</span>
                  ) : !r ? (
                    '…'
                  ) : r.length === 0 ? (
                    <span className="text-dim">empty</span>
                  ) : (
                    r.map((h) => (
                      <span key={h.symbol + (h.network ?? '')} className="block">
                        {h.amount.toLocaleString(undefined, { maximumFractionDigits: 4 })} {h.symbol}
                        {h.network && <span className="font-sans text-xs text-dim"> · {h.network}</span>}
                      </span>
                    ))
                  )}
                </p>
                <button onClick={() => setState((s) => ({ ...s, watchWallets: s.watchWallets.filter((x) => x.id !== w.id) }))} className="text-faint hover:text-bad" aria-label="Remove">
                  <Trash2 className="size-4" />
                </button>
              </div>
            </li>
          )
        })}
        {!address && wallets.length === 0 && <Empty icon={<Globe className="size-5" />} title="Nothing to show yet" />}
      </ul>
    </Panel>
  )
}

function Health() {
  const [h, setH] = useState<Awaited<ReturnType<typeof market.health>>['chains'] | null>(null)
  const [st, setSt] = useState<Awaited<ReturnType<typeof stellar.health>> | null>(null)
  useEffect(() => {
    const load = () => {
      market.health().then((r) => setH(r.chains), () => {})
      stellar.health().then(setSt, () => {})
    }
    load()
    const t = setInterval(load, 60_000)
    return () => clearInterval(t)
  }, [])
  return (
    <Panel label="Network health" aside={<HeartPulse className="size-3.5 text-dim" />}>
      <ul className="space-y-2.5 p-5 text-sm">
        {st && (
          <li className="flex items-center justify-between">
            <span className="flex items-center gap-2">
              <Dot tone={st.ok ? 'acid' : 'bad'} /> Klyro on Stellar {st.network}
            </span>
            <span className="text-xs text-dim">{st.ok ? `${st.latencyMs} ms · ledger ${st.ledger?.toLocaleString()}` : st.status}</span>
          </li>
        )}
        {h?.map((c) => (
          <li key={c.chain} className="flex items-center justify-between">
            <span className="flex items-center gap-2">
              <Dot tone={!c.ok ? 'bad' : c.degraded ? 'warn' : 'acid'} /> {CHAINS[c.chain].name}
            </span>
            <span className={cx('text-xs', c.ok ? 'text-dim' : 'text-bad')}>{c.ok ? `${c.latencyMs} ms${c.degraded ? ' · slow' : ''}` : 'down'}</span>
          </li>
        ))}
        {!h && <li className="text-dim">Checking…</li>}
      </ul>
      <p className="border-t border-line px-5 py-2.5 text-xs text-dim">When a network is down or slow, payments on it may fail or take longer.</p>
    </Panel>
  )
}

function AddWallet() {
  const [address, setAddress] = useState('')
  const [chain, setChain] = useState<ChainId | 'evm' | ''>('')
  const [label, setLabel] = useState('')
  const fits = detectChains(address)
  const evmAddr = fits.includes('ethereum')
  // An 0x address reads on every EVM network at once unless one is picked.
  const effective = chain || (fits.length === 1 ? fits[0] : evmAddr ? 'evm' : '')
  const mismatch = address.trim() && chain && (chain === 'evm' ? !evmAddr : !fits.includes(chain))
  return (
    <Panel className="lg:col-span-2" label="Watch a wallet" aside={<Plus className="size-3.5 text-dim" />}>
      <div className="space-y-3 p-5">
        <Field label="Address" placeholder="0x…, bc1…, T…, G… or a Solana address" value={address} onChange={(e) => setAddress(e.target.value)} />
        <div className="flex flex-wrap gap-1.5">
          {evmAddr && (
            <button onClick={() => setChain(chain === 'evm' ? '' : 'evm')} className={cx('rounded-full border px-3 py-1 text-xs', effective === 'evm' ? 'border-acid bg-acid/15 text-acid-ink' : 'border-line-strong text-fg')}>
              Every EVM network
            </button>
          )}
          {(Object.keys(CHAINS) as ChainId[]).map((c) => (
            <button
              key={c}
              onClick={() => setChain(chain === c ? '' : c)}
              className={cx('rounded-full border px-3 py-1 text-xs', effective === c ? 'border-acid bg-acid/15 text-acid-ink' : fits.includes(c) ? 'border-line-strong text-fg' : 'border-line text-faint')}
            >
              {CHAINS[c].name}
            </button>
          ))}
        </div>
        <ErrorToast message={address.trim() && fits.length === 0 && "That doesn't look like an address on any supported network."} title="Check the address" settle={800} />
        {fits.length > 1 && !chain && !evmAddr && <p className="text-xs text-dim">This format is used by {fits.map((f) => CHAINS[f].name).join(' and ')}. Pick the network.</p>}
        {mismatch && (
          <p className="flex gap-2 rounded-xl border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-warn">
            <AlertTriangle className="size-4 shrink-0" /> Network mismatch: that is not {chain === 'evm' ? 'an EVM' : `a ${CHAINS[chain as ChainId].name}`} address. Sending tokens to an address on the wrong network usually loses them.
          </p>
        )}
        {effective && <p className="text-xs text-dim">{effective === 'evm' ? `One 0x address is the same on ${EVM_CHAINS.map((c) => CHAINS[c].name).join(', ')}. Klyro reads them all and shows what is there.` : CHAINS[effective].why}</p>}
        <Field label="Name" placeholder="Ledger, MetaMask, savings…" value={label} onChange={(e) => setLabel(e.target.value)} />
        <Button
          className="w-full"
          disabled={!effective || !!mismatch}
          onClick={() => {
            setState((s) => ({ ...s, watchWallets: [...s.watchWallets, { id: uid(), chain: effective as ChainId | 'evm', address: address.trim(), label: label.trim() || (effective === 'evm' ? 'EVM wallet' : CHAINS[effective as ChainId].name) }].slice(-20) }))
            setAddress('')
            setLabel('')
            setChain('')
          }}
        >
          Watch wallet
        </Button>
      </div>
    </Panel>
  )
}

function Discover() {
  const [q, setQ] = useState('')
  const [coins, setCoins] = useState<Awaited<ReturnType<typeof market.search>>['coins']>([])
  const watch = useStore((s) => s.watchlist)
  useEffect(() => {
    if (q.trim().length < 2) return setCoins([])
    const t = setTimeout(() => market.search(q.trim()).then((r) => setCoins(r.coins), () => {}), 350)
    return () => clearTimeout(t)
  }, [q])
  return (
    <Panel label="Discover tokens" aside={<Search className="size-3.5 text-dim" />}>
      <div className="p-5">
        <Field label="Search" placeholder="USDC, Starknet, Sui…" value={q} onChange={(e) => setQ(e.target.value)} />
        <ul className="mt-3 space-y-1">
          {coins.map((c) => (
            <li key={c.id} className="flex items-center gap-2 text-sm">
              <img src={c.thumb} alt="" className="size-4 rounded-full" />
              <span className="min-w-0 truncate">{c.name}</span>
              <span className="text-xs text-dim uppercase">{c.symbol}</span>
              {c.verified ? <Star className="size-3 text-acid-ink" aria-label="Verified: top 500 by market cap" /> : <span className="text-[10px] text-warn">unverified</span>}
              <button
                disabled={watch.includes(c.id)}
                onClick={() => setState((s) => ({ ...s, watchlist: [...s.watchlist, c.id].slice(-20) }))}
                className="ml-auto text-xs text-acid-ink disabled:text-faint"
              >
                {watch.includes(c.id) ? 'Watching' : 'Watch'}
              </button>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-dim">Verified means ranked in the top 500 by market cap. Scam tokens often copy real names; check the contract before buying.</p>
      </div>
    </Panel>
  )
}

function SuiAccount() {
  const rec = useStore((s) => s.account?.passkey ?? s.stellarPasskey)
  const [cfg, setCfg] = useState<{ enabled: boolean; network?: string } | null>(null)
  const [acct, setAcct] = useState<{ address: string; balances: Record<string, string> } | null>(null)
  const [to, setTo] = useState('')
  const [amount, setAmount] = useState('')
  const [review, setReview] = useState<Awaited<ReturnType<typeof sui.prepare>> | null>(null)
  const [busy, setBusy] = useState(false)
  const profiles = useChainProfiles()
  const profile = profileOf(profiles, 'sui', cfg?.network)
  const load = () => rec && rec.kind !== 'browser' && sui.account(rec.publicKey).then(setAcct, () => {})
  useEffect(() => {
    sui.config().then(setCfg, () => setCfg({ enabled: false }))
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rec?.publicKey])
  if (!cfg?.enabled || !rec || rec.kind === 'browser') return null
  const okTo = /^0x[0-9a-fA-F]{64}$/.test(to.trim())
  return (
    <Panel className="lg:col-span-3" label={`Your Sui account · ${cfg.network}`} aside={<Globe className="size-3.5 text-dim" />}>
      <div className="grid gap-5 p-5 md:grid-cols-2">
        <div className="space-y-2 text-sm">
          <p className="text-dim">Sui accepts passkeys natively, so the passkey you use for Klyro already controls this Sui address. Klyro pays the gas.</p>
          {acct && <CopyText value={acct.address} display={short(acct.address)} />}
          <p className="font-mono">
            {acct ? `${acct.balances.SUI} SUI${acct.balances.USDC !== '0' ? ` · ${acct.balances.USDC} USDC` : ''}` : '…'}
          </p>
          {profile && protections(profile).none.length > 0 && (
            <p className="text-xs text-dim">
              Not on Sui: {protections(profile).none.map((c) => CAPABILITY_LABEL[c].toLowerCase()).join(', ')}. A native passkey address has no contract to enforce them, and Klyro does not check them for Sui either.
            </p>
          )}
        </div>
        {profile && !canSend(profile) ? (
          <p className="self-center text-sm text-dim" role="status">
            {profile.enabled ? 'Sending from Sui is not available on this Klyro server.' : `Sending on Sui is paused by Klyro${profile.pausedReason ? `: ${profile.pausedReason}` : ''}. Your funds stay in this address.`}
          </p>
        ) : (
          <div className="space-y-3">
          <Field label="Send SUI to" placeholder="0x… (64 hex)" value={to} onChange={(e) => setTo(e.target.value)} hint={to && !okTo ? (detectChains(to.trim()).length ? `That looks like a ${detectChains(to.trim()).map((c) => CHAINS[c].name).join(' or ')} address, not Sui.` : 'Not a Sui address.') : undefined} />
          <Field label="Amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} suffix="SUI" />
          {review ? (
            <div className="space-y-2 rounded-xl border border-line p-3 text-sm">
              <p className="font-medium">{review.preview.title}</p>
              <p className="text-dim">{review.preview.summary}</p>
              {review.preview.effects.map((e) => (
                <p key={e.asset} className="font-mono text-bad">
                  {e.delta} {e.asset} <span className="text-xs text-dim">(simulated on Sui)</span>
                </p>
              ))}
              {review.preview.risks.map((r) => (
                <p key={r.code} className={r.level === 'block' ? 'text-bad' : 'text-warn'}>
                  {r.title}: {r.explain}
                </p>
              ))}
              <div className="flex gap-2">
                <Button variant="quiet" onClick={() => setReview(null)}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  className="flex-1"
                  disabled={review.blocked || busy}
                  onClick={async () => {
                    setBusy(true)
                    try {
                      const s = await signSuiTransfer(review)
                      const r = await sui.submit(review.id!, s.publicKey, s.assertion)
                      toast.success('Sent on Sui', r.digest)
                      setReview(null)
                      setAmount('')
                      load()
                    } catch (e) {
                      toast.error('Not sent', (e as Error).message)
                    } finally {
                      setBusy(false)
                    }
                  }}
                >
                  {review.blocked ? 'Blocked' : 'Confirm with passkey'}
                </Button>
              </div>
            </div>
          ) : (
            <Button className="w-full" disabled={!okTo || !(Number(amount) > 0)} onClick={() => sui.prepare({ publicKey: rec.publicKey, to: to.trim(), asset: 'SUI', amount }).then(setReview, (e: Error) => toast.error('Cannot send', e.message))}>
              Review
            </Button>
          )}
          </div>
        )}
      </div>
    </Panel>
  )
}

function BaseAccount() {
  const rec = useStore((s) => s.account?.passkey ?? s.stellarPasskey)
  const [data, setData] = useState<Awaited<ReturnType<typeof evm.account>> | null | 'failed'>(null)
  const base = profileOf(useChainProfiles(), 'evm', 'base')
  useEffect(() => {
    if (rec && rec.kind !== 'browser') evm.account(rec.publicKey).then(setData, () => setData('failed'))
  }, [rec])
  if (!rec || rec.kind === 'browser' || data === 'failed') return null
  if (!data) return <SkeletonPanel rows={2} />
  const first = data.networks.find((n) => n.address)
  return (
    <Panel className="lg:col-span-3" label="Your Base smart wallet" aside={<Globe className="size-3.5 text-dim" />}>
      <div className="space-y-3 p-5 text-sm">
        <p className="text-dim">
          Your passkey also owns a {data.wallet} on Base: the same address on Base and Base Sepolia, known before it is deployed. You can receive ETH and USDC there now.{' '}
          {canSend(base) ? 'You can send from it with your passkey.' : "Sending from it needs a bundler and gas, which this Klyro server doesn't run yet."}
        </p>
        {first?.address && <CopyText value={first.address} />}
        <ul className="grid gap-2 sm:grid-cols-2">
          {data.networks.map((n) => (
            <li key={n.network} className="rounded-xl border border-line px-4 py-3">
              <p className="font-medium">{n.name}</p>
              {n.error ? (
                <p className="text-xs text-bad">Unavailable: {n.error}</p>
              ) : (
                <p className="font-mono text-xs">
                  {n.balances?.ETH} ETH · {n.balances?.USDC} USDC · {n.deployed ? 'deployed' : 'not deployed yet (deploys with its first transaction)'}
                </p>
              )}
            </li>
          ))}
        </ul>
      </div>
    </Panel>
  )
}

const BRIDGE_LABEL: Record<BridgeOrder['status'], string> = {
  awaiting_deposit: 'Waiting for your deposit',
  deposited: 'Deposit received',
  processing: 'Bridging',
  success: 'Delivered',
  incomplete: 'Deposit too small, refund pending',
  refunding: 'Refunding',
  refunded: 'Refunded to you',
  failed: 'Failed',
  expired: 'Expired (nothing was sent)',
}
const BRIDGE_DONE = new Set<BridgeOrder['status']>(['success', 'refunded', 'failed', 'expired', 'awaiting_deposit'])

/** Moves USDC or XLM from the Klyro account to another chain, through NEAR Intents 1Click. */
export function Bridge() {
  const address = myAddress()
  const [opts, setOpts] = useState<{ available: boolean; reason?: string; destinations: BridgeDestination[] } | null | 'failed'>(null)
  // Swap hands over the token picked on another chain: /app/cross-chain?bridge=<assetId>
  const [params] = useSearchParams()
  const [asset, setAsset] = useState<'USDC' | 'XLM'>('USDC')
  const [amount, setAmount] = useState('')
  const [dest, setDest] = useState(params.get('bridge') ?? '')
  const [recipient, setRecipient] = useState('')
  const [orders, setOrders] = useState<BridgeOrder[]>([])
  const [busy, setBusy] = useState(false)
  // Quotes never paid (cancelled at review) are not shown.
  const refresh = () => {
    if (address) bridge.list(address).then((r) => setOrders(r.items.filter((o) => o.depositTx)), () => {})
  }
  useEffect(() => {
    bridge.options().then((o) => (setOpts(o), setDest((d) => d || o.destinations.find((x) => x.symbol === 'USDC')?.assetId || o.destinations[0]?.assetId || '')), () => setOpts('failed'))
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address])
  // Follow orders in flight.
  const open = orders.filter((o) => !BRIDGE_DONE.has(o.status))
  useEffect(() => {
    if (!address || !open.length) return
    const t = setInterval(() => Promise.all(open.map((o) => bridge.get(address, o.id))).then(() => refresh(), () => {}), 10_000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, open.map((o) => o.id + o.status).join()])
  if (!address || opts === 'failed') return null
  if (!opts) return <SkeletonPanel className="lg:col-span-3" rows={3} />
  if (!opts.available)
    return (
      <Panel className="lg:col-span-3" label="Other chains · NEAR Intents bridge" aside={<ArrowRightLeft className="size-3.5 text-dim" />}>
        <p className="p-5 text-sm text-dim">{opts.reason}</p>
      </Panel>
    )
  const d = opts.destinations.find((x) => x.assetId === dest)
  const go = async () => {
    setBusy(true)
    try {
      const q = await bridge.quote(address, { asset, amount, destAsset: dest, recipient: recipient.trim() })
      toast.info(`About ${q.order.expectedOut} ${q.order.to.symbol} on ${q.order.to.chainName}`, `At least ${q.order.minOut}. Review the deposit next.`)
      // Paid to Klyro with the fee; Klyro pays the bridge.
      const sent = await reviewStellar(q.action, { requestId: q.requestId })
      if (!sent) return
      await bridge.deposit(address, q.order.id, sent.hash)
      toast.success('Bridge started', `${amount} ${asset} to ${q.order.to.chainName}`)
      setAmount('')
      refresh()
    } catch (e) {
      toast.error('Cannot bridge', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel className="lg:col-span-3" label="Other chains · NEAR Intents bridge" aside={<ArrowRightLeft className="size-3.5 text-dim" />}>
      <div className="grid gap-5 p-5 md:grid-cols-2">
        <div className="space-y-3">
          <Segmented value={asset} options={[{ value: 'USDC', label: 'USDC' }, { value: 'XLM', label: 'XLM' }]} onChange={setAsset} />
          <Field label="Amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} suffix={asset} />
          <Select label="Receive" value={dest} onChange={setDest} options={opts.destinations.map((x) => ({ value: x.assetId, label: `${x.symbol} on ${x.chainName}` }))} />
          <Field label={`${d?.chainName ?? ''} address`} placeholder={{ sol: 'Solana address', btc: 'bc1… or 1… / 3…', tron: 'T…', ton: 'UQ… or EQ…', sui: '0x… (64 hex)' }[d?.chain ?? ''] ?? '0x…'} value={recipient} onChange={(e) => setRecipient(e.target.value)} />
          <Button variant="primary" className="w-full" disabled={busy || !d || !(Number(amount) > 0) || recipient.trim().length < 20} onClick={go}>
            {busy ? 'Working…' : 'Get quote and review'}
          </Button>
          <p className="text-xs text-dim">Through NEAR Intents. Your passkey signs a normal Klyro transfer, so your limits and lock still apply. If the bridge can't complete, the funds come back to this account.</p>
        </div>
        <div className="space-y-2 text-sm">
          <p className="micro">Recent bridges</p>
          {orders.length === 0 && <p className="text-dim">None yet.</p>}
          {orders.slice(0, 6).map((o) => (
            <div key={o.id} className="rounded-xl border border-line px-4 py-3">
              <p className="font-medium">
                {o.amount} {o.asset} → {o.to.symbol} on {o.to.chainName}
              </p>
              <p className="flex items-center gap-2 text-xs text-dim">
                <Dot tone={o.status === 'success' || o.status === 'refunded' ? 'acid' : o.status === 'failed' ? 'bad' : o.status === 'expired' ? 'dim' : 'warn'} />
                {BRIDGE_LABEL[o.status]}
                {o.status === 'success' ? '' : o.status === 'refunded' && o.refund ? ` · ${o.refund.amount} ${o.asset}` : ` · expect ~${o.expectedOut}`}
              </p>
              <p className="truncate font-mono text-xs text-dim">to {short(o.to.recipient)}</p>
              {o.error && <p className="text-xs text-bad">{o.error}</p>}
            </div>
          ))}
        </div>
      </div>
    </Panel>
  )
}

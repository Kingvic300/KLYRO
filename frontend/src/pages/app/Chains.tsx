/** Networks page: the wallet's account on each chain, watched addresses and network health. */
import { FromChips, TheyReceive } from '../../components/SendCard'
import { AmountPad } from '../../components/Money'
import { maxSpend } from '../../lib/max'
import { useEffect, useState } from 'react'
import { useMyGnoAddress } from '../../lib/gnoLite'
import { TokenLogo } from '../../components/TokenLogo'
import { EvmAccount } from '../../components/EvmSend'
import { motion } from 'motion/react'
import { AlertTriangle, Globe, HeartPulse, Plus, Search, Star, Trash2 } from 'lucide-react'
import { useStellarState } from '../../components/StellarGate'
import { Button, CopyText, Dot, Empty, Field, PageHead, Panel, SkeletonPanel, cx } from '../../components/ui'
import { setState, uid, useStore } from '../../lib/store'
import { CHAINS, EVM_CHAINS, cachedDeposit, detectChains, market, myAddress, short, evm, stellar, sui, type ChainId } from '../../lib/stellar'
import { Link } from 'react-router-dom'
import { toast, ErrorToast } from '../../components/Toast'
import { ChainAccounts } from '../../components/ChainAccounts'
import { SuiSend, useSuiHome, type SuiAsset } from '../../components/SuiSend'
import type { SuiHome } from '../../lib/stellar'
import { canSend, CAPABILITY_LABEL, profileOf, protections, useChainProfiles } from '../../lib/capabilities'

export default function Chains() {
  return (
    <>
      <PageHead title="Networks">
        Your fingerprint or face controls an account on every network Klyro runs; each says below what it can do and what protects it. Watch other wallets on Bitcoin, Ethereum and every EVM network, Solana, Tron, Sui, Aptos and Starknet to see everything in one place. Watched wallets are read-only: Klyro never holds their keys.
      </PageHead>
      <motion.div initial="hidden" animate="show" className="grid gap-5 lg:grid-cols-3">
        <ChainAccounts className="lg:col-span-3" />
        <SuiAccount />
        <EvmAccount fallback={<BaseAccount />} />
        <GnoAccount />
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
              <p className="text-sm font-medium">Klyro wallet, Stellar</p>
              {cachedDeposit(address) ? (
                <CopyText value={cachedDeposit(address)!.address} display={`${short(cachedDeposit(address)!.address)}, memo ${cachedDeposit(address)!.memo}`} className="text-xs" />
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
                  {w.label}, {w.chain === 'evm' ? 'Every EVM network' : CHAINS[w.chain].name} <span className="text-xs font-normal text-dim">watch-only</span>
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
                        {h.network && <span className="font-sans text-xs text-dim">, {h.network}</span>}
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
            <span className="text-xs text-dim">{st.ok ? `${st.latencyMs} ms, ledger ${st.ledger?.toLocaleString()}` : st.status}</span>
          </li>
        )}
        {h?.map((c) => (
          <li key={c.chain} className="flex items-center justify-between">
            <span className="flex items-center gap-2">
              <Dot tone={!c.ok ? 'bad' : c.degraded ? 'warn' : 'acid'} /> {CHAINS[c.chain].name}
            </span>
            <span className={cx('text-xs', c.ok ? 'text-dim' : 'text-bad')}>{c.ok ? `${c.latencyMs} ms${c.degraded ? ', slow' : ''}` : 'down'}</span>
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
  // Injective is a place to send to: Klyro doesn't read balances there.
  const fits = detectChains(address).filter((c) => c !== 'injective')
  const evmAddr = fits.includes('ethereum')
  // An 0x address reads on every EVM network at once unless one is picked.
  const effective = chain || (fits.length === 1 ? fits[0] : evmAddr ? 'evm' : '')
  const mismatch = address.trim() && chain && (chain === 'evm' ? !evmAddr : !(fits as ChainId[]).includes(chain))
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
          {(Object.keys(CHAINS) as ChainId[]).filter((c) => c !== 'injective').map((c) => (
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
              {c.verified ? <Star className="size-3 text-acid-ink" aria-label="Verified: top 500 by market cap" /> : <span className="text-xs text-warn">unverified</span>}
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

function GnoAccount() {
  const address = useMyGnoAddress()
  return (
    <Panel className="lg:col-span-3" label="Your Gno account, mainnet" aside={<Globe className="size-3.5 text-dim" />}>
      <div className="flex flex-wrap items-center gap-3 px-5 py-4 text-sm">
        <TokenLogo symbol="GNOT" className="size-8" />
        {address ? <CopyText value={address} display={address} className="min-w-0 flex-1 text-xs [overflow-wrap:anywhere]" /> : <p className="min-w-0 flex-1 text-dim">Made on your phone from your fingerprint or face.</p>}
        <Link to={address ? '/app/gno' : '/app/receive?net=gno'} className="font-medium underline underline-offset-4">{address ? 'Open' : 'Make my Gno wallet'}</Link>
      </div>
    </Panel>
  )
}

function SuiAccount() {
  const { home, reload } = useSuiHome()
  const [network, setNetwork] = useState<string | undefined>()
  const [to, setTo] = useState('')
  const [amount, setAmount] = useState('')
  const [sending, setSending] = useState<{ to: string; asset: SuiAsset; amount: string; from: 'shared' | 'legacy'; fromAddress?: string } | null>(null)
  const profiles = useChainProfiles()
  const profile = profileOf(profiles, 'sui', network)
  const [coin, setCoin] = useState<'SUI' | 'USDC'>('SUI')
  useEffect(() => {
    sui.config().then((c) => setNetwork(c.network), () => {})
  }, [])
  if (!home?.enabled || !home.address) return null
  const okTo = /^0x[0-9a-fA-F]{64}$/.test(to.trim())
  const b = home.balances
  return (
    <Panel className="lg:col-span-3" label={`Your Sui account, ${network ?? ''}`} aside={<Globe className="size-3.5 text-dim" />}>
      <div className="grid gap-5 p-5 md:grid-cols-2">
        <div className="space-y-2 text-sm">
          <p className="text-dim">One Sui address for all your devices: each of your sign-in devices can send from it on its own. The gas is a small fee taken from what you send.</p>
          <CopyText value={home.address} display={short(home.address)} />
          <p className="font-mono">
            {+b.SUI} SUI{Number(b.USDC) > 0 ? `, ${+b.USDC} USDC` : ''}
          </p>
          {home.earlier.map((e) => (
            <EarlierSui key={e.address} e={e} myKey={home.myKey} onMove={(asset, amount) => setSending({ to: home.address!, asset, amount, from: 'legacy', fromAddress: e.address })} />
          ))}
          {profile && protections(profile).none.length > 0 && (
            <p className="text-xs text-dim">
              Not on Sui: {protections(profile).none.map((c) => CAPABILITY_LABEL[c].toLowerCase()).join(', ')}. Klyro does not check them for Sui either.
            </p>
          )}
        </div>
        {sending ? (
          <SuiSend
            to={sending.to}
            asset={sending.asset}
            amount={sending.amount}
            from={sending.from}
            fromAddress={sending.fromAddress}
            onCancel={() => setSending(null)}
            onSent={() => {
              setSending(null)
              setAmount('')
              setTo('')
              setTimeout(reload, 2000)
            }}
          />
        ) : profile && !canSend(profile) ? (
          <p className="self-center text-sm text-dim" role="status">
            {profile.enabled ? 'Sending from Sui is not available on this Klyro server.' : `Sending on Sui is paused by Klyro${profile.pausedReason ? `: ${profile.pausedReason}` : ''}. Your funds stay in this address.`}
          </p>
        ) : !home.canSend ? (
          <p className="self-center text-sm text-dim" role="status">
            This device's sign-in is not one of your wallet's sign-in devices, so it cannot send from this account. You can still receive here.
          </p>
        ) : (
          <div className="space-y-3">
            <FromChips value={coin} onChange={(k) => setCoin(k as 'SUI' | 'USDC')} coins={(['SUI', 'USDC'] as const).map((a) => ({ key: a, symbol: a, network: 'Sui', balance: b[a] ?? 0 }))} />
            <AmountPad asset={coin} value={amount} onChange={setAmount} have={b[coin]} most={maxSpend(b[coin] ?? '0', coin, 'sui')} />
            <TheyReceive value={coin} options={['SUI', 'USDC']} onChange={(k) => setCoin(k as 'SUI' | 'USDC')} />
            <Field label="To address" placeholder="0x… (64 hex)" value={to} onChange={(e) => setTo(e.target.value)} hint={to && !okTo ? (detectChains(to.trim()).length ? `That looks like a ${detectChains(to.trim()).map((c) => CHAINS[c].name).join(' or ')} address, not Sui.` : 'Not a Sui address.') : undefined} />
            <Button className="w-full" disabled={!okTo || !(Number(amount) > 0)} onClick={() => setSending({ to: to.trim(), asset: coin, amount, from: 'shared' })}>
              Review
            </Button>
          </div>
        )}
      </div>
    </Panel>
  )
}

/**
 * An earlier Sui address of the wallet (before a device or guardian changed) that still holds funds:
 * moved into the current account by one of its devices, or after a recovery by its guardians together.
 */
function EarlierSui({ e, myKey, onMove }: { e: SuiHome['earlier'][number]; myKey: string | null; onMove: (asset: SuiAsset, amount: string) => void }) {
  const [asking, setAsking] = useState<string | null>(null)
  const [links, setLinks] = useState<Record<string, string>>(() => Object.fromEntries(e.rescues.map((r) => [r.asset, `${location.origin}/app/guardian?rescue=${r.id}`])))
  const assets = (['SUI', 'USDC'] as const).filter((a) => Number(e.balances[a]) > 0)
  // The first passkey's own address can be moved only by that passkey; a multisig by any of its devices.
  const here = e.plan ? !!myKey && e.plan.devices.includes(myKey) : true
  const ask = async (asset: SuiAsset) => {
    const wallet = myAddress()
    if (!wallet) return
    setAsking(asset)
    try {
      const r = await sui.rescue(wallet, e.address, asset)
      setLinks((l) => ({ ...l, [asset]: `${location.origin}/app/guardian?rescue=${r.id}` }))
    } catch (err) {
      toast.error('Not sent', (err as Error).message)
    } finally {
      setAsking(null)
    }
  }
  return (
    <div className="space-y-2 rounded-xl border border-acid/40 bg-acid/10 p-3">
      <p>
        {assets.map((a) => `${+e.balances[a]} ${a}`).join(' and ')} {assets.length > 1 ? 'are' : 'is'} still at an earlier Sui address of yours ({short(e.address)}).
      </p>
      {e.mover === 'device' ? (
        here ? (
          <div className="flex flex-wrap gap-2">
            {assets.map((a) => (
              <Button key={a} variant="primary" onClick={() => onMove(a, e.balances[a])}>
                Move {+e.balances[a]} {a}
              </Button>
            ))}
          </div>
        ) : (
          <p className="text-xs text-dim">{e.plan ? 'Move it from one of your other devices: this one was not yet part of that address.' : 'Only the device you created your wallet on can move it: the address belongs to that passkey.'}</p>
        )
      ) : e.mover === 'guardians' ? (
        <div className="space-y-2">
          <p className="text-xs text-dim">None of your devices can move it any more, so your guardians move it for you: {e.plan?.threshold} of them must approve. It can only go into your Sui account.</p>
          {assets.map((a) =>
            links[a] ? (
              <div key={a} className="space-y-1">
                <p className="text-xs">Send this link to your guardians ({a}):</p>
                <CopyText value={links[a]} display={links[a].replace(/^https?:\/\//, '')} className="text-xs" />
              </div>
            ) : (
              <Button key={a} variant="primary" disabled={asking === a} onClick={() => ask(a)}>
                Ask guardians to move {+e.balances[a]} {a}
              </Button>
            ),
          )}
        </div>
      ) : (
        <p className="text-xs text-dim">No device or guardian of that address is still yours, so it cannot be moved.</p>
      )}
    </div>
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
          Your fingerprint or face also owns a {data.wallet} on Base: the same address on Base and Base Sepolia, known before it is deployed. You can receive ETH and USDC there now.{' '}
          {canSend(base) ? 'You can send from it with your fingerprint or face.' : "Sending from it needs a bundler and gas, which this Klyro server doesn't run yet."}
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
                  {n.balances?.ETH} ETH, {n.balances?.USDC} USDC, {n.deployed ? 'deployed' : 'not deployed yet (deploys with its first transaction)'}
                </p>
              )}
            </li>
          ))}
        </ul>
      </div>
    </Panel>
  )
}

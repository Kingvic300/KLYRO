/** Receive: your Klyro ID, an address for any coin and network, or a code for a set amount. */
import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { AnimatePresence } from 'motion/react'
import { Modal } from '../../components/Modal'
import { SignInPrompt, StellarGate, usePrivate } from '../../components/StellarGate'
import { ReceiveId } from '../../components/KlyroId'
import { ids } from '../../lib/ids'
import { useStarknetState } from '../../components/StarknetState'
import { useSuiHome } from '../../components/SuiSend'
import { NetworkLogo, TokenLogo } from '../../components/TokenLogo'
import { PageHead, Panel, Segmented, SkeletonPanel, cx } from '../../components/ui'
import { Check, ChevronDown, Search } from 'lucide-react'
import { btc, evmWallet, myAddress, receiveCrypto, type EvmNetwork, type ReceiveSource } from '../../lib/stellar'
import { ReceiveFlow } from './CrossChain'
import { BitcoinCard } from './Bitcoin'
import { AskAmount, ChainReceive, MoneyIn, StarknetReceive, StellarDeposit } from './ReceiveStellar'

// Loaded only when Gno is picked: its chain client is large.
const GnoCard = lazy(() => import('./Gno').then((m) => ({ default: m.GnoCard })))

type Tab = 'id' | 'address' | 'amount'

/**
 * Receive: one screen, three ways to be paid. Someone on Klyro uses the Klyro ID, an exchange or another wallet needs an
 * address for the right coin and network, and a set amount makes a code the payer only confirms. Paying in from a bank is
 * Buy, its own page.
 */
export default function AddMoney() {
  const [params] = useSearchParams()
  // Old links to the bank tab now go to Buy.
  if (params.get('from') === 'bank') return <Navigate to="/app/buy" replace />
  return (
    <>
      <PageHead title="Receive">Share your Klyro ID with people on Klyro. Use an address for an exchange or another wallet. To pay in from a Nigerian bank, use Buy.</PageHead>
      <StellarGate>
        <Ways />
      </StellarGate>
    </>
  )
}

function Ways() {
  const [params, setParams] = useSearchParams()
  const me = usePrivate((a) => ids.mine(a))
  const address = myAddress()!
  const from = params.get('from')
  // A link to a network means an address; ?from=wallet and ?from=friend are links from before the Klyro ID.
  const asked: Tab | null = params.get('net') || from === 'wallet' || from === 'address' ? 'address' : from === 'friend' || from === 'amount' ? 'amount' : from === 'id' ? 'id' : null
  const settled = !!me.data || me.needsSignIn || !!me.error
  const hasId = me.data?.id?.status === 'active'
  // Without an ID yet, the address is the thing that works now.
  const tab: Tab = asked ?? (settled && !hasId ? 'address' : 'id')
  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <div className="min-w-0 space-y-4">
        <Segmented<Tab>
          value={tab}
          onChange={(t) => setParams({ from: t }, { replace: true })}
          options={[
            { value: 'id', label: 'Klyro ID' },
            { value: 'address', label: 'Address' },
            { value: 'amount', label: 'Set amount' },
          ]}
        />
        {tab === 'address' ? (
          <>
            {me.data && !me.data.id && <ReceiveId me={me.data} address={address} />}
            <FromWallet />
          </>
        ) : tab === 'amount' ? (
          <AskAmount />
        ) : me.needsSignIn ? (
          <Panel>
            <SignInPrompt onSignIn={me.signIn} what="your Klyro ID" />
          </Panel>
        ) : me.error ? (
          <Panel>
            <p className="p-5 text-sm text-dim">{me.error} You can still be paid at your address.</p>
          </Panel>
        ) : !me.data ? (
          <SkeletonPanel rows={6} />
        ) : me.data.id && !hasId ? (
          <Panel>
            <p className="p-5 text-sm text-dim">
              {me.data.id.id} is suspended, so nobody can pay you by it. Your addresses still work.{' '}
              <Link to="/app/support" className="font-medium text-fg underline underline-offset-2">
                Write to support
              </Link>
            </p>
          </Panel>
        ) : (
          <ReceiveId me={me.data} address={address} />
        )}
      </div>
      <MoneyIn />
    </div>
  )
}

interface Route {
  /** 'stellar' | 'starknet' | 'sui' for the wallet's own addresses, else the converter's asset id. */
  id: string
  symbol: string
  network: string
  /** Lands as sent, in the wallet's own account on that network; otherwise converted to USDC on the way in. */
  direct: boolean
}

/**
 * Another wallet or an exchange: pick the coin, then the network it's sent on. Stellar, Starknet and Sui
 * pay this account directly; anything else gets a one-time address that converts it to dollars on the way in.
 */
function FromWallet() {
  const [params] = useSearchParams()
  const sn = useStarknetState().state
  const suiAddress = useSuiHome().home?.address
  const [sources, setSources] = useState<ReceiveSource[]>([])
  // Bitcoin held in this wallet (its key made from the passkey), when this deployment has it on.
  const [btcOn, setBtcOn] = useState(false)
  const me = myAddress()
  useEffect(() => {
    if (me) btc.get(me).then((w) => setBtcOn(w.enabled), () => {})
  }, [me])
  // Ethereum, Base and Monad: one wallet address on all three, with each network's own coin and USDC.
  const [evm, setEvm] = useState<{ address: string; networks: EvmNetwork[] } | null>(null)
  useEffect(() => {
    if (!me) return
    evmWallet
      .config()
      .then(async (c) => {
        if (!c.enabled || !c.networks?.length) return
        const h = await evmWallet.home(me)
        setEvm({ address: h.address, networks: c.networks })
      })
      .catch(() => {})
  }, [me])
  useEffect(() => {
    receiveCrypto.options().then((o) => setSources(o.available ? o.sources : []), () => {})
  }, [])
  const routes: Route[] = [
    ...['USDC', 'XLM'].map((symbol) => ({ id: 'stellar', symbol, network: 'Stellar', direct: true })),
    ...(sn ? ['USDC', 'STRK', 'ETH'].map((symbol) => ({ id: 'starknet', symbol, network: 'Starknet', direct: true })) : []),
    ...(suiAddress ? ['USDC', 'SUI'].map((symbol) => ({ id: 'sui', symbol, network: 'Sui', direct: true })) : []),
    ...(evm ? evm.networks.flatMap((n) => [{ id: `evm:${n.id}:native`, symbol: n.native, network: n.name, direct: true }, { id: `evm:${n.id}:usdc`, symbol: 'USDC', network: n.name, direct: true }]) : []),
    { id: 'gno', symbol: 'GNOT', network: 'Gno', direct: true },
    ...(btcOn ? [{ id: 'btc', symbol: 'BTC', network: 'Bitcoin', direct: true }] : []),
    // With a Bitcoin wallet, Bitcoin arrives as Bitcoin: the convert-to-USDC route for it is hidden.
    ...sources
      .filter((s) => !(btcOn && s.symbol.toUpperCase() === 'BTC' && s.chainName === 'Bitcoin'))
      // A coin the wallet takes directly on a network is not also offered as a convert-to-USDC route there.
      .filter((s) => !evm?.networks.some((n) => n.name === s.chainName && (s.symbol.toUpperCase() === n.native || s.symbol.toUpperCase() === 'USDC')))
      .map((s) => ({ id: s.assetId, symbol: s.symbol.toUpperCase(), network: s.chainName, direct: false })),
  ]
  // Coins in a steady order: dollars first, then by how many networks carry them.
  const count = (sym: string) => routes.filter((r) => r.symbol === sym).length
  const coins = [...new Set(routes.map((r) => r.symbol))].sort((x, y) => (x === 'USDC' ? -1 : y === 'USDC' ? 1 : count(y) - count(x) || x.localeCompare(y)))

  // ?net=sui (from the wallet menu) opens that network once it has loaded; USDC is on all three.
  const [coin, setCoin] = useState(params.get('net') === 'btc' ? 'BTC' : params.get('net') === 'gno' ? 'GNOT' : 'USDC')
  const [pick, setPick] = useState(params.get('net') ?? 'stellar')
  const [query, setQuery] = useState('')
  const onCoin = routes.filter((r) => r.symbol === coin)
  const chosen = onCoin.find((r) => r.id === pick) ?? onCoin[0]
  const [open, setOpen] = useState<'coin' | 'network' | null>(null)
  const close = useCallback(() => (setOpen(null), setQuery('')), [])
  const has = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase())
  const chooseCoin = (c: string) => {
    setCoin(c)
    setPick(routes.find((r) => r.symbol === c)?.id ?? 'stellar')
    close()
  }
  const shownCoins = coins.filter(has)
  const nets = onCoin.filter((r) => has(r.network))
  const sections = [
    { title: 'Arrives as you sent it', rows: nets.filter((r) => r.direct) },
    { title: 'Turned into USDC on the way in', rows: nets.filter((r) => !r.direct) },
  ].filter((x) => x.rows.length)

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:gap-3">
        <PickButton label="Coin" value={coin} logo={<TokenLogo symbol={coin} className="size-9" />} onClick={() => setOpen('coin')} />
        <PickButton label="Network" value={chosen?.network ?? 'Pick one'} logo={chosen && <NetworkLogo network={chosen.network} className="size-9" />} onClick={() => setOpen('network')} />
      </div>
      <AnimatePresence>
        {open && (
          <Modal title={open === 'coin' ? 'Which coin is being sent?' : `Which network is the ${coin} on?`} sub={open === 'network' ? 'It must match what the sender picks, or the money can be lost.' : undefined} onClose={close}>
            {(open === 'coin' ? coins : onCoin).length > 8 && (
              <label className="mx-6 mt-2 flex h-11 items-center gap-2 rounded-2xl border border-line-strong px-4 focus-within:border-acid-ink">
                <Search className="size-4 shrink-0 text-dim" />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" aria-label={open === 'coin' ? 'Find a coin' : 'Find a network'} className="w-full min-w-0 bg-transparent text-sm focus:outline-none" />
              </label>
            )}
            <div className="space-y-4 px-3 pt-3 pb-4">
              {open === 'coin'
                ? shownCoins.length > 0 && (
                    <div>
                      {shownCoins.map((c) => {
                        const on = routes.filter((r) => r.symbol === c)
                        return <PickRow key={c} on={c === coin} logo={<TokenLogo symbol={c} className="size-10" />} title={c} sub={on.length === 1 ? `On ${on[0]!.network}` : `On ${on.length} networks`} onClick={() => chooseCoin(c)} />
                      })}
                    </div>
                  )
                : sections.map((x) => (
                    <div key={x.title}>
                      <p className="px-3 pb-1 text-xs font-medium text-dim">{x.title}</p>
                      {x.rows.map((r) => (
                        <PickRow key={r.id} on={chosen?.id === r.id} logo={<NetworkLogo network={r.network} className="size-10" />} title={r.network} sub={r.direct ? 'Your own address there' : 'A one-time address'} onClick={() => (setPick(r.id), close())} />
                      ))}
                    </div>
                  ))}
              {!(open === 'coin' ? shownCoins : nets).length && <p className="px-3 py-4 text-sm text-dim">Nothing matches "{query}".</p>}
            </div>
          </Modal>
        )}
      </AnimatePresence>

      {!chosen ? null : chosen.id === 'stellar' ? (
        <StellarDeposit />
      ) : chosen.id === 'starknet' && sn ? (
        <StarknetReceive address={sn.address} />
      ) : chosen.id.startsWith('evm:') && evm ? (
        <ChainReceive chain={chosen.network} address={evm.address} assets={[evm.networks.find((n) => n.name === chosen.network)?.native ?? chosen.symbol, 'USDC']} others={evm.networks.filter((n) => n.name !== chosen.network).map((n) => n.name).join(', ')} />
      ) : chosen.id === 'btc' && btcOn ? (
        <BitcoinCard />
      ) : chosen.id === 'gno' ? (
        <Suspense fallback={<SkeletonPanel />}>
          <GnoCard />
        </Suspense>
      ) : chosen.id === 'sui' && suiAddress ? (
        <ChainReceive chain="Sui" address={suiAddress} assets={['SUI', 'USDC']} others="Ethereum, Base, Stellar" />
      ) : (
        <ReceiveFlow key={chosen.id} source={chosen.id} />
      )}
    </div>
  )
}

/** What is chosen now, and the way to change it. */
function PickButton({ label, value, logo, onClick }: { label: string; value: string; logo: ReactNode; onClick: () => void }) {
  return (
    <button type="button" aria-haspopup="dialog" onClick={onClick} className="flex min-w-0 items-center gap-2.5 rounded-2xl border border-line bg-panel p-2.5 text-left transition-colors hover:border-line-strong sm:gap-3 sm:p-3">
      {logo}
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block text-xs text-dim">{label}</span>
        <span className="block truncate font-semibold">{value}</span>
      </span>
      <ChevronDown className="size-4 shrink-0 text-dim" />
    </button>
  )
}

function PickRow({ on, logo, title, sub, onClick }: { on: boolean; logo: ReactNode; title: string; sub: string; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={cx('flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition-colors', on ? 'bg-raise' : 'hover:bg-raise/60')}>
      {logo}
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate font-medium">{title}</span>
        <span className="block truncate text-sm text-dim">{sub}</span>
      </span>
      {on && <Check className="size-4 shrink-0 text-acid-ink" />}
    </button>
  )
}

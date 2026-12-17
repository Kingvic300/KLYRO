import { lazy, Suspense, useEffect, useState } from 'react'
import { Navigate, useSearchParams } from 'react-router-dom'
import { DoneButton } from '../../components/DoneButton'
import { StellarGate } from '../../components/StellarGate'
import { useStarknetState } from '../../components/StarknetState'
import { useSuiHome } from '../../components/SuiSend'
import { NetworkLogo, TokenLogo } from '../../components/TokenLogo'
import { PageHead, Panel, Segmented, SkeletonPanel, cx } from '../../components/ui'
import { Check, Search } from 'lucide-react'
import { btc, evmWallet, myAddress, receiveCrypto, type EvmNetwork, type ReceiveSource } from '../../lib/stellar'
import { ReceiveFlow } from './CrossChain'
import { BitcoinCard } from './Bitcoin'
import { AskAmount, ChainReceive, MoneyIn, StarknetReceive, StellarDeposit } from './ReceiveStellar'

// Loaded only when Gno is picked: its chain client is large.
const GnoCard = lazy(() => import('./Gno').then((m) => ({ default: m.GnoCard })))

type From = 'wallet' | 'friend'

/**
 * Receive: one place for every way money comes in. People pick where the money comes from, never a route:
 * another wallet or exchange (any network), or a friend. Paying from a bank is Buy, its own page. It all lands as dollars (USDC).
 */
export default function AddMoney() {
  const [params, setParams] = useSearchParams()
  const from: From = params.get('from') === 'friend' && !params.get('net') ? 'friend' : 'wallet'
  const setFrom = (f: From) => setParams({ from: f }, { replace: true })
  // Old links to the bank tab now go to Buy.
  if (params.get('from') === 'bank') return <Navigate to="/app/buy" replace />
  return (
    <>
      <PageHead title="Receive">Pick where it's coming from. Whatever you send arrives in your account as dollars. To pay from a Nigerian bank, use Buy.</PageHead>
      <StellarGate>
        <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-4">
            <Segmented<From>
              value={from}
              onChange={setFrom}
              options={[
                { value: 'wallet', label: 'From a wallet' },
                { value: 'friend', label: 'From a friend' },
              ]}
            />
            {from === 'wallet' ? <FromWallet /> : <AskAmount />}
          </div>
          <div className="min-w-0">
            <MoneyIn />
          </div>
        </div>
        <DoneButton />
      </StellarGate>
    </>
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
  const shown = onCoin.filter((r) => r.network.toLowerCase().includes(query.trim().toLowerCase()))
  const chooseCoin = (c: string) => {
    setCoin(c)
    setQuery('')
    setPick(routes.find((r) => r.symbol === c)?.id ?? 'stellar')
  }

  return (
    <div className="space-y-4">
      <Panel>
        <div className="space-y-5 p-5 sm:p-6">
          <div>
            <p className="mb-2.5 text-sm font-medium">What are you sending?</p>
            <div className="flex flex-wrap gap-2">
              {coins.map((c) => (
                <button
                  key={c}
                  onClick={() => chooseCoin(c)}
                  aria-pressed={c === coin}
                  className={cx('flex h-10 items-center gap-2 rounded-full border pr-3.5 pl-1.5 text-sm font-medium transition-colors', c === coin ? 'border-acid-ink bg-acid/10' : 'border-line hover:border-line-strong')}
                >
                  <TokenLogo symbol={c} className="size-7" />
                  {c}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="mb-2.5 flex items-center justify-between gap-3">
              <p className="text-sm font-medium">On which network?</p>
              {onCoin.length > 8 && (
                <label className="flex h-8 w-40 items-center gap-1.5 rounded-full border border-line px-3 focus-within:border-acid-ink">
                  <Search className="size-3.5 shrink-0 text-dim" />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find" className="w-full min-w-0 bg-transparent text-xs focus:outline-none" aria-label="Find a network" />
                </label>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {shown.map((r) => {
                const on = chosen?.id === r.id
                return (
                  <button
                    key={r.id}
                    onClick={() => setPick(r.id)}
                    aria-pressed={on}
                    className={cx('flex min-w-0 items-center gap-2.5 rounded-2xl border p-2.5 text-left transition-colors', on ? 'border-acid-ink bg-acid/10' : 'border-line hover:border-line-strong')}
                  >
                    <NetworkLogo network={r.network} className="size-8" />
                    <span className="min-w-0 flex-1 leading-tight">
                      <span className="block truncate text-sm font-medium">{r.network}</span>
                      <span className={cx('block truncate text-xs', r.direct ? 'text-mint' : 'text-dim')}>{r.direct ? 'Direct' : r.symbol === 'USDC' ? 'Arrives as USDC' : 'Converted to USDC'}</span>
                    </span>
                    {on && <Check className="size-4 shrink-0 text-acid-ink" />}
                  </button>
                )
              })}
              {!shown.length && <p className="col-span-full py-3 text-sm text-dim">No network matches "{query}".</p>}
            </div>
          </div>
        </div>
      </Panel>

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

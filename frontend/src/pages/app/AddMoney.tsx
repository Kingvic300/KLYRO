/** Receive: an address for any coin and network, your Klyro ID, or a code for a set amount. */
import { injFromEvm } from '../../lib/injective'
import { lazy, Suspense, useEffect, useState } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { CoinNetwork, type CoinRoute } from '../../components/CoinNetwork'
import { SignInPrompt, StellarGate, usePrivate } from '../../components/StellarGate'
import { MyAddresses } from '../../components/MyAddresses'
import { ReceiveId } from '../../components/KlyroId'
import { ids } from '../../lib/ids'
import { useStarknetState } from '../../components/StarknetState'
import { useSuiHome } from '../../components/SuiSend'
import { PageHead, Panel, Segmented, SkeletonPanel } from '../../components/ui'
import { btc, sol, evmCoins, evmWallet, myAddress, receiveCrypto, type EvmNetwork, type ReceiveSource } from '../../lib/stellar'
import { ReceiveFlow } from './CrossChain'
import { SolanaCard } from '../../components/SolanaCard'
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
      <PageHead title="Receive">Use an address for an exchange or another wallet. People on Klyro can pay your Klyro ID, and its link works from any wallet. To pay in from a Nigerian bank, use Buy.</PageHead>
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
  // The address comes first: other wallets can't read a typed Klyro ID yet. ?from=friend is a link from before the ID.
  const tab: Tab = params.get('net') ? 'address' : from === 'id' ? 'id' : from === 'friend' || from === 'amount' ? 'amount' : 'address'
  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <div className="min-w-0 space-y-4">
        <Segmented<Tab>
          value={tab}
          onChange={(t) => setParams({ from: t }, { replace: true })}
          options={[
            { value: 'address', label: 'Address' },
            { value: 'id', label: 'Klyro ID' },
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
        ) : me.data.id && me.data.id.status !== 'active' ? (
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
  const [btcAddress, setBtcAddress] = useState('')
  const me = myAddress()
  useEffect(() => {
    if (me) btc.get(me).then((w) => (setBtcOn(w.enabled), setBtcAddress(w.enabled ? (w.address ?? '') : '')), () => {})
  }, [me])
  const [solana, setSolana] = useState<{ on: boolean; address: string | null }>({ on: false, address: null })
  useEffect(() => {
    if (me) sol.get(me).then((w) => setSolana({ on: w.enabled, address: w.address }), () => {})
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
  const own: CoinRoute[] = [
    ...['USDC', 'XLM'].map((symbol) => ({ id: 'stellar', symbol, network: 'Stellar', direct: true })),
    ...(sn ? ['USDC', 'STRK', 'ETH'].map((symbol) => ({ id: 'starknet', symbol, network: 'Starknet', direct: true })) : []),
    ...(suiAddress ? ['USDC', 'SUI'].map((symbol) => ({ id: 'sui', symbol, network: 'Sui', direct: true })) : []),
    ...(evm ? evm.networks.flatMap((n) => evmCoins(n).map((c) => ({ id: `evm:${n.id}:${c.asset.toLowerCase()}`, symbol: c.symbol, network: n.name, direct: true }))) : []),
    { id: 'gno', symbol: 'GNOT', network: 'Gno', direct: true },
    ...(btcOn ? [{ id: 'btc', symbol: 'BTC', network: 'Bitcoin', direct: true }] : []),
    ...(solana.on ? ['SOL', 'USDC', 'USDT'].map((symbol) => ({ id: 'sol', symbol, network: 'Solana', direct: true })) : []),
    // Picking a coin opens its first network. USDT on Base can't be swapped or cashed out, so it comes last.
  ].sort((a, b) => Number(a.id === 'evm:base:usdt') - Number(b.id === 'evm:base:usdt'))
  const routes = [
    ...own,
    // A coin the wallet takes directly on a network is not also offered as a convert-to-USDC route there. USDT on Solana is
    // offered both ways: held there it needs SOL to move, which somebody paid from an exchange may not have.
    ...sources.map((x) => ({ id: x.assetId, symbol: x.symbol.toUpperCase(), network: x.chainName, direct: false })).filter((x) => (x.symbol === 'USDT' && x.network === 'Solana') || !own.some((o) => o.symbol === x.symbol && o.network === x.network)),
  ]

  // ?net=sui (from the wallet menu) opens that network once it has loaded; USDC is on all three.
  const [coin, setCoin] = useState(params.get('net') === 'btc' ? 'BTC' : params.get('net') === 'gno' ? 'GNOT' : params.get('net') === 'sol' ? 'SOL' : 'USDC')
  const [pick, setPick] = useState(params.get('net') ?? 'stellar')
  const onCoin = routes.filter((r) => r.symbol === coin)
  const chosen = onCoin.find((r) => r.id === pick) ?? onCoin[0]
  /** The network chosen, when people pay its fee themselves. */
  const gasNet = evm?.networks.find((n) => n.userGas && chosen?.id.startsWith(`evm:${n.id}:`))

  return (
    <div className="space-y-4">
      <MyAddresses
        list={[
          ...(me ? [{ network: 'Stellar', address: me, takes: 'USDC and XLM' }] : []),
          ...(evm ? evm.networks.map((n) => ({ network: n.name, address: n.id === 'injective' ? injFromEvm(evm.address) : evm.address, takes: n.usdt ? `USDC, USDT, ${n.native}` : `USDC and ${n.native}` })) : []),
          ...(suiAddress ? [{ network: 'Sui', address: suiAddress, takes: 'USDC and SUI' }] : []),
          ...(sn ? [{ network: 'Starknet', address: sn.address, takes: 'USDC, STRK and ETH' }] : []),
          ...(btcAddress ? [{ network: 'Bitcoin', address: btcAddress, takes: 'BTC' }] : []),
          ...(solana.address ? [{ network: 'Solana', address: solana.address, takes: 'SOL, USDC and USDT' }] : []),
        ]}
      />
      <CoinNetwork routes={routes} coin={coin} chosen={chosen} onChange={(c, id) => (setCoin(c), setPick(id))} directNote="Your own address there" />
      {gasNet && <p className="text-sm text-dim">{gasNet.name} charges its own fee in {gasNet.native}. You need a little {gasNet.native} there to send from it later, and Send can top it up for you.</p>}

      {!chosen ? null : chosen.id === 'stellar' ? (
        <StellarDeposit />
      ) : chosen.id === 'starknet' && sn ? (
        <StarknetReceive address={sn.address} />
      ) : chosen.id.startsWith('evm:') && evm ? (
        <ChainReceive chain={chosen.network} address={chosen.network === 'Injective' ? injFromEvm(evm.address) : evm.address} also={chosen.network === 'Injective' ? evm.address : undefined} assets={evmCoins(evm.networks.find((n) => n.name === chosen.network)!).map((c) => c.symbol).reverse()} others={evm.networks.filter((n) => n.name !== chosen.network).map((n) => n.name).join(', ')} />
      ) : chosen.id === 'btc' && btcOn ? (
        <BitcoinCard />
      ) : chosen.id === 'sol' && solana.on ? (
        <SolanaCard />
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

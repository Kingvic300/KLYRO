/**
 * Paying a Stellar address with money held on another network (Base, Monad, Ethereum, Sui or Solana). The coin goes to a one-time address,
 * becomes USDC, and Klyro passes it to the person. If they can't take it by then, it lands in the sender's own balance.
 */
import { PayingFrom, TheyReceive } from './SendCard'
import { AmountPad, Money, useMoney } from './Money'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { CheckCircle2 } from 'lucide-react'
import { maxSpend } from '../lib/max'
import { evmCoins, evmWallet, myAddress, sameToken, receiveCrypto, short, type EvmAsset, type EvmNetwork, type ReceiveOrder, type ReceiveSource } from '../lib/stellar'
import { useStore } from '../lib/store'
import { bridgeWait } from '../lib/wait'
import { EvmPay } from './EvmPay'
import { usePrivate } from './StellarGate'
import { SuiSend, useSuiHome, type SuiAsset } from './SuiSend'
import { SolPay, useSolWallet } from './SolPay'
import { parseSolAddress, type SolAsset } from '../lib/solTx'
import { SwapSteps } from './SwapSteps'
import { Busy, Spin } from './Spin'
import { TokenLogo } from './TokenLogo'
import { Button } from './ui'

export interface FarCoin {
  key: string
  symbol: string
  /** The network's name on screen, and its id in lib/max. */
  chainName: string
  where: string
  balance: string
  source: ReceiveSource
  /** This wallet's own address there: where a refund goes. */
  from: string
  /** Missing on Sui and Solana. */
  network?: EvmNetwork
  /** What the wallet there calls it. Missing on Sui and Solana. */
  asset?: EvmAsset
  /** Only by hand: this device can't sign there, or there is no SOL for the fee. */
  byHand?: boolean
}

export const BRIDGE_CHAIN: Record<string, string> = { ethereum: 'eth', base: 'base', monad: 'monad', arbitrum: 'arb', optimism: 'op' }

/** The coins this wallet holds on other networks that can pay a Stellar address. */
export function useFarCoins() {
  const sol = useSolWallet()
  const evm = usePrivate((a) => evmWallet.home(a))
  const { home: sui, reload: reloadSui } = useSuiHome()
  const [nets, setNets] = useState<EvmNetwork[]>([])
  const [sources, setSources] = useState<ReceiveSource[]>([])
  useEffect(() => {
    evmWallet.config().then((c) => setNets(c.enabled ? (c.networks ?? []) : []), () => {})
    receiveCrypto.options().then((o) => setSources(o.available ? o.sources : []), () => {})
  }, [])
  const coins: FarCoin[] = []
  const add = (chain: string, symbol: string, balance: string | undefined, rest: Omit<FarCoin, 'key' | 'symbol' | 'balance' | 'source'>) => {
    const source = sources.find((s) => s.chain === chain && s.symbol === symbol && (!rest.network || sameToken(s, rest.network)))
    if (source && Number(balance ?? 0) > 0) coins.push({ key: `${chain}-${symbol}`, symbol, balance: balance!, source, ...rest })
  }
  for (const n of nets)
    for (const { asset, symbol } of evmCoins(n)) add(BRIDGE_CHAIN[n.id] ?? '', symbol, evm.data?.networks.find((x) => x.id === n.id)?.balances?.[symbol], { chainName: n.name, where: n.id, from: evm.data?.address ?? '', network: n, asset })
  if (sui?.canSend && sui.address) for (const symbol of ['USDC', 'SUI']) add('sui', symbol, sui.balances[symbol], { chainName: 'Sui', where: 'sui', from: sui.address })
  for (const c of sol.coins) add('sol', c.asset, c.balance, { chainName: 'Solana', where: 'sol', from: c.address, byHand: !sol.ready })
  // INJ goes by its own road (InjSwap), so it is not one of the bridge's coins.
  const injNet = nets.find((n) => n.id === 'injective')
  const injBalance = evm.data?.networks.find((x) => x.id === 'injective')?.balances?.INJ ?? '0'
  const inj = injNet && evm.data && Number(injBalance) > 0 ? { network: injNet, balance: injBalance, from: evm.data.address } : null
  return { coins, inj, needsSignIn: evm.needsSignIn, signIn: evm.signIn, reload: () => (void evm.reload(), void reloadSui(), sol.reload()) }
}

/** "Pay from": this wallet's Stellar balance, or a coin it holds somewhere else. */
export function FromPicker({ coins, picked, stellar, auto, note, onPick }: { coins: FarCoin[]; picked: string | null; stellar: string; /** Klyro is choosing. */ auto: boolean; note?: string; /** Null: the Stellar balance. Undefined: Klyro chooses again. */ onPick: (key: string | null | undefined) => void }) {
  return (
    <PayingFrom
      value={picked ?? ''}
      auto={auto}
      note={note}
      onChange={(k) => onPick(k === null ? undefined : k || null)}
      coins={[{ key: '', symbol: 'USDC', network: 'Stellar', title: 'Klyro balance', detail: stellar }, ...coins.map((c) => ({ key: c.key, symbol: c.symbol, network: c.chainName, balance: c.balance }))]}
    />
  )
}

/** `to`: the Stellar address, with an exchange's memo already in it. */
export function PayFrom({ coin, to, name, start = '', blocked, onSent }: { coin: FarCoin; to: string; name: string; /** An amount already typed. */ start?: string; blocked?: string; onSent: (o: ReceiveOrder) => void }) {
  const wallet = myAddress()!
  const browserKey = useStore((s) => (s.account?.passkey ?? s.stellarPasskey)?.kind === 'browser')
  const [amount, setAmount] = useState(start)
  const money = useMoney(coin.symbol)
  const [price, setPrice] = useState<{ netUsdc: string; minNetUsdc: string } | Error | null>(null)
  const [order, setOrder] = useState<{ order: ReceiveOrder; firstTime?: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const onSol = coin.where === 'sol'
  const most = maxSpend(coin.balance, coin.symbol, coin.where)
  const decimals = Math.min(coin.source.decimals, 9)
  const ok = new RegExp(`^\\d{1,12}(\\.\\d{1,${decimals}})?$`).test(amount) && Number(amount) > 0 && Number(amount) <= Number(most)
  const ask = { sourceAsset: coin.source.assetId, amount, refundTo: coin.from, payTo: to }
  useEffect(() => {
    setPrice(null)
    setProblem('')
    if (!ok || blocked) return
    let live = true
    const t = setTimeout(() => receiveCrypto.price(wallet, ask).then((r) => live && setPrice(r.price), (e: Error) => live && setPrice(e)), 500)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [amount, ok, blocked, to, coin.key, wallet]) // eslint-disable-line react-hooks/exhaustive-deps

  const review = async () => {
    setBusy(true)
    setProblem('')
    try {
      const r = await receiveCrypto.create(wallet, ask)
      const o = r.order
      // What came back must be this payment: this person, this amount, and refunds to this wallet.
      if (o.payTo !== to || (onSol ? o.refundTo !== coin.from : o.refundTo.toLowerCase() !== coin.from.toLowerCase()) || Number(o.amount) !== Number(amount) || o.deposit.memo || !(onSol ? parseSolAddress(o.deposit.address) : (coin.network ? /^0x[0-9a-fA-F]{40}$/ : /^0x[0-9a-fA-F]{64}$/).test(o.deposit.address)))
        throw new Error('The quote did not match this payment. Nothing was sent.')
      setOrder(r)
    } catch (e) {
      setProblem((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (order) {
    const o = order.order
    const what = `${name} gets about ${o.netUsdc} USDC on Stellar, at least ${o.minNetUsdc}, after Klyro's fee. If the swap can't finish, your ${coin.symbol} goes back to your ${coin.chainName} wallet.`
    const props = { to: o.deposit.address, amount, onCancel: () => setOrder(null) }
    return (
      <div className="space-y-3">
        {order.firstTime && <p className="rounded-xl bg-warn/10 px-3.5 py-3 text-sm text-warn">First payment to {short(to)}. Check every character of the address.</p>}
        {coin.network ? (
          <EvmPay {...props} network={coin.network} asset={coin.asset!} forWhom={what} onSent={() => onSent(o)} />
        ) : onSol ? (
          <SolPay {...props} from={coin.from} asset={coin.symbol as SolAsset} forWhom={what} onSent={() => onSent(o)} />
        ) : (
          <>
            <p className="text-sm">{what}</p>
            <SuiSend {...props} asset={coin.symbol as SuiAsset} onSent={() => onSent(o)} />
          </>
        )}
      </div>
    )
  }
  return (
    <div className="space-y-4">
      <AmountPad asset={coin.symbol} value={amount} onChange={setAmount} have={coin.balance} most={most} />
      {Number(amount) > Number(most) && <p className="text-xs text-bad">You can send up to {money(most, coin.symbol)} after the network fee.</p>}
      <TheyReceive value="USDC" options={['USDC']} />
      <dl className="divide-y divide-line rounded-2xl bg-raise/60 text-sm">
        <div className="flex items-start justify-between gap-4 px-4 py-2.5">
          <dt className="text-dim">They get</dt>
          <dd className="text-right font-medium">
            {!ok ? '—' : price instanceof Error ? <span className="text-bad">{price.message}</span> : !price ? <Spin className="ml-auto size-4 text-dim" /> : <><Money about amount={price.netUsdc} symbol="USDC" /><span className="block text-xs font-normal text-dim">At least {price.minNetUsdc}, after Klyro's fee</span></>}
          </dd>
        </div>
        <div className="flex justify-between gap-4 px-4 py-2.5">
          <dt className="text-dim">Network fee</dt>
          <dd className="text-dim">{onSol ? 'In SOL, shown before you confirm' : 'Shown before you confirm'}</dd>
        </div>
        <div className="flex justify-between gap-4 px-4 py-2.5">
          <dt className="text-dim">Time</dt>
          <dd className="text-dim">Usually {bridgeWait()}</dd>
        </div>
      </dl>
      <p className="text-xs text-dim">Paid from your own {coin.chainName} wallet. Your Klyro spending limits do not apply there.</p>
      {(blocked || problem || browserKey) && <p role="alert" className="text-sm text-warn">{blocked || problem || `Sending from ${coin.chainName} needs fingerprint or face sign-in. This device uses a browser key.`}</p>}
      <Button variant="primary" className="h-12 w-full text-base" disabled={!ok || busy || !!blocked || browserKey || price instanceof Error} onClick={review}>
        {busy ? <Busy>Getting the final price…</Busy> : 'Review payment'}
      </Button>
    </div>
  )
}

const AT: Partial<Record<ReceiveOrder['status'], number>> = { deposited: 1, processing: 1, received: 2 }
const OVER = ['credited', 'refunded', 'failed', 'expired']

/** Where one of these payments is, until the person has the money. */
export function PayFromProgress({ id, first, name, onDone }: { id: string; first?: ReceiveOrder; name?: string; onDone: () => void }) {
  const [order, setOrder] = useState<ReceiveOrder | null>(first ?? null)
  const over = !!order && OVER.includes(order.status)
  useEffect(() => {
    const wallet = myAddress()
    if (over || !wallet) return
    const look = () => receiveCrypto.get(wallet, id).then((r) => setOrder(r.order), () => {})
    void look()
    const t = setInterval(look, 5_000)
    return () => clearInterval(t)
  }, [over, id])
  if (!order) return <Spin className="mx-auto size-6" />
  const who = name ?? (order.payTo ? short(order.payTo) : 'them')
  return (
    <div className="space-y-4 text-sm">
      <p className="flex items-center gap-3 font-medium">
        <TokenLogo symbol={order.from.symbol} network={order.from.chainName} className="size-9" /> {order.amount} {order.from.symbol} on {order.from.chainName} to {who}
      </p>
      {order.status === 'credited' ? (
        order.paidBack ? (
          <p className="rounded-xl bg-warn/10 px-3.5 py-3 text-warn">{who} could not take USDC, so {order.credited} USDC is in your balance.</p>
        ) : (
          <p className="flex items-center gap-2 rounded-xl bg-mint/10 px-3.5 py-3 font-medium text-mint">
            <CheckCircle2 className="size-5 shrink-0" /> {who} got {order.credited} USDC.
          </p>
        )
      ) : over || order.status === 'incomplete' || order.status === 'requires_attention' ? (
        <p className="rounded-xl bg-warn/10 px-3.5 py-3 text-warn">{order.error ?? `This did not go through. Your ${order.from.symbol} goes back to your ${order.from.chainName} wallet.`}</p>
      ) : (
        <SwapSteps steps={[`${order.from.symbol} sent on ${order.from.chainName}`, 'Turning it into USDC', `Paying ${who}`]} at={AT[order.status] ?? 0} wait={bridgeWait()} />
      )}
      {order.status === 'credited' && !order.paidBack && order.creditTx && (
        <Link to={`/receipt/${order.creditTx}`} viewTransition className="block">
          <Button className="w-full">Receipt</Button>
        </Link>
      )}
      <Button className="w-full" onClick={onDone}>
        {order.status === 'credited' ? 'Pay again' : 'Done'}
      </Button>
    </div>
  )
}

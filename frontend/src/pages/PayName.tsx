/**
 * The public payment page of a Klyro ID (/pay/victor): anyone, with any wallet and no Klyro account, picks a coin and a
 * network and gets the right address and code. On a network the ID takes it is the owner's own address; other coins get
 * a one-time address that turns them into USDC for the owner.
 */
import { ServiceNotice } from '../components/ServiceNotice'
import { Approx } from '../components/Money'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, BadgeCheck, CheckCircle2, ExternalLink } from 'lucide-react'
import { CancelScreen, type Cancelling } from '../components/CancelScreen'
import { CoinNetwork, type CoinRoute } from '../components/CoinNetwork'
import { IdName } from '../components/KlyroId'
import { Mark } from '../components/Logo'
import { Avatar } from '../components/Pro'
import { QrCode } from '../components/QrCode'
import { Spin } from '../components/Spin'
import { Button, CopyText, Field, Skeleton } from '../components/ui'
import { cleanAddress } from '../lib/bytes'
import { fullId, ids, type PayAddress, type PayNetwork, type PayPage } from '../lib/ids'
import { short, type ReceiveOrder, type ReceiveSource } from '../lib/stellar'
import { scanText, walletFor, walletLink } from '../lib/walletLinks'

export default function PayName({ name }: { name: string }) {
  const [page, setPage] = useState<PayPage | null>(null)
  const [error, setError] = useState('')
  const [coin, setCoin] = useState('USDC')
  const [pick, setPick] = useState('')
  useEffect(() => {
    let live = true
    ids.payPage(name).then((p) => live && setPage(p), (e: Error) => live && setError(e.message))
    return () => {
      live = false
    }
  }, [name])

  if (error)
    return (
      <Shell>
        <p className="font-display text-2xl font-semibold">Can't pay {fullId(name)}</p>
        <p className="text-sm text-dim">{error} Check the link with the person who sent it.</p>
      </Shell>
    )
  if (!page)
    return (
      <Shell>
        <Skeleton className="h-24 w-full rounded-2xl" />
        <Skeleton className="h-80 w-full rounded-2xl" />
      </Shell>
    )
  const own: CoinRoute[] = page.networks.flatMap((n) => n.assets.map((symbol) => ({ id: n.id, symbol, network: n.name, direct: true })))
  const routes: CoinRoute[] = [...own, ...page.convert.sources.map((s) => ({ id: s.assetId, symbol: s.symbol.toUpperCase(), network: s.chainName, direct: false })).filter((x) => !own.some((o) => o.symbol === x.symbol && o.network === x.network))]
  const chosen = routes.find((r) => r.symbol === coin && r.id === pick) ?? routes.find((r) => r.symbol === coin) ?? routes[0]
  const network = chosen?.direct ? page.networks.find((n) => n.id === chosen.id) : undefined
  const source = chosen && !chosen.direct ? page.convert.sources.find((s) => s.assetId === chosen.id) : undefined
  return (
    <Shell>
      <header className="flex items-center gap-4">
        <Avatar seed={page.name} name={page.name} size={52} />
        <div className="min-w-0">
          <p className="text-sm text-dim">You're paying</p>
          <h1>
            <IdName name={page.name} />
          </h1>
          {page.business && (
            <p className="mt-1 flex items-center gap-1 text-sm text-mint">
              <BadgeCheck className="size-4 shrink-0" /> {page.business.name}, verified business
            </p>
          )}
          {page.was && <p className="mt-1 text-sm text-dim">{page.was} is now {page.id}. It is the same wallet.</p>}
        </div>
      </header>
      {!chosen ? (
        <p className="text-sm text-dim">{page.id} can't take payments right now. Try again later.</p>
      ) : (
        <>
          <CoinNetwork routes={routes} coin={chosen.symbol} chosen={chosen} onChange={(c, id) => (setCoin(c), setPick(id))} directNote="Straight to their wallet" />
          {network ? <Direct key={`${network.id}:${chosen.symbol}`} page={page} network={network} asset={chosen.symbol} /> : source && <Convert key={source.assetId} page={page} source={source} />}
        </>
      )}
      <Link to={`/app/pay?to=${encodeURIComponent(page.id)}`} className="block">
        <Button className="h-12 w-full">I have Klyro: pay from my wallet</Button>
      </Link>
    </Shell>
  )
}

const Shell = ({ children }: { children: ReactNode }) => (
  <main className="min-h-dvh bg-ink px-4 py-8 sm:py-14">
    <div className="mx-auto w-full max-w-md space-y-4">
      <Link to="/" className="mb-2 inline-flex items-center gap-2">
        <Mark className="size-7" blink={false} />
        <span className="font-display font-semibold">Klyro Pay</span>
      </Link>
      {children}
    </div>
  </main>
)

const Warn = ({ children }: { children: ReactNode }) => (
  <p className="flex gap-2 text-sm text-warn">
    <AlertTriangle className="mt-0.5 size-4 shrink-0" /> <span>{children}</span>
  </p>
)

const Address = ({ label, value }: { label: string; value: string }) => (
  <div>
    <p className="text-sm text-dim">{label}</p>
    <p className="mt-0.5 font-mono text-sm break-all">{value}</p>
    <CopyText value={value} display={`Copy ${label.toLowerCase()}`} className="mt-1 text-sm font-medium" />
  </div>
)

/** The owner's own address on a network their ID takes. */
function Direct({ page, network, asset }: { page: PayPage; network: PayNetwork; asset: string }) {
  const [to, setTo] = useState<PayAddress | null>(null)
  const [error, setError] = useState('')
  const [amount, setAmount] = useState('')
  const load = useCallback(() => {
    setError('')
    ids.payAddress(page.name, network.id, asset).then(setTo, (e: Error) => (setTo(null), setError(e.message)))
  }, [page.name, network.id, asset])
  useEffect(() => {
    load()
    // An address can change (Sui's does when a device is replaced), so a page left open asks again.
    const back = () => document.visibilityState === 'visible' && load()
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [load])
  if (error)
    return (
      <div className="card space-y-3 p-5">
        <p className="text-sm">{error}</p>
        <Button onClick={load}>Try again</Button>
      </div>
    )
  if (!to) return <Skeleton className="h-80 w-full rounded-2xl" />
  const wallet = walletFor(network)
  const link = wallet && walletLink(network, asset, to.address, amount)
  const token = network.tokens[asset]
  return (
    <section className="card space-y-5 p-5">
      <div className="flex flex-col items-center gap-3">
        <QrCode url={scanText(network, asset, to)} />
        <p className="max-w-xs text-center text-sm text-dim">
          Scan with any {network.name} wallet. {to.deposit ? `Check it shows the memo ${to.deposit.memo}.` : `Then choose ${asset} on ${network.name}.`}
        </p>
      </div>
      {to.deposit ? (
        <>
          <Address label="Address" value={to.deposit.address} />
          <Address label="Memo" value={to.deposit.memo} />
          <Warn>The memo is required. Without it, Klyro can't tell the money is for {page.id}.</Warn>
          <details className="text-sm text-dim">
            <summary className="cursor-pointer font-medium text-fg">Where does this address go?</summary>
            <p className="mt-2">It is Klyro's deposit account. Most Stellar wallets can't pay a smart wallet directly, so Klyro receives the payment and passes it on, usually within a minute.</p>
            <p className="mt-2">If your wallet can pay C addresses, use {page.id}'s own address and no memo:</p>
            <CopyText value={to.address} display={short(to.address)} className="mt-1 font-mono text-sm" />
          </details>
        </>
      ) : (
        <Address label="Address" value={to.address} />
      )}
      {wallet && (
        <div className="space-y-2">
          <Field label="Amount" inputMode="decimal" placeholder="0.00" value={amount} suffix={asset} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} hint={<>{`${wallet} opens with this payment filled in. Check it there before you approve.`} <Approx amount={amount} symbol={asset} /></>} />
          {link ? (
            <a href={link} target="_blank" rel="noreferrer" className="block">
              <Button variant="primary" className="h-12 w-full">
                Open in {wallet} <ExternalLink className="size-4" />
              </Button>
            </a>
          ) : (
            <Button variant="primary" className="h-12 w-full" disabled>
              Open in {wallet}
            </Button>
          )}
        </div>
      )}
      <div className="space-y-2 border-t border-line pt-4">
        <Warn>
          Send only {asset} on {network.name}. Another coin or network can be lost.
        </Warn>
        {token && token.length > 12 && !to.deposit && (
          <p className="text-sm text-dim">
            The right {asset} there: <CopyText value={token} display={`${token.slice(0, 8)}…${token.slice(-6)}`} className="font-mono" />
          </p>
        )}
        <p className="text-sm text-dim">Paying again later? Open this link again. Don't save the address.</p>
      </div>
    </section>
  )
}

const DONE = ['credited', 'refunded', 'failed', 'expired']
const STEPS = ['awaiting_deposit', 'deposited', 'processing', 'received', 'credited']

/** A coin the ID has no account for: a one-time address, then what became of it. */
function Convert({ page, source }: { page: PayPage; source: ReceiveSource }) {
  // Kept on this device, so a reload doesn't lose the address someone has just paid.
  const key = `klyro.payOrder.${page.name}.${source.assetId}`
  const [id, setId] = useState(() => localStorage.getItem(key))
  const [order, setOrder] = useState<ReceiveOrder | null>(null)
  const [refund, setRefund] = useState('')
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [cancelling, setCancelling] = useState<Cancelling | null>(null)
  const [cancelled, setCancelled] = useState(false)
  const forget = useCallback(() => {
    localStorage.removeItem(key)
    setId(null)
    setOrder(null)
  }, [key])
  const over = !!order && DONE.includes(order.status)
  useEffect(() => {
    if (!id || over) return
    const load = () => ids.payOrder(id).then((r) => setOrder(r.order), (e: Error & { status?: number }) => e.status === 404 && forget())
    void load()
    const t = setInterval(load, 15_000)
    return () => clearInterval(t)
  }, [id, over, forget])

  async function start() {
    setBusy(true)
    setError('')
    try {
      const r = await ids.convert(page.name, { sourceAsset: source.assetId, refundTo: refund.trim(), ...(amount.trim() ? { amount: amount.trim() } : {}) })
      localStorage.setItem(key, r.order.id)
      setOrder(r.order)
      setId(r.order.id)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const fee = `${(page.convert.feeBps / 100).toFixed(2)}%${page.convert.flatUsdc ? ` + ${page.convert.flatUsdc} USDC` : ''}`

  if (id && !order) return <Skeleton className="h-80 w-full rounded-2xl" />
  if (!order)
    return (
      <form
        className="card space-y-4 p-5"
        onSubmit={(e) => {
          e.preventDefault()
          void start()
        }}
      >
        <ServiceNotice needs={['swaps']} />
        <p className="text-sm text-dim">
          {page.id} gets USDC. You send {source.symbol} on {source.chainName} to a one-time address, and it is converted on the way.
        </p>
        <Field label="Amount (optional)" inputMode="decimal" placeholder="Any amount" value={amount} suffix={source.symbol} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} hint={<Approx amount={amount} symbol={source.symbol} />} />
        {source.minUsd && <p className="rounded-xl bg-warn/10 px-3.5 py-3 text-sm text-warn">Send at least ${source.minUsd} of {source.symbol}. {source.chainName} has this minimum for now, and less can't be converted.</p>}
        <Field label={`Your ${source.chainName} address, for refunds`} placeholder="Your address there" value={refund} onChange={(e) => setRefund(cleanAddress(e.target.value))} hint="If the conversion fails, your coins go back here. Use your own wallet, not an exchange address." />
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        <Button type="submit" variant="primary" className="h-12 w-full" disabled={busy || refund.trim().length < 20}>
          {busy && <Spin className="size-4" />} Get the address
        </Button>
        <p className="text-sm text-dim">Converted by NEAR Intents. The USDC reaches Klyro, which passes it to {page.id} minus its fee of {fee}.</p>
      </form>
    )
  if (over)
    return (
      <section className="card space-y-4 p-5 text-center">
        {order.status === 'credited' ? (
          <>
            <CheckCircle2 className="mx-auto size-12 text-mint" />
            <p className="font-display text-2xl font-semibold">{order.credited} USDC sent</p>
            <p className="text-sm text-dim">{page.id} has it.</p>
          </>
        ) : (
          <>
            <p className="font-display text-2xl font-semibold">{order.status === 'expired' ? 'Nothing arrived in time' : order.status === 'refunded' ? 'Refunded to you' : 'Conversion failed'}</p>
            <p className="text-sm text-dim">{order.status === 'expired' ? "Don't send to the old address. Get a new one." : `Your ${order.from.symbol} goes back to ${short(order.refundTo)}.`}</p>
          </>
        )}
        <Button onClick={forget}>{order.status === 'credited' ? 'Pay again' : 'Start again'}</Button>
      </section>
    )
  const waiting = order.status === 'awaiting_deposit'
  const at = STEPS.indexOf(order.status)
  return (
    <section className="card space-y-5 p-5">
      {waiting && (
        <>
          <p className="text-center">
            Send {order.flexible ? 'at least' : 'exactly'} <b>{order.amount} {order.from.symbol}</b> on {order.from.chainName}, once, before {new Date(order.deadline).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
          </p>
          <div className="flex justify-center">
            <QrCode url={order.from.chain === 'btc' ? `bitcoin:${order.deposit.address}?amount=${order.amount}` : order.deposit.address} />
          </div>
          <Address label="Address" value={order.deposit.address} />
          {order.deposit.memo && <Address label="Memo" value={order.deposit.memo} />}
          <Warn>
            Only {order.from.symbol} on {order.from.chainName}. Another coin or network can be lost.
          </Warn>
          {!order.flexible && <p className="text-sm text-dim">{page.id} gets about {order.expectedUsdc} USDC before Klyro's fee of {fee}.</p>}
        </>
      )}
      <ol className="space-y-2 text-sm" aria-live="polite">
        {[`Waiting for your ${order.from.symbol}`, `Seen on ${order.from.chainName}`, 'Converting to USDC', `Passing it to ${page.id}`].map((l, i) => (
          <li key={l} className={i === at ? 'flex items-center gap-2 font-medium' : i < at ? 'flex items-center gap-2' : 'flex items-center gap-2 text-dim'}>
            {i < at ? <CheckCircle2 className="size-4 text-mint" /> : i === at ? <Spin className="size-4" /> : <span className="size-4" />} {l}
          </li>
        ))}
      </ol>
      {at < 0 && <p role="alert" className="text-sm text-warn">{order.error ?? 'Klyro is checking this payment.'}</p>}
      {waiting && (
        <Button
          variant="danger"
          className="w-full"
          onClick={() =>
            setCancelling({
              title: 'Cancel this payment?',
              what: `${order.from.symbol} to ${page.id}`,
              note: "Only cancel if you haven't sent anything. Don't pay the address afterwards. If you already sent the coins, keep this open: they still arrive.",
              run: async () => {
                // The order leaves the page when the "Cancelled" screen closes: that screen lives inside it.
                localStorage.removeItem(key)
                setCancelled(true)
              },
            })
          }
        >
          Cancel
        </Button>
      )}
      <CancelScreen
        item={cancelling}
        onClose={() => {
          setCancelling(null)
          if (cancelled) forget()
          setCancelled(false)
        }}
      />
    </section>
  )
}

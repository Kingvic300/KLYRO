/**
 * Cashing out a coin that is not USDC in the Klyro balance. On another network it is one payment, which Klyro turns into naira for
 * the bank. XLM is swapped inside the Klyro account first, then cashed out: two approvals. The parent picks the coin and the bank.
 */
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { CheckCircle2 } from 'lucide-react'
import { maxSpend } from '../lib/max'
import { cashout, cashoutFeeOf, myAddress, stellarSwap, type CashoutFrom, type CashoutOrder } from '../lib/stellar'
import { useStore } from '../lib/store'
import { bridgeWait } from '../lib/wait'
import { BtcPay, type BtcCoin } from './BtcPay'
import { EvmPay } from './EvmPay'
import { SolPay, type SolCoin } from './SolPay'
import { AmountPad } from './Money'
import type { FarCoin } from './PayFrom'
import { Busy, Spin } from './Spin'
import { reviewStellar } from './StellarReview'
import { SuiSend, type SuiAsset } from './SuiSend'
import { SwapSteps } from './SwapSteps'
import { TokenLogo } from './TokenLogo'
import { Button, Panel } from './ui'

const naira = (n: number | string) => `₦${Math.floor(Number(n)).toLocaleString('en-NG')}`
const SLIPPAGE_BPS = 50
/** The least a cash-out pays. */
const LEAST = 100

interface Props {
  symbol: string
  balance: string
  /** An amount already worked out. */
  start?: string
  /** On Base, Monad, Ethereum or Sui. */
  far?: FarCoin
  btc: BtcCoin | null
  solana?: SolCoin
  bank: { bankCode: string; accountNumber: string; label: string } | null
  bankWhy: string | null
  opts: { rate: number | null; feeBps: number; feeMinUsdc?: number }
  /** The XLM is USDC now: cash out this much naira. */
  onSwapped: (ngn: number) => void
  onSent: (orderId: string) => void
}

export function CashOutCoin({ symbol, balance, start = '', far, btc, solana, bank, bankWhy, opts, onSwapped, onSent }: Props) {
  const wallet = myAddress()!
  const browserKey = useStore((s) => (s.account?.passkey ?? s.stellarPasskey)?.kind === 'browser')
  const [amount, setAmount] = useState(start)
  const [price, setPrice] = useState<{ ngn: number; least: number } | Error | null>(null)
  const [open, setOpen] = useState<{ id: string; to: string; least: number; about: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const elsewhere = !!far || !!btc || !!solana
  const decimals = btc ? 8 : solana ? (solana.asset === 'SOL' ? 9 : 6) : far ? Math.min(far.source.decimals, 9) : 7
  const most = btc ? balance : solana ? solana.most : maxSpend(balance, symbol, far?.where)
  const ok = new RegExp(`^\\d{1,12}(\\.\\d{1,${decimals}})?$`).test(amount) && Number(amount) > 0 && Number(amount) <= Number(most)
  const from: CashoutFrom | null = far ? { chain: far.source.chain, asset: symbol, amount, refundTo: far.from } : btc ? { chain: 'btc', asset: 'BTC', amount, refundTo: btc.address } : solana ? { chain: 'sol', asset: solana.asset, amount, refundTo: solana.address } : null
  /** Whole naira that `usdc` pays after Klyro's fee. */
  const pays = (usdc: number) => Math.floor(Math.min(usdc / (1 + opts.feeBps / 10_000), usdc - cashoutFeeOf(0, opts)) * (opts.rate ?? 0))

  useEffect(() => {
    setPrice(null)
    setProblem('')
    if (!ok || symbol === 'INJ') return
    let live = true
    const ask = () => from
      ? cashout.quoteAny(wallet, from).then((r) => ({ ngn: Number(r.quote.expectedNgn), least: Number(r.quote.minNgn) }))
      : stellarSwap.quote('XLM', 'USDC', amount, SLIPPAGE_BPS).then((q) => ({ ngn: pays(Number(q.amountOut)), least: pays(Number(q.minOut)) }))
    const t = setTimeout(() => ask().then((p) => live && setPrice(p), (e: Error) => live && setPrice(e)), 500)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [amount, ok, wallet, opts.rate]) // eslint-disable-line react-hooks/exhaustive-deps

  if (symbol === 'INJ')
    return (
      <p className="rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">
        INJ can't go straight to a bank yet. <Link to="/app/swap?from=INJ" className="font-medium underline underline-offset-4">Swap it to USDC</Link>, then cash out from your Klyro balance.
      </p>
    )

  const review = async () => {
    if (!bank) return
    setBusy(true)
    setProblem('')
    try {
      if (from) {
        const { order, deposit } = await cashout.createAny(wallet, { bankCode: bank.bankCode, accountNumber: bank.accountNumber, from })
        // What came back must be this cash-out: this coin, this amount, this bank account, and refunds to this wallet.
        const shape = btc ? /^(bc1|[13])[0-9A-Za-z]{20,90}$/ : solana ? /^[1-9A-HJ-NP-Za-km-z]{32,44}$/ : far!.network ? /^0x[0-9a-fA-F]{40}$/ : /^0x[0-9a-fA-F]{64}$/
        // Solana's addresses tell capitals from small letters; the others do not.
        const same = solana ? order.from?.refundTo === from.refundTo : order.from?.refundTo.toLowerCase() === from.refundTo.toLowerCase()
        if (!same || deposit.chain !== from.chain || deposit.asset !== symbol || Number(deposit.amount) !== Number(amount) || deposit.memo || !shape.test(deposit.address) || order.bank.accountLast4 !== bank.accountNumber.slice(-4))
          throw new Error('The quote did not match this cash-out. Nothing was sent.')
        setOpen({ id: order.id, to: deposit.address, about: Number(order.amountNgn), least: price && !(price instanceof Error) ? price.least : 0 })
        return
      }
      const q = await stellarSwap.quote('XLM', 'USDC', amount, SLIPPAGE_BPS)
      // Only what the swap is sure to give is cashed out; the little extra stays as USDC.
      const ngn = pays(Number(q.minOut))
      if (ngn < LEAST) throw new Error('The smallest cash-out is ₦100.')
      const swapped = await reviewStellar({ type: 'swap', from: 'XLM', to: 'USDC', amount, minOut: q.minOut, deadline: q.deadline! })
      if (swapped) onSwapped(ngn)
    } catch (e) {
      setProblem((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (open) {
    const what = `About ${naira(open.about)} goes to ${bank?.label ?? 'your bank'}${open.least ? `, at least ${naira(open.least)}` : ''} at today's rate, after Klyro's fees. The rate is fixed when your ${symbol} arrives. If the swap can't finish, your ${symbol} comes back to this wallet. If the bank payout can't, you get the USDC in your Klyro balance.`
    const cancel = () => {
      // Nothing was sent: close it, so its address is not left waiting.
      void cashout.cancel(wallet, open.id).catch(() => {})
      setOpen(null)
    }
    const props = { to: open.to, amount, onCancel: cancel, onSent: () => onSent(open.id) }
    if (btc) return <BtcPay {...props} from={btc.address} forWhom={what} />
    if (solana) return <SolPay {...props} from={solana.address} asset={solana.asset} forWhom={what} />
    if (far!.network) return <EvmPay {...props} network={far!.network} asset={far!.asset!} forWhom={what} />
    return (
      <div className="space-y-3">
        <p className="text-sm">{what}</p>
        <SuiSend {...props} asset={symbol as SuiAsset} />
      </div>
    )
  }

  const why = bankWhy ?? (!ok ? (Number(amount) > Number(most) ? `You can use up to ${most} ${symbol} after the network fee.` : 'Enter an amount.') : price instanceof Error ? price.message : !price ? 'Getting the price…' : price.least < LEAST ? 'The smallest cash-out is ₦100.' : null)
  return (
    <div className="space-y-4">
      <AmountPad asset={symbol} value={amount} onChange={setAmount} have={balance} most={most} />
      <dl className="divide-y divide-line rounded-2xl bg-raise/60 text-sm">
        <div className="flex items-start justify-between gap-4 px-4 py-2.5">
          <dt className="text-dim">Your bank gets</dt>
          <dd className="text-right font-medium tabular-nums">
            {!ok ? '—' : price instanceof Error ? <span className="text-bad">{price.message}</span> : !price ? <Spin className="ml-auto size-4 text-dim" /> : <>About {naira(price.ngn)}<span className="block text-xs font-normal text-dim">At least {naira(price.least)}, after Klyro's fees</span></>}
          </dd>
        </div>
        <div className="flex justify-between gap-4 px-4 py-2.5">
          <dt className="text-dim">Time</dt>
          <dd className="text-dim">{elsewhere ? `Usually ${bridgeWait(btc ? 'btc' : undefined)}, then the bank` : 'You approve twice: the swap, then the cash-out'}</dd>
        </div>
      </dl>
      {(problem || (browserKey && elsewhere)) && <p role="alert" className="text-sm text-warn">{problem || 'Sending from another network needs fingerprint or face sign-in. This device uses a browser key.'}</p>}
      <Button variant="primary" className="w-full" disabled={busy || (browserKey && elsewhere)} why={why} onClick={review}>
        {busy ? <Busy>Working…</Busy> : 'Continue to review'}
      </Button>
      <p className="text-xs text-dim">Klyro turns your {symbol} into naira and pays your bank. {elsewhere ? 'You send it once.' : ''}</p>
    </div>
  )
}

const AT: Partial<Record<CashoutOrder['status'], number>> = { converting: 1, deposited: 2, processing: 2 }
const OVER = ['success', 'refunded', 'failed', 'expired']

/** Where a cash-out paid with a coin is, until the naira is in the bank. */
export function CashOutProgress({ id, onDone }: { id: string; onDone: () => void }) {
  const [o, setO] = useState<CashoutOrder | null>(null)
  const over = !!o && OVER.includes(o.status)
  useEffect(() => {
    const wallet = myAddress()
    if (over || !wallet) return
    const look = () => cashout.get(wallet, id).then((r) => setO(r.order), () => {})
    void look()
    const t = setInterval(look, 5_000)
    return () => clearInterval(t)
  }, [over, id])
  if (!o?.from) return <Spin className="mx-auto size-6" />
  const bank = `${o.bank.name} ••${o.bank.accountLast4}`
  return (
    <Panel label="Cash-out on its way">
      <div className="space-y-4 p-5 text-sm">
        <p className="flex items-center gap-3 font-medium">
          <TokenLogo symbol={o.from.asset} className="size-9" /> {+o.from.amount} {o.from.asset} to {bank}
        </p>
        {o.status === 'success' ? (
          <p className="flex items-center gap-2 rounded-xl bg-mint/10 px-3.5 py-3 font-medium text-mint">
            <CheckCircle2 className="size-5 shrink-0" /> {naira(o.paidNgn ?? o.amountNgn)} is in {bank}.
          </p>
        ) : over || ['refund_due', 'refunding'].includes(o.status) ? (
          <p className="rounded-xl bg-warn/10 px-3.5 py-3 text-warn">
            {o.refund ? `The bank payout did not go through. ${+o.refund.amount} USDC ${o.status === 'refunded' ? 'is in' : 'is going to'} your Klyro balance.` : (o.error ?? 'This cash-out did not go through.')}
          </p>
        ) : (
          <SwapSteps steps={[`${o.from.asset} sent`, 'Turning it into naira', `Paying ${bank}`]} at={AT[o.status] ?? 0} wait={bridgeWait(o.from.chain)} />
        )}
        <Button className="w-full" onClick={onDone}>Done</Button>
      </div>
    </Panel>
  )
}

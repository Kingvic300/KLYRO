/** Buying USDC or another token with a naira bank transfer, with the one-time identity check. */
import { useEffect, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { ServiceNotice } from '../../components/ServiceNotice'
import { SuccessScreen } from '../../components/SuccessScreen'
import { BadgeCheck, Check, Landmark, ShoppingCart } from 'lucide-react'
import { useStellarState } from '../../components/StellarGate'
import { Button, CopyText, Dot, Field, Panel, SkeletonPanel, cx } from '../../components/ui'
import { NetworkLogo, TokenLogo } from '../../components/TokenLogo'
import { nairaChanged } from '../../lib/nairaStatus'
import { toast } from '../../components/Toast'
import { buy, cashout, onramp, sol, type BuyDestination, type BuyOrder, type OnrampOrder } from '../../lib/stellar'
import { DatePicker } from '../../components/DatePicker'
import { Select } from '../../components/Select'
import { Busy, Spin } from '../../components/Spin'
import { injectiveAddress } from '../../lib/injective'
import { toTransfer, type PartnerFee } from '../../lib/amount'
import { BuyElsewhere } from '../../components/BuyElsewhere'
import { SolanaCard } from '../../components/SolanaCard'

const LABEL: Record<OnrampOrder['status'], string> = {
  awaiting_payment: 'Waiting for your bank transfer',
  processing: 'Naira received, buying USDC',
  received: 'USDC on its way to your account',
  delivered: 'USDC in your account',
  failed: 'Failed',
  expired: 'Expired: no transfer arrived in time',
  refunding: 'Refunding your naira',
  refunded: 'Naira refunded',
}
const DONE = new Set<OnrampOrder['status']>(['delivered', 'failed', 'expired', 'refunded'])
/** Orders the person said they've paid, so the confirmation screen survives a reload. */
const SENT = 'klyro.onramp.sent'
const sentIds = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(SENT) ?? '[]')
  } catch {
    return []
  }
}
/**
 * Orders the person cancelled. Linq has no cancel call, so this only hides the order here: the server
 * still follows it until it expires, and a transfer made anyway is still delivered.
 */
const CANCELLED = 'klyro.onramp.cancelled'
const cancelledIds = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(CANCELLED) ?? '[]')
  } catch {
    return []
  }
}
const markCancelled = (id: string) => localStorage.setItem(CANCELLED, JSON.stringify([...cancelledIds().filter((x) => x !== id), id].slice(-20)))
const markSent = (id: string) => localStorage.setItem(SENT, JSON.stringify([...sentIds().filter((x) => x !== id), id].slice(-20)))

export const naira = (n: number | string) => `₦${Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 })}`

/** Naira in: verify once, then pick an amount, transfer it, and follow it until the USDC lands. */
export function BuyFlow() {
  const { address, reload } = useStellarState()
  const [opts, setOpts] = useState<Awaited<ReturnType<typeof onramp.options>> | null>(null)
  const [verified, setVerified] = useState<boolean | null>(null)
  const [orders, setOrders] = useState<OnrampOrder[] | null>(null)
  // A purchase that landed while this page was open: the full-screen moment, like a payment.
  const [landed, setLanded] = useState<OnrampOrder | null>(null)
  const [sent, setSent] = useState(sentIds)
  const [cancelled, setCancelled] = useState(cancelledIds)
  // Token purchases: the same naira orders, with where the token goes and one status to the end.
  const [buys, setBuys] = useState<Record<string, BuyOrder>>({})
  const [landedToken, setLandedToken] = useState<BuyOrder | null>(null)

  const refresh = () => {
    if (address) onramp.list(address).then((r) => setOrders(r.items), () => setOrders([]))
    if (address) buy.list(address).then((r) => setBuys(Object.fromEntries(r.items.map((b) => [b.id, b]))), () => {})
    nairaChanged()
  }
  // Dollars on Stellar are the plain purchase; XLM on Stellar is a token purchase like the rest.
  const plainUsdc = (b: BuyOrder) => b.to.chain === 'stellar' && b.to.symbol === 'USDC'
  const isToken = (id: string) => !!buys[id] && !plainUsdc(buys[id])
  // A token purchase is still moving after Linq is done: bridging, then checked on the destination chain.
  const settling = Object.values(buys).filter((b) => !plainUsdc(b) && (b.stage === 'PROCESSING' || b.stage === 'SETTLING'))
  useEffect(() => {
    if (!address || !settling.length) return
    const t = setInterval(
      () =>
        buy.list(address).then((r) => {
          const now = Object.fromEntries(r.items.map((b) => [b.id, b]))
          const done = settling.find((b) => now[b.id]?.stage === 'COMPLETED')
          if (done) setLandedToken(now[done.id])
          setBuys(now)
        }, () => {}),
      3_000,
    )
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, settling.map((b) => b.id + b.stage).join()])
  const loadOpts = () => onramp.options().then(setOpts, () => setOpts({ enabled: false, reason: 'The Klyro server is not reachable.', rate: null, feeBps: 0, minNgn: 0, maxNgn: 0 }))
  // No rate yet (the server was waking up, or the provider was slow): keep asking until there is one.
  useEffect(() => {
    if (!opts?.enabled || opts.rate) return
    const t = setTimeout(loadOpts, 4_000)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts])
  useEffect(() => {
    loadOpts()
    if (address) onramp.customer(address).then((r) => setVerified(!!r.customer?.verified), () => setVerified(false))
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address])
  // Follow orders in flight.
  const open = (orders ?? []).filter((o) => !DONE.has(o.status))
  useEffect(() => {
    if (!address || !open.length) return
    const t = setInterval(
      () =>
        Promise.all(open.map((o) => onramp.get(address, o.id))).then(
          (r) => {
            // A token purchase is not done when Linq is: it lands when the token does (above).
            const done = r.find((x) => x.order.status === 'delivered' && !isToken(x.order.id))
            if (done) {
              reload()
              setLanded(done.order)
            }
            refresh()
          },
          () => {},
        ),
      5_000,
    )
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, open.map((o) => o.id + o.status).join()])

  // "I've sent it": look at the order once, right away, so the next screen opens on where it really is.
  const paid = async (id: string) => {
    markSent(id)
    if (address)
      await Promise.race([
        onramp.get(address, id).then(
          // A finished order is left to the loop above, which also shows the success screen.
          (r) => !DONE.has(r.order.status) && setOrders((all) => all && all.map((o) => (o.id === id ? r.order : o))),
          () => {},
        ),
        new Promise((r) => setTimeout(r, 4_000)),
      ])
    setSent(sentIds())
  }

  if (!address || !opts || verified === null)
    return (
      <SkeletonPanel rows={4} />
    )
  if (!opts.enabled)
    return (
      <div className="space-y-4">
        <Panel label="Buy with naira" aside={<ShoppingCart className="size-3.5 text-dim" />}>
          <p className="p-5 text-sm text-dim">{opts.reason}</p>
        </Panel>
        <BuyElsewhere open reason="Buying with naira in Klyro is off right now." />
      </div>
    )
  const live = open.find((o) => o.status === 'awaiting_payment' && Date.parse(o.expiresAt) > Date.now() && !cancelled.includes(o.id))
  // Paid (or the person says so): follow it on the confirmation screen until it's done.
  const tracking =
    open.find((o) => o.status !== 'awaiting_payment' || sent.includes(o.id)) ?? (orders ?? []).find((o) => settling.some((b) => b.id === o.id))
  const celebrate = (
    <AnimatePresence>
      {landed && (
        <SuccessScreen
          verb="Added to your balance"
          big={`+${+landed.deliverUsdc} USDC`}
          sub={`₦${Number(landed.amountNgn).toLocaleString('en-NG', { maximumFractionDigits: 2 })} from your bank`}
          chip={{ label: 'From', name: 'Bought with naira', sub: 'by bank transfer', icon: <Landmark className="size-4" /> }}
          footer={`Klyro's fee: ${+landed.feeUsdc} USDC`}
          receiptHash={landed.deliveredTx ?? undefined}
          onDone={() => setLanded(null)}
        />
      )}
      {landedToken && (
        <SuccessScreen
          verb={landedToken.to.chain === 'injective' ? 'Delivered on Injective' : `In your ${landedToken.to.chainName} wallet`}
          big={`+${landedToken.expectedOut ? +landedToken.expectedOut : ''} ${landedToken.to.symbol}`.replace('+ ', '+')}
          sub={`₦${Number(landedToken.amountNgn).toLocaleString('en-NG', { maximumFractionDigits: 2 })} from your bank`}
          chip={{ label: 'To', name: landedToken.to.chain === 'injective' ? 'Your Injective address' : `Your Klyro ${landedToken.to.chainName} wallet`, sub: `${landedToken.to.recipient.slice(0, 6)}…${landedToken.to.recipient.slice(-4)}`, icon: <Landmark className="size-4" /> }}
          onDone={() => setLandedToken(null)}
        />
      )}
    </AnimatePresence>
  )
  return (
    <>
    {celebrate}
      <ServiceNotice needs={['stellar', 'naira']} />
      {!verified ? <Verify address={address} onDone={() => setVerified(true)} /> : tracking ? <Confirming order={tracking} token={isToken(tracking.id) ? buys[tracking.id] : undefined} onBack={() => (localStorage.setItem(SENT, JSON.stringify(sentIds().filter((x) => x !== tracking.id))), setSent(sentIds()))} /> : live ? <PayIn order={live} onSent={() => paid(live.id)} onCancel={() => (markCancelled(live.id), setCancelled(cancelledIds()))} /> : <Amount address={address} opts={opts} onOrder={refresh} onRetry={loadOpts} />}
    </>
  )
}

function Verify({ address, onDone }: { address: string; onDone: () => void }) {
  // After a failed check, the exchange route opens by itself so nobody is stuck.
  const [failed, setFailed] = useState(false)
  return (
    <div className="space-y-4">
      <Panel label="Verify your identity once" aside={<BadgeCheck className="size-3.5 text-dim" />}>
        <VerifyForm address={address} onDone={onDone} onFail={() => setFailed(true)} className="p-5" />
      </Panel>
      <BuyElsewhere key={String(failed)} open={failed} reason={failed ? 'The NIN check didn’t go through.' : undefined} />
    </div>
  )
}

/** 0801 234 5678, +234 801 234 5678 and 2348012345678 all become 08012345678. */
export const normalPhone = (v: string) => {
  const d = v.replace(/[^\d+]/g, '').replace(/^\+/, '')
  return d.startsWith('234') && d.length === 13 ? `0${d.slice(3)}` : d
}

/**
 * The one-time NIN check naira payments need: name, date of birth, email, phone and NIN, checked by
 * Linq, and a bank account in your own name whose holder's name is checked against the name given.
 */
export function VerifyForm({ address, onDone, onFail, className }: { address: string; onDone: () => void; onFail?: () => void; className?: string }) {
  const [f, setF] = useState({ firstName: '', lastName: '', birthDate: '', email: '', phone: '', nin: '', bankCode: '', accountNumber: '' })
  const [banks, setBanks] = useState<{ name: string; code: string }[]>([])
  const [busy, setBusy] = useState(false)
  const [tried, setTried] = useState(false)
  useEffect(() => {
    cashout.options().then((o) => setBanks(o.banks), () => setBanks([]))
  }, [])
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: k === 'nin' ? e.target.value.replace(/\D/g, '').slice(0, 11) : k === 'accountNumber' ? e.target.value.replace(/\D/g, '').slice(0, 10) : e.target.value })
  const phone = normalPhone(f.phone)
  // The youngest allowed birth date: 18 today.
  const adultMax = (() => {
    const d = new Date()
    return `${d.getFullYear() - 18}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })()
  const errors = {
    firstName: f.firstName.trim() ? null : 'Enter your first name as it is on your NIN.',
    lastName: f.lastName.trim() ? null : 'Enter your surname as it is on your NIN.',
    birthDate: !f.birthDate ? 'Enter your date of birth.' : f.birthDate <= adultMax ? null : 'You must be 18 or older.',
    email: /^\S+@\S+\.\S+$/.test(f.email.trim()) ? null : 'Enter a valid email address.',
    phone: /^0[789][01]\d{8}$/.test(phone) ? null : 'Enter a Nigerian mobile number, e.g. 0801 234 5678.',
    nin: f.nin.length === 11 ? null : `A NIN is 11 digits${f.nin ? ` (you have ${f.nin.length})` : ''}.`,
    bankCode: f.bankCode ? null : 'Choose your bank.',
    accountNumber: f.accountNumber.length === 10 ? null : 'Account numbers are 10 digits.',
  }
  const ready = Object.values(errors).every((e) => !e)
  const err = (k: keyof typeof errors) => (tried && errors[k] ? <span className="text-bad">{errors[k]}</span> : undefined)
  const go = async () => {
    if (!ready) return setTried(true)
    setBusy(true)
    try {
      const r = await onramp.verify(address, { firstName: f.firstName.trim(), lastName: f.lastName.trim(), email: f.email.trim(), phone, nin: f.nin, birthDate: f.birthDate, bankCode: f.bankCode, accountNumber: f.accountNumber })
      if (!r.nameMatches) toast.error('Names do not match', `Your bank says ${r.bankAccountName}, which does not match the name on your NIN. Your NIN is verified and your details will be reviewed.`)
      else toast.success('NIN verified', 'You can buy with naira now.')
      onDone()
    } catch (e) {
      toast.error('Could not verify', (e as Error).message)
      onFail?.()
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className={cx('space-y-3', className)}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="First name on your NIN" value={f.firstName} onChange={set('firstName')} autoComplete="given-name" hint={err('firstName')} />
        <Field label="Surname on your NIN" value={f.lastName} onChange={set('lastName')} autoComplete="family-name" hint={err('lastName')} />
      </div>
      <DatePicker label="Date of birth" value={f.birthDate} onChange={(birthDate) => setF((x) => ({ ...x, birthDate }))} max={adultMax} placeholder="Choose your date of birth" hint={err('birthDate')} />
      <Field label="NIN" inputMode="numeric" value={f.nin} onChange={set('nin')} hint={err('nin')} />
      <Select label="Your bank" placeholder="Choose a bank" searchable value={f.bankCode} onChange={(bankCode) => setF((x) => ({ ...x, bankCode }))} options={banks.map((b) => ({ value: b.code, label: b.name }))} hint={err('bankCode')} />
      <Field label="Account number" inputMode="numeric" value={f.accountNumber} onChange={set('accountNumber')} hint={err('accountNumber') ?? 'In your own name: it must match the name on your NIN.'} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Email" type="email" value={f.email} onChange={set('email')} autoComplete="email" hint={err('email')} />
        <Field label="Phone" type="tel" inputMode="tel" placeholder="08012345678" value={f.phone} onChange={set('phone')} autoComplete="tel" hint={err('phone')} />
      </div>
      <Button variant="primary" className="w-full" disabled={busy} onClick={go}>
        {busy ? <Busy>Verifying…</Busy> : 'Verify NIN'}
      </Button>
      <p className="text-xs text-dim">Nigerian rules require identity checks for naira payments. Your NIN goes to our licensed naira partner to be checked against your name. Klyro never stores your NIN or date of birth, and keeps only the last four digits of your account number.</p>
    </div>
  )
}

const USDC = 'usdc'
/** SOL, for someone who has no Solana wallet yet: choosing it makes one first. */
const MAKE_SOL = 'make-sol'

function Amount({ address, opts, onOrder, onRetry }: { address: string; opts: { rate: number | null; partnerFee?: PartnerFee; feeBps: number; minNgn: number; maxNgn: number }; onOrder: () => void; onRetry: () => void }) {
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const [tried, setTried] = useState(false)
  // What you get: dollars (USDC) on Stellar, or any token Klyro can deliver to your account on its chain.
  const [dests, setDests] = useState<BuyDestination[]>([])
  const [want, setWant] = useState(USDC)
  const [noSol, setNoSol] = useState(false)
  useEffect(() => {
    buy.options(address).then((o) => setDests(o.destinations), () => {})
    sol.get(address).then((w) => setNoSol(w.enabled && !w.address), () => {})
  }, [address])
  const solMade = () =>
    buy.options(address).then((o) => {
      setDests(o.destinations)
      setNoSol(false)
      setWant(o.destinations.find((d) => d.chain === 'sol' && d.symbol === 'SOL')?.assetId ?? USDC)
    }, () => (setNoSol(false), setWant(USDC)))
  const dest = dests.find((d) => d.assetId === want) ?? null
  // Where the server has no wallet of theirs (Injective, while wallets there are off), the buyer says where it goes.
  const [typedTo, setTypedTo] = useState('')
  const sendTo = dest?.typed ? injectiveAddress(typedTo) : null
  const ngn = Number(amount)
  const usdc = opts.rate && ngn > 0 ? Math.floor((ngn / opts.rate) * 100) / 100 : null
  // The naira partner adds its own fee to the bank transfer: the whole of it is shown before an order is opened.
  const transfer = usdc && opts.rate && opts.partnerFee ? toTransfer(usdc, opts.rate, opts.partnerFee) : null
  const fee = usdc !== null ? (usdc * opts.feeBps) / 10_000 : null
  // Why the purchase can't go ahead yet, in words; null when it can.
  const why = !opts.rate
    ? "Getting today's naira rate…"
    : !(ngn > 0)
      ? 'Enter how much naira you want to pay.'
      : ngn < opts.minNgn
        ? `The smallest purchase is ${naira(opts.minNgn)}.`
        : ngn > opts.maxNgn
          ? `The largest purchase is ${naira(opts.maxNgn)}.`
          : null
  // A live quote for a token, a moment after typing stops.
  const [quote, setQuote] = useState<Awaited<ReturnType<typeof buy.quote>> | null>(null)
  const [quoting, setQuoting] = useState(false)
  const [quoteErr, setQuoteErr] = useState<{ message: string; minNgn?: number } | null>(null)
  useEffect(() => {
    setQuote(null)
    setQuoteErr(null)
    if (!dest || why) return
    setQuoting(true)
    let live = true
    const t = setTimeout(() => {
      buy.quote(address, ngn, dest.assetId).then(
        (q) => live && setQuote(q),
        (e: Error & { minNgn?: number }) => live && setQuoteErr(e),
      ).finally(() => live && setQuoting(false))
    }, 500)
    return () => {
      live = false
      clearTimeout(t)
      setQuoting(false)
    }
  }, [address, dest, ngn, why])

  const go = async () => {
    if (why || (dest && !quote) || (dest?.typed && !sendTo)) {
      setTried(true)
      if (!opts.rate) onRetry()
      return
    }
    setBusy(true)
    try {
      const r = dest ? await buy.create(address, ngn, dest.assetId, sendTo ?? undefined) : await onramp.create(address, ngn)
      toast.info('Bank details ready', `Transfer ${naira(r.order.amountNgn)} to ${r.order.payTo.bank} before it expires.`)
      onOrder()
    } catch (e) {
      toast.error('Cannot buy', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  // Too little for what they picked: one tap enters the least that works. A token's own least is known once it has been quoted.
  const least = opts.rate && ngn > 0 && ngn < opts.minNgn ? opts.minNgn : dest && quoteErr?.minNgn && quoteErr.minNgn > ngn && quoteErr.minNgn <= opts.maxNgn ? quoteErr.minNgn : null
  if (want === MAKE_SOL)
    return (
      <div className="space-y-4">
        <SolanaCard onMade={solMade} />
        <Button className="w-full" onClick={() => setWant(USDC)}>Buy something else</Button>
      </div>
    )
  const mins = quote ? Math.max(1, Math.round(quote.timeEstimateSecs / 60)) : null
  return (
    <Panel label="Buy with naira" aside={<ShoppingCart className="size-3.5 text-dim" />}>
      <div className="space-y-3 p-5">
        <p className="text-sm text-dim">Pay from any Nigerian bank. Pick what you want: dollars, or another token delivered straight to your wallet on its network.</p>
        <Field label="Amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} suffix="NGN" />
        <div className="flex flex-wrap gap-2">
          {[2_000, 5_000, 20_000, 50_000, 100_000, 500_000, 1_000_000].filter((x) => x <= opts.maxNgn).map((x) => (
            <button key={x} onClick={() => setAmount(String(x))} className="rounded-full border border-line px-3 py-1 text-xs hover:border-line-strong">
              {naira(x)}
            </button>
          ))}
        </div>
        {dests.length > 0 && (
          <AssetPicker
            options={[{ value: USDC, symbol: 'USDC', chainName: 'Stellar' }, ...dests.map((d) => ({ value: d.assetId, symbol: d.symbol, chainName: d.chainName })), ...(noSol ? [{ value: MAKE_SOL, symbol: 'SOL', chainName: 'Solana' }] : [])]}
            value={want}
            onChange={setWant}
          />
        )}
        {dest?.typed && (
          <Field
            label={`Your ${dest.chainName} address`}
            placeholder="inj1… or 0x…"
            value={typedTo}
            onChange={(e) => setTypedTo(e.target.value.trim())}
            autoCapitalize="off"
            spellCheck={false}
            hint={
              (typedTo || tried) && !sendTo ? (
                <span className="text-bad">An address on Injective starts with inj1, or is 0x and 40 characters. Check it for a typing mistake.</span>
              ) : (
                `It goes to this address on ${dest.chainName}. Use a wallet you control: an exchange that asks for a memo won't see it, and a wrong address can't be undone.`
              )
            }
          />
        )}
        <div className="flex items-baseline justify-between gap-3 rounded-2xl bg-raise/60 px-4 py-3">
          <span className="text-sm text-dim">You get</span>
          <span className="font-display text-lg font-semibold tabular-nums">
            {dest
              ? quote
                ? `≈ ${+quote.expectedOut} ${dest.symbol}`
                : quoting
                  ? <Spin className="inline size-4 text-dim" />
                  : `— ${dest.symbol}`
              : `${usdc !== null ? `≈ ${Math.max(0, usdc - (fee ?? 0)).toFixed(2)}` : '0.00'} USDC`}
          </span>
        </div>
        {transfer !== null && !why && (
          <div className="flex items-baseline justify-between gap-3 px-4 text-sm">
            <span className="text-dim">You transfer<span className="block text-xs">With the naira partner's fee, {naira(opts.partnerFee!.ngn)} + {opts.partnerFee!.bps / 100}%</span></span>
            <span className="font-medium tabular-nums">{naira(transfer)}</span>
          </div>
        )}
        {dest && quote && (
          <dl className="space-y-1.5 rounded-2xl border border-line px-4 py-3 text-sm">
            <div className="flex justify-between gap-3"><dt className="text-dim">At least</dt><dd className="tabular-nums">{+quote.minOut} {dest.symbol}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-dim">Klyro and network fees</dt><dd className="tabular-nums">≈ ${(Number(quote.fees.klyroUsdc) + Math.max(0, Number(quote.fees.bridgeUsdc))).toFixed(2)}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-dim">Arrives in</dt><dd>about {mins} min after your transfer</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-dim">Goes to</dt><dd className="truncate">{dest.typed ? (sendTo ? `${typedTo.slice(0, 8)}…${typedTo.slice(-6)}` : 'The address you give') : `Your Klyro ${dest.chainName} wallet`}</dd></div>
          </dl>
        )}
        {least ? (
          <button onClick={() => setAmount(String(least))} className="w-full rounded-2xl border border-line-strong px-4 py-3 text-sm font-medium hover:bg-raise">
            Use the minimum, {naira(least)}
          </button>
        ) : (
          dest && quoteErr && <p className="text-sm text-bad">{quoteErr.message}</p>
        )}
        {opts.rate && (
          <p className="text-sm text-dim">
            <span className="font-display text-[15px] font-semibold text-fg tabular-nums">{naira(opts.rate)}</span> per dollar, after Klyro's {opts.feeBps / 100}% fee. Your bank may add its own charge.
          </p>
        )}
        {why && !least && (tried || !opts.rate || (ngn > 0 && why !== 'Enter how much naira you want to pay.')) && <p className={cx('text-sm', opts.rate ? 'text-bad' : 'text-dim')}>{why}</p>}
        <Button variant="primary" className="w-full" disabled={busy || (!!dest && !why && (!quote || (dest.typed && !sendTo)))} onClick={go}>
          {busy ? <Busy>Getting bank details…</Busy> : 'Get bank details'}
        </Button>
      </div>
    </Panel>
  )
}

/** What each asset is, in plain words. Anything else is described by the network it lives on. */
const ASSET_NOTE: Record<string, string> = { USDC: 'Digital dollar', BTC: 'Bitcoin', ETH: 'Ether', SOL: 'Solana' }

/**
 * Asset first, network second. People pick what they want to hold; the network is chosen for them when the
 * asset lives on just one, and offered only when it lives on several (USDC, ETH). The asset is never swapped
 * for another one: what is chosen is what arrives.
 */
function AssetPicker({ options, value, onChange }: { options: { value: string; symbol: string; chainName: string }[]; value: string; onChange: (v: string) => void }) {
  const assets = [...new Set(options.map((o) => o.symbol))]
  const current = options.find((o) => o.value === value) ?? options[0]
  const nets = options.filter((o) => o.symbol === current.symbol)
  return (
    <div className="space-y-3">
      <div>
        <p className="mb-2 text-sm font-medium">Choose what you want</p>
        <div role="radiogroup" aria-label="Asset" className="grid grid-cols-2 gap-2">
          {assets.map((sym) => {
            const on = sym === current.symbol
            const first = options.filter((o) => o.symbol === sym)
            const note = ASSET_NOTE[sym] ?? `Native ${first[0].chainName} asset`
            return (
              <button
                key={sym}
                type="button"
                role="radio"
                aria-checked={on}
                // USDC starts on Stellar: the cheapest and fastest. Others start on their first network.
                onClick={() => !on && onChange((first.find((o) => o.chainName === 'Stellar') ?? first[0]).value)}
                className={cx('flex min-h-[4.5rem] items-center gap-3 rounded-2xl border px-3.5 py-3 text-left transition-colors', on ? 'border-acid-ink bg-acid/12 ring-1 ring-acid-ink/30' : 'border-line hover:border-line-strong')}
              >
                <TokenLogo symbol={sym} className="size-9 shrink-0" />
                <span className="min-w-0">
                  <span className="block font-display text-base font-semibold">{sym}</span>
                  <span className="block text-xs text-dim">{note}</span>
                </span>
              </button>
            )
          })}
        </div>
      </div>
      <div>
        <p className="mb-2 text-sm font-medium">Receive on</p>
        {nets.length > 1 ? (
          <div role="radiogroup" aria-label="Network" className="flex flex-wrap gap-2">
            {nets.map((o) => (
              <button
                key={o.value}
                type="button"
                role="radio"
                aria-checked={o.value === current.value}
                onClick={() => onChange(o.value)}
                className={cx('flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-medium', o.value === current.value ? 'border-acid-ink bg-acid/15 text-acid-ink' : 'border-line text-dim hover:border-line-strong hover:text-fg')}
              >
                <NetworkLogo network={o.chainName} className="size-4" />
                {o.chainName}
              </button>
            ))}
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-line px-4 py-3">
            <span className="flex items-center gap-2 text-sm font-medium"><NetworkLogo network={current.chainName} className="size-5" />{current.chainName} network</span>
            <span className="rounded-full bg-raise px-2.5 py-0.5 text-xs text-dim">Automatic</span>
          </div>
        )}
        <p className="mt-2 text-xs text-dim">
          {nets.length > 1 ? `${current.symbol} is on ${nets.length} networks. It goes to your Klyro wallet on the one you pick.` : `${current.symbol} is native to ${current.chainName}, so there is nothing to choose.`}
        </p>
      </div>
    </div>
  )
}

function PayIn({ order, onSent, onCancel }: { order: OnrampOrder; onSent: () => Promise<void>; onCancel: () => void }) {
  const [asking, setAsking] = useState(false)
  return (
    <Panel label="Transfer naira to this account" aside={<Landmark className="size-3.5 text-dim" />}>
      <PayInDetails order={order} className="p-5" />
      <div className="px-5 pb-5">
        <Button variant="primary" className="h-12 w-full text-base" onClick={onSent}>
          I've sent {naira(order.amountNgn)}
        </Button>
        {asking ? (
          <div className="mt-3 space-y-3 rounded-2xl border border-line p-4 text-sm">
            <p>Cancel this order? Don't transfer to this account after cancelling. If you already sent the naira, keep the order: it will still arrive.</p>
            <div className="flex gap-2">
              <Button className="flex-1" onClick={() => setAsking(false)}>Keep order</Button>
              <Button variant="primary" className="flex-1" onClick={onCancel}>Cancel order</Button>
            </div>
          </div>
        ) : (
          <button onClick={() => setAsking(true)} className="mt-3 w-full text-center text-sm text-dim hover:text-fg">
            Cancel order
          </button>
        )}
      </div>
    </Panel>
  )
}

const STEPS: { label: string; done: OnrampOrder['status'][] }[] = [
  { label: 'You sent the transfer', done: ['awaiting_payment', 'processing', 'received', 'delivered'] },
  { label: 'Your naira arrived', done: ['processing', 'received', 'delivered'] },
  { label: 'USDC bought', done: ['received', 'delivered'] },
  { label: 'USDC in your Klyro account', done: ['delivered'] },
]

/** How long since the order was made, counting. */
function Elapsed({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(t)
  }, [])
  const s = Math.max(0, Math.floor((now - Date.parse(since)) / 1_000))
  return <p className="text-sm text-dim tabular-nums">{Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')} since you ordered</p>
}

/** After "I've sent it": each step of the purchase, updated as the order moves. */
function Confirming({ order, token, onBack }: { order: OnrampOrder; token?: BuyOrder; onBack: () => void }) {
  // A token purchase: dollars first, then the crossing to its network, then the token seen in the wallet there.
  const landed = token?.stage === 'COMPLETED'
  const steps = token
    ? [
        STEPS[0],
        STEPS[1],
        STEPS[2],
        token.to.chain === 'stellar'
          ? { label: `Swapping to ${token.to.symbol}`, done: landed ? (['delivered'] as OnrampOrder['status'][]) : [] }
          : { label: landed || token.destTx ? `Crossed to ${token.to.chainName}` : `Crossing to ${token.to.chainName}${['btc', 'injective'].includes(token.to.chain) ? '' : ', usually about 2 minutes'}`, done: landed || token.destTx ? (['delivered'] as OnrampOrder['status'][]) : [] },
        { label: token.to.chain === 'injective' ? `${token.to.symbol} at your Injective address` : `${token.to.symbol} in your Klyro ${token.to.chainName} wallet`, done: landed ? (['delivered'] as OnrampOrder['status'][]) : [] },
      ]
    : STEPS
  const bad = ['failed', 'expired', 'refunding', 'refunded'].includes(order.status) || token?.stage === 'FAILED' || token?.stage === 'REFUNDED'
  const current = steps.findIndex((s) => !s.done.includes(order.status))
  return (
    <Panel label="Confirming your payment" aside={<Landmark className="size-3.5 text-dim" />}>
      <div className="space-y-5 p-5">
        <div>
          <p className="font-display text-3xl font-semibold tabular-nums">{naira(order.amountNgn)}</p>
          <p className="mt-1 text-sm text-dim">
            {token ? `For ${token.expectedOut ? `≈ ${+token.expectedOut} ` : ''}${token.to.symbol} on ${token.to.chainName}` : `For ${order.deliverUsdc} USDC, ${LABEL[order.status]}`}
          </p>
        </div>
        {bad ? (
          <p className="rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">
            {token?.stage === 'REFUNDED'
              ? `The ${token.to.symbol} could not be bought, so ${token.refund?.usdc ?? 'the'} USDC went to your Stellar balance instead.`
              : token?.stage === 'FAILED' && order.status === 'delivered'
                ? `Buying ${token.to.symbol} failed${token.note ? `: ${token.note}` : ''}. Klyro is checking it; your money is safe.`
                : order.status === 'expired'
              ? 'No transfer for this order arrived in time. If you did send money, Klyro keeps checking for 3 days, and this order updates by itself when it arrives.'
              : order.status === 'failed'
                ? `This purchase failed${order.error ? `: ${order.error}` : ''}. If your naira arrived, it is refunded to your bank.`
                : LABEL[order.status] + '. It goes back to the account you paid from.'}
            {token?.note && token.stage !== 'FAILED' ? ` ${token.note}` : ''}
          </p>
        ) : (
          <ol className="space-y-3">
            {steps.map((s, i) => {
              const done = s.done.includes(order.status)
              const now = i === current
              return (
                <li key={s.label} className="flex items-center gap-3 text-sm">
                  <span className={cx('grid size-6 shrink-0 place-items-center rounded-full', done ? 'bg-mint/20 text-mint' : now ? 'bg-acid/20 text-acid-ink' : 'bg-raise text-faint')}>
                    {done ? <Check className="size-3.5" /> : now ? <Spin className="size-3.5" /> : <span className="size-1.5 rounded-full bg-current" />}
                  </span>
                  <span className={cx(done ? 'text-fg' : now ? 'font-medium text-fg' : 'text-dim')}>{s.label}</span>
                </li>
              )
            })}
          </ol>
        )}
        {!bad && !landed && order.status !== 'awaiting_payment' && <Elapsed since={order.createdAt} />}
        <p className="text-xs text-dim">Bank transfers usually show up within a few minutes. This screen updates by itself; you can leave it and come back.</p>
        {order.status === 'awaiting_payment' && (
          <Button variant="quiet" className="w-full" onClick={onBack}>
            I haven't sent it yet: show the bank details
          </Button>
        )}
      </div>
    </Panel>
  )
}

/** The bank account, exact amount and countdown for a naira purchase waiting for its transfer. */
export function PayInDetails({ order, className }: { order: OnrampOrder; className?: string }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const left = Math.max(0, Math.floor((Date.parse(order.expiresAt) - now) / 1000))
  return (
      <div className={cx('space-y-4', className)}>
        <div className="rounded-2xl bg-raise p-5">
          <p className="micro">Amount, exactly</p>
          <CopyText value={String(Number(order.amountNgn))} display={naira(order.amountNgn)} className="font-display text-4xl font-semibold tabular-nums" />
          <dl className="mt-4 space-y-2 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-dim">Bank</dt>
              <dd className="font-medium">{order.payTo.bank}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-dim">Account number</dt>
              <dd>
                <CopyText value={order.payTo.accountNumber} className="font-mono font-medium" />
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-dim">Account name</dt>
              <dd className="font-medium">{order.payTo.accountName}</dd>
            </div>
          </dl>
        </div>
        <p className="flex items-center gap-2 text-sm">
          <Dot tone="warn" /> Waiting for your transfer, {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')} left
        </p>
        <p className="rounded-xl bg-warn/10 px-4 py-3 text-sm text-warn">
          Send exactly {naira(order.amountNgn)}, in one transfer. A different amount can't be matched to this order: it may be refunded or held up.
        </p>
        <p className="text-xs text-dim">
          Send it from your bank app. When it arrives, {order.deliverUsdc} USDC goes to your Klyro account; this page updates by itself. If the purchase can't complete, your naira is refunded.
        </p>
      </div>
  )
}

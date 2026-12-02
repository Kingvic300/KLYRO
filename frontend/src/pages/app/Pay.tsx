import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { AlertTriangle, ArrowLeft, BadgeCheck, CheckCircle2, Plus, ReceiptText, Search, Store, Trash2, Users } from 'lucide-react'
import { Link } from 'react-router-dom'
import { QrScanner } from '../../components/QrScanner'
import { reviewStellar } from '../../components/StellarReview'
import { StellarGate, useStellarState } from '../../components/StellarGate'
import { Button, Field, PageHead, Panel, cx, SkeletonLines } from '../../components/ui'
import { useStore, setState, uid } from '../../lib/store'
import { isStellarAddress, merchants, parsePayment, short, stellar, type Asset, type Merchant, type PayRequest, type PayTarget, type Sent } from '../../lib/stellar'

/** Send: the same flow as Pay, under its own name (paste or scan an address, amount, review). */
export function Send() {
  return (
    <>
      <PageHead title="Send">Send XLM or USDC from your Klyro wallet. Paste or scan an address, enter the amount, confirm. Klyro pays the network fee.</PageHead>
      <StellarGate>
        <PayFlow />
      </StellarGate>
    </>
  )
}

export default function Pay() {
  return (
    <>
      <PageHead title="Pay">Scan, enter the amount, confirm with your passkey. No network IDs, no gas: Klyro pays the fee.</PageHead>
      <StellarGate>
        <PayFlow />
      </StellarGate>
    </>
  )
}

function PayFlow() {
  const [params] = useSearchParams()
  const [mode, setMode] = useState<'one' | 'many' | 'shops'>('one')
  const [shopTo, setShopTo] = useState('')
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div className="flex gap-1 rounded-full bg-raise p-1">
        {(['one', 'many', 'shops'] as const).map((m) => (
          <button key={m} onClick={() => setMode(m)} className={cx('flex-1 rounded-full px-3 py-1.5 text-sm', mode === m ? 'bg-panel text-fg shadow-sm' : 'text-dim')}>
            {m === 'one' ? 'Pay someone' : m === 'many' ? 'Several at once' : 'Merchants'}
          </button>
        ))}
      </div>
      {mode === 'one' ? (
        <Single key={shopTo} initial={shopTo || (params.get('request') ? `/pay/${params.get('request')}` : (params.get('to') ?? ''))} />
      ) : mode === 'many' ? (
        <Batch />
      ) : (
        <Shops onPick={(a) => (setShopTo(a), setMode('one'))} />
      )}
    </div>
  )
}

function Single({ initial }: { initial: string }) {
  const { state, reload } = useStellarState()
  // Saved Stellar contacts first, then recent payees.
  const saved = useStore((s) => s.contacts)
  const recent = useStore((s) => s.stellarContacts)
  const contacts = [...saved.filter((c) => c.chain === 'stellar'), ...recent].filter((c, i, all) => all.findIndex((x) => x.address === c.address) === i)
  const [raw, setRaw] = useState(initial)
  const [target, setTarget] = useState<PayTarget | null>(null)
  const [request, setRequest] = useState<PayRequest | null>(null)
  const [problem, setProblem] = useState('')
  const [asset, setAsset] = useState<Asset>('USDC')
  const [amount, setAmount] = useState('')
  const [done, setDone] = useState<Sent | null>(null)
  const [feeUsdc, setFeeUsdc] = useState(false)

  const read = useCallback(async (text: string) => {
    setProblem('')
    setRequest(null)
    const r = parsePayment(text)
    if (!r.ok) return setProblem(r.reason)
    if (r.target.requestId) {
      try {
        const q = await stellar.request(r.target.requestId)
        if (q.status !== 'open') return setProblem(`This payment request is ${q.status}.`)
        setRequest(q)
        setAsset(q.asset)
        setAmount(q.amount ?? '')
        setTarget({ to: q.to, asset: q.asset, amount: q.amount ?? undefined, memo: q.memo ?? undefined, requestId: q.id })
      } catch (e) {
        setProblem((e as Error).message)
      }
      return
    }
    if (r.target.asset) setAsset(r.target.asset)
    if (r.target.amount) setAmount(r.target.amount)
    setTarget(r.target)
  }, [])

  useEffect(() => {
    if (initial) read(initial)
  }, [initial, read])

  // Start in the asset the account actually holds.
  const [picked, setPicked] = useState(false)
  if (state && !picked && !target?.asset) {
    setPicked(true)
    if (Number(state.balances.USDC ?? 0) === 0 && Number(state.balances.XLM ?? 0) > 0) setAsset('XLM')
  }
  const [merchant, setMerchant] = useState<Merchant | null>(null)
  useEffect(() => {
    setMerchant(null)
    if (target?.to) merchants.lookup(target.to).then((r) => setMerchant(r.merchant), () => {})
  }, [target?.to])
  const balance = state?.balances[asset]
  const name = target ? contacts.find((c) => c.address === target.to)?.name : undefined

  if (done)
    return (
      <Panel>
        <motion.div initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="flex flex-col items-center gap-3 p-8 text-center">
          <CheckCircle2 className="size-12 text-mint" />
          <p className="font-display text-2xl font-semibold">
            {amount} {asset} sent
          </p>
          <p className="text-sm text-dim">to {name ?? short(target!.to)}</p>
          <div className="mt-2 flex gap-2">
            <Link to={`/receipt/${done.hash}`}>
              <Button>
                <ReceiptText className="size-4" /> Receipt
              </Button>
            </Link>
            <Button variant="primary" onClick={() => (setDone(null), setTarget(null), setRaw(''), setAmount(''), reload())}>
              Pay again
            </Button>
          </div>
        </motion.div>
      </Panel>
    )

  return (
    <AnimatePresence mode="wait">
      {!target ? (
        <motion.div key="scan" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
          <Panel>
            <div className="space-y-4 p-5">
              <QrScanner onResult={(t) => (setRaw(t), read(t))} />
              <div className="flex gap-2">
                <Field className="flex-1" label="Or paste an address or payment link" placeholder="G…, C…, web+stellar:pay?… or a Klyro /pay link" value={raw} onChange={(e) => setRaw(e.target.value)} />
                <Button className="mt-6" disabled={!raw.trim()} onClick={() => read(raw)}>
                  Next
                </Button>
              </div>
              {problem && (
                <p className="flex gap-2 rounded-xl border border-warn/40 bg-warn/10 px-3.5 py-3 text-sm text-warn">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {problem}
                </p>
              )}
              {contacts.length > 0 && (
                <div>
                  <p className="micro mb-2">Saved</p>
                  <div className="flex flex-wrap gap-2">
                    {contacts.map((c) => (
                      <button key={c.id} onClick={() => read(c.address)} className="rounded-full border border-line px-3 py-1.5 text-sm hover:border-acid">
                        {c.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </Panel>
        </motion.div>
      ) : (
        <motion.div key="amount" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
          <Panel>
            <div className="space-y-5 p-5">
              <button onClick={() => (setTarget(null), setRequest(null))} className="flex items-center gap-1 text-sm text-dim hover:text-fg">
                <ArrowLeft className="size-4" /> Back
              </button>
              <div>
                <p className="micro">Paying</p>
                <p className="mt-1 flex items-center gap-2 text-lg">
                  {merchant?.logoUrl && <img src={merchant.logoUrl} alt="" className="size-6 rounded-full" />}
                  {merchant?.name ?? name ?? short(target.to)}
                  {merchant && (
                    <span className="flex items-center gap-1 rounded-full bg-mint/15 px-2 py-0.5 text-[11px] text-mint">
                      <BadgeCheck className="size-3" /> Verified merchant
                    </span>
                  )}
                </p>
                {request?.memo && <p className="text-sm text-dim">“{request.memo}”</p>}
              </div>
              <div className="flex items-end gap-3">
                <input
                  autoFocus
                  inputMode="decimal"
                  value={amount}
                  readOnly={!!request?.amount}
                  onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))}
                  placeholder="0.00"
                  className="w-full min-w-0 bg-transparent font-display text-5xl font-semibold tracking-tight placeholder:text-faint focus:outline-none"
                />
                <button disabled={!!request} onClick={() => setAsset(asset === 'USDC' ? 'XLM' : 'USDC')} className="mb-2 rounded-full border border-line px-3 py-1 font-mono text-sm disabled:opacity-60">
                  {asset}
                </button>
              </div>
              <p className="text-xs text-dim">
                Balance {balance ?? '…'} {asset}
                {balance && !request?.amount && (
                  <button className="ml-2 text-acid-ink" onClick={() => setAmount(balance)}>
                    Max
                  </button>
                )}
              </p>
              <label className="flex items-center gap-2 text-xs text-dim">
                <input type="checkbox" checked={feeUsdc} onChange={(e) => setFeeUsdc(e.target.checked)} className="accent-[var(--k-accent)]" />
                Pay the network fee in USDC instead of using a free transaction
              </label>
              <Button
                variant="primary"
                className="h-12 w-full text-base"
                disabled={!(Number(amount) > 0)}
                onClick={async () => {
                  const r = await reviewStellar({ type: 'transfer', asset, to: target.to, amount, memo: target.memo }, { requestId: target.requestId, feeMode: feeUsdc ? 'usdc' : 'auto' })
                  if (r) {
                    setDone(r)
                    if (!contacts.some((c) => c.address === target.to) && !request)
                      setState((s) => ({ ...s, stellarContacts: [...s.stellarContacts, { id: uid(), name: short(target.to), address: target.to }].slice(-20) }))
                  }
                }}
              >
                Review payment
              </Button>
            </div>
          </Panel>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function Batch() {
  const [rows, setRows] = useState([{ to: '', amount: '' }])
  const [asset, setAsset] = useState<Asset>('USDC')
  const valid = rows.length > 0 && rows.every((r) => isStellarAddress(r.to.trim()) && Number(r.amount) > 0)
  const total = rows.reduce((a, r) => a + (Number(r.amount) || 0), 0)
  return (
    <Panel label="Batch payment" aside={<Users className="size-3.5 text-dim" />}>
      <div className="space-y-3 p-5">
        <p className="text-sm text-dim">Up to 10 payments under one passkey confirmation. If any one is refused, none go through.</p>
        {rows.map((r, i) => (
          <div key={i} className="flex items-end gap-2">
            <Field className="flex-1" label={`Recipient ${i + 1}`} placeholder="G… or C…" value={r.to} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, to: e.target.value } : x)))} />
            <Field className="w-28" label="Amount" inputMode="decimal" value={r.amount} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, amount: e.target.value.replace(/[^\d.]/g, '') } : x)))} />
            <button className="mb-3 text-faint hover:text-bad disabled:opacity-30" disabled={rows.length === 1} onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="Remove">
              <Trash2 className="size-4" />
            </button>
          </div>
        ))}
        <div className="flex items-center justify-between">
          <Button variant="quiet" disabled={rows.length >= 10} onClick={() => setRows([...rows, { to: '', amount: '' }])}>
            <Plus className="size-4" /> Add recipient
          </Button>
          <button onClick={() => setAsset(asset === 'USDC' ? 'XLM' : 'USDC')} className="rounded-full border border-line px-3 py-1 font-mono text-sm">
            {asset}
          </button>
        </div>
        <Button
          variant="primary"
          className="w-full"
          disabled={!valid}
          onClick={async () => {
            const r = await reviewStellar({ type: 'batch', transfers: rows.map((x) => ({ asset, to: x.to.trim(), amount: x.amount })) })
            if (r) setRows([{ to: '', amount: '' }])
          }}
        >
          Review {rows.length} payment{rows.length === 1 ? '' : 's'} · {total.toLocaleString()} {asset}
        </Button>
      </div>
    </Panel>
  )
}

function Shops({ onPick }: { onPick: (address: string) => void }) {
  const [q, setQ] = useState('')
  const [list, setList] = useState<Merchant[] | null>(null)
  useEffect(() => {
    const t = setTimeout(() => merchants.list(q.trim() || undefined).then((r) => setList(r.items), () => setList([])), 250)
    return () => clearTimeout(t)
  }, [q])
  return (
    <Panel label="Pay a merchant" aside={<Store className="size-3.5 text-dim" />}>
      <div className="space-y-3 p-5">
        <Field label="Search" placeholder="Restaurant, shop, school…" value={q} onChange={(e) => setQ(e.target.value)} suffix={<Search className="size-3.5" />} />
        {!list ? (
          <SkeletonLines lines={3} />
        ) : list.length === 0 ? (
          <p className="text-sm text-dim">No verified merchants{q ? ' match that' : ' yet'}. Businesses can apply from Connect.</p>
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {list.map((m) => (
              <li key={m.id}>
                <button onClick={() => onPick(m.address)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-raise">
                  {m.logoUrl ? <img src={m.logoUrl} alt="" className="size-8 rounded-full" /> : <span className="grid size-8 place-items-center rounded-full bg-raise text-sm">{m.name[0]}</span>}
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-sm">
                      {m.name} <BadgeCheck className="size-3.5 text-mint" />
                    </span>
                    <span className="text-xs capitalize text-dim">{m.category}</span>
                  </span>
                  <span className="text-xs text-acid-ink">Pay</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  )
}

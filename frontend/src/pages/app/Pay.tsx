import { Busy } from '../../components/Spin'
import { toast } from '../../components/Toast'
import { FromChips, SendInParts, TheyReceive } from '../../components/SendCard'
import { DOLLARS, reach, usePick, type Source } from '../../lib/pickSource'
import { AmountField, Approx, useMoney } from '../../components/Money'
import { useCallback, useEffect, useRef, useState } from 'react'
import { TokenLogo } from '../../components/TokenLogo'
import { SendSuccess } from '../../components/SendSuccess'
import { maxSpend } from '../../lib/max'
import { addRecentSend } from '../../lib/recentSends'
import { useOnline } from '../../lib/online'
import { Keypad, touchScreen } from '../../components/Keypad'

/** ₦1k, ₦5k, ₦20k: short labels for the quick-amount chips. */
const ngnCompactShort = (n: number) => `₦${n >= 1000 ? `${n / 1000}k` : n}`
import { ngn as ngnFmt, ngnWhole, token } from '../../lib/format'
import { useHistory } from './StellarActivity'
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { AlertTriangle, ArrowLeft, ArrowRight, ArrowUpDown, BadgeCheck, BookUser, ClipboardPaste, Clock, Link2, Plus, ReceiptText, Search, Star, Store, Trash2, UserRound, Users, Wallet } from 'lucide-react'
import { Link } from 'react-router-dom'
import { QrScanner } from '../../components/QrScanner'
import { reviewStellar } from '../../components/StellarReview'
import { StellarGate, useStellarState } from '../../components/StellarGate'
import { useStarknetState, useWalletBalances } from '../../components/StarknetState'
import { Button, Field, PageHead, Panel, cx, rise, SkeletonLines } from '../../components/ui'
import { useStore, setState, uid } from '../../lib/store'
import { LinkMode } from './ClaimLinks'
import { findContact, pasteTarget, rememberPayee, useRecentPayees } from '../../lib/payees'
import { fmtNgn, useWorth } from '../../lib/worth'
import { useMySolana } from '../../lib/solanaWallet'
import { bridge, ensureSignedIn, isStarknetAddress, isStellarAddress, receiveCrypto, looksLikePhone, muxedAddress, looksLikeUsername, market, merchants, myAddress, parsePayment, payLinkName, phones, prettyPhone, short, stellar, stellarSwap, usernames, type Asset, type Merchant, type PayRequest, type PayTarget, type Sent, starknetConfig, StellarError, type ReceiveOrder } from '../../lib/stellar'
import { bareName, fullId, idMoved, isTypedId, rememberId } from '../../lib/ids'
import { SOL_PAY_COST } from '../../components/SolPay'
import { IdNetworks, IdNotice } from '../../components/PayId'
import { Avatar } from '../../components/Pro'
import { usePeopleExtras } from '../../lib/peopleExtras'
import { AssetPicker } from '../../components/AssetPicker'
import { SuiSend, useSuiHome, type SuiAsset } from '../../components/SuiSend'
import { SendFlow, type Payee } from './CrossChain'
import { FromPicker, PayFrom, PayFromProgress, useFarCoins } from '../../components/PayFrom'
import { MakeBitcoin } from '../../components/MakeBitcoin'
import { AddressNetworks } from '../../components/AddressNetworks'
import { NetworkLogo } from '../../components/TokenLogo'
import { cleanAddress } from '../../lib/bytes'
import { identify, NETWORK_NAME, usedOn } from '../../lib/identify'
import { ownAddressFor } from '../../lib/ownAddress'

const GNO_ADDRESS = /^g1[0-9a-z]{38}$/

/** Send was the same flow as Pay under another name: old links land on Pay with their details. */
/** The send screen's network for an address on another chain ('' for an 0x address, which is good on every EVM network: Send starts on the one holding your money, and it can be changed there). Null for Stellar, Gno, an address several unrelated networks share, and anything that is not an address. */
function bridgeChainOf(text: string): string | null {
  const ids = identify(text)?.chains ?? []
  if (ids.includes('base')) return ''
  return ids.length === 1 && !['stellar', 'gno'].includes(ids[0]!) ? ids[0]! : null
}

export function Send() {
  const { search } = useLocation()
  return <Navigate to={`/app/pay${search}`} replace />
}

/** Details a link or the command palette can fill in: /app/pay?to=…&amount=…&asset=… or &ngn=… */
interface Prefill {
  amount?: string
  asset?: Asset
  ngn?: string
}

export default function Pay() {
  return (
    <>
      <PageHead title="Send">Pick someone, scan a code or paste an address or link, on Stellar or any other chain. Enter the amount in naira or USDC and confirm with your fingerprint or face. Another chain is bridged for you.</PageHead>
      <StellarGate>
        <PayFlow />
      </StellarGate>
    </>
  )
}

/** The four ways to send: a short name, and one line on when to use it. */
const MODES = [
  { id: 'one', label: 'Person', hint: 'Name, address or QR', Icon: UserRound },
  { id: 'link', label: 'Link', hint: 'They claim it, no wallet', Icon: Link2 },
  { id: 'many', label: 'Several', hint: 'Up to 10 at once', Icon: Users },
  { id: 'shops', label: 'Merchants', hint: 'Verified shops', Icon: Store },
] as const

function PayFlow() {
  const [params] = useSearchParams()
  const [mode, setMode] = useState<'one' | 'link' | 'many' | 'shops'>(params.get('mode') === 'link' ? 'link' : 'one')
  const [shopTo, setShopTo] = useState('')
  const asset = params.get('asset')?.toUpperCase()
  const prefill: Prefill = shopTo
    ? {}
    : { amount: params.get('amount') ?? undefined, asset: asset === 'XLM' || asset === 'USDC' ? asset : undefined, ngn: params.get('ngn') ?? undefined }
  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(18rem,1fr)]">
    <div className="min-w-0 space-y-4">
      {/* The same segmented pill as the page tabs above it: icon over label on phones, side by side from sm up. The chosen way says when to use it underneath. */}
      <div>
        <div role="tablist" aria-label="How to send" className="isolate grid grid-cols-4 gap-1 rounded-2xl bg-raise p-1 sm:rounded-full">
          {MODES.map(({ id, label, Icon }) => {
            const on = mode === id
            return (
              <button
                key={id}
                role="tab"
                aria-selected={on}
                onClick={() => setMode(id)}
                className={cx('relative flex min-h-12 min-w-0 flex-col items-center justify-center gap-1 rounded-xl px-1 py-1.5 text-center transition-colors sm:min-h-10 sm:flex-row sm:gap-2 sm:rounded-full sm:px-3', on ? 'text-fg' : 'text-dim hover:text-fg')}
              >
                {on && <motion.span layoutId="send-mode" aria-hidden className="absolute inset-0 -z-10 rounded-xl bg-panel shadow-[var(--k-shadow-1)] ring-1 ring-line sm:rounded-full" transition={{ type: 'spring', stiffness: 480, damping: 38 }} />}
                <Icon className={cx('size-[18px] shrink-0', on && 'text-acid-ink')} strokeWidth={1.9} />
                <span className={cx('min-w-0 truncate text-xs sm:text-sm', on ? 'font-semibold' : 'font-medium')}>{label}</span>
              </button>
            )
          })}
        </div>
        <p aria-live="polite" className="mt-2 px-2 text-sm text-dim">
          {MODES.find((m) => m.id === mode)?.hint}
        </p>
      </div>
      {mode === 'one' ? (
        <Single key={shopTo + params.toString()} initial={shopTo || (params.get('request') ? `/pay/${params.get('request')}` : (params.get('to') ?? ''))} prefill={prefill} />
      ) : mode === 'link' ? (
        <LinkMode />
      ) : mode === 'many' ? (
        <Batch />
      ) : (
        <Shops onPick={(a) => (setShopTo(a), setMode('one'))} />
      )}
    </div>
    <PaySide onPick={(a) => (setShopTo(a), setMode('one'))} />
    </div>
  )
}

/** Beside the form on wide screens (below it on phones): what you hold, who you pay often, and how fees work. */
function PaySide({ onPick }: { onPick: (address: string) => void }) {
  const { state } = useStellarState()
  const { balances } = useWalletBalances()
  const shown = ['USDC', 'XLM', ...Object.keys(balances ?? {}).filter((k) => k !== 'USDC' && k !== 'XLM' && Number(balances![k]) > 0)]
  const extras = usePeopleExtras()
  const contacts = useStore((s) => s.contacts)
    .filter((c) => c.chain === 'stellar')
    .sort((a, b) => Number(!!extras[b.address]?.pinned) - Number(!!extras[a.address]?.pinned))
    .slice(0, 8)
  const fmt = (v?: string) => (v === undefined ? '…' : Number(v).toLocaleString(undefined, { maximumFractionDigits: 4 }))
  return (
    <div className="space-y-5">
      <Panel label="Your balance" aside={<Wallet className="size-3.5 text-dim" />}>
        <dl className="grid grid-cols-2 divide-x divide-line">
          {shown.map((a) => (
            <div key={a} className="p-5">
              <dt className="micro">{a}</dt>
              <dd className="mt-1 font-display text-2xl font-semibold tabular-nums">{state ? fmt(balances?.[a] ?? '0') : <SkeletonLines lines={1} />}</dd>
              {state && <Approx amount={balances?.[a] ?? 0} symbol={a} className="mt-1 block" />}
            </div>
          ))}
        </dl>
      </Panel>
      <Panel label="Saved recipients" aside={<Users className="size-3.5 text-dim" />}>
        <div className="p-5">
          {contacts.length === 0 ? (
            <p className="text-sm text-dim">
              People you pay often show up here. <Link to="/app/contacts" className="font-medium text-fg underline decoration-line-strong decoration-1 underline-offset-4 hover:decoration-fg">Add a contact</Link>
            </p>
          ) : (
            <ul className="-mx-2 space-y-1">
              {contacts.map((c) => (
                <li key={c.id}>
                  <button onClick={() => onPick(c.address)} className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-raise">
                    <Avatar seed={c.address} name={c.name} size={32} />
                    <span className="min-w-0">
                      <span className="flex items-center gap-1 truncate text-sm font-medium">
                        {c.name}
                        {extras[c.address]?.pinned && <Star className="size-3 fill-current text-warn" aria-label="Pinned" />}
                      </span>
                      <span className="block truncate font-mono text-xs text-dim">{short(c.address)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Panel>
      <Panel label="Fees">
        <p className="p-5 text-sm text-dim">From your Klyro balance, each payment has a small network fee, usually under a cent, taken in USDC from the same payment. From a wallet on another network, the review shows that network's fee and the coin it is paid in.</p>
      </Panel>
    </div>
  )
}

/** Rounds a converted amount to what the asset is usually shown in. */
/** Android Chrome can open the phone's contact list (the Contact Picker API). */
const canPickContact = typeof navigator !== 'undefined' && 'contacts' in navigator && typeof window !== 'undefined' && 'ContactsManager' in window

const roundFor = (asset: Asset, n: number) => (n > 0 ? String(Number(n.toFixed(asset === 'USDC' ? 2 : 4))) : '')

function Single({ initial, prefill = {} }: { initial: string; prefill?: Prefill }) {
  const { state, reload } = useStellarState()
  // Saved Stellar contacts first, then recent payees.
  const saved = useStore((s) => s.contacts)
  const local = useStore((s) => s.stellarContacts)
  const contacts = [...saved.filter((c) => c.chain === 'stellar'), ...local].filter((c, i, all) => all.findIndex((x) => x.address === c.address) === i)
  const recent = useRecentPayees(5)
  const savedOnly = saved.filter((c) => c.chain === 'stellar' && !recent.some((r) => r.address === c.address))
  const [raw, setRaw] = useState(initial)
  const [params] = useSearchParams()
  // An address on another chain: sent from here, bridged behind the scenes.
  const [cross, setCross] = useState<{ to: string; chain: string; payee?: Payee } | null>(null)
  // Set when the payer typed a Klyro ID: the networks it takes, and whether it is the wallet this device paid last time.
  const [paid, setPaid] = useState<{ name: string; was?: string; moved: boolean } | null>(null)
  // Something payable already copied: offer it as one chip. Read on its own only where the
  // browser already allows it; elsewhere a Paste button reads it when tapped.
  const [copied, setCopied] = useState<{ text: string; label: string } | null>(null)
  const [canPaste, setCanPaste] = useState(false)
  const readClipboard = useCallback(async (asked: boolean) => {
    try {
      const text = (await navigator.clipboard.readText()).trim()
      const label = pasteTarget(text)
      if (label) setCopied({ text, label })
      else if (asked) setCopied(null)
      return label ? text : null
    } catch {
      return null
    }
  }, [])
  useEffect(() => {
    if (initial || !navigator.clipboard?.readText) return
    setCanPaste(true)
    const check = () =>
      navigator.permissions
        ?.query({ name: 'clipboard-read' as PermissionName })
        .then((p) => {
          if (p.state === 'granted') readClipboard(false)
        })
        .catch(() => {})
    check()
    window.addEventListener('focus', check)
    return () => window.removeEventListener('focus', check)
  }, [initial, readClipboard])
  const [target, setTarget] = useState<PayTarget | null>(null)
  const [request, setRequest] = useState<PayRequest | null>(null)
  const [problem, setProblem] = useState('')
  const [asset, setAsset] = useState<Asset>(prefill.asset ?? 'USDC')
  const [amount, setAmount] = useState(prefill.amount ?? '')
  // The amount can be typed in naira; it is converted to the asset at today's rate.
  const payUnit = useStore((s) => s.amountUnit)
  const [inNgn, setInNgn] = useState(prefill.ngn ? true : prefill.amount ? false : payUnit === 'NGN')
  // How the recipient was found: @username or phone number, for display.
  const [handle, setHandle] = useState<string | null>(null)
  const nav = useNavigate()
  const [ngn, setNgn] = useState(prefill.ngn ?? '')
  const [done, setDone] = useState<{ sent: Sent; amount: string } | null>(null)
  const [feeUsdc, setFeeUsdc] = useState(false)
  const [memo, setMemo] = useState('')
  const online = useOnline()
  const [touch] = useState(touchScreen)
  const [covering, setCovering] = useState(false)
  const money = useMoney()
  const worth = useWorth({ USDC: 1, XLM: 1, STRK: 1, ETH: 1, SUI: 1, SOL: 1 })
  const solPrice = worth.rows.find((r) => r.symbol === 'SOL')?.price ?? 0
  // Swapping into a Solana token is buying it for yourself: your own wallet is filled in, and can be changed.
  const mySolana = useMySolana()[0]
  const swapInto = params.get('bridge')
  const [makeBtc, setMakeBtc] = useState(false)
  const price = worth.rows.find((r) => r.symbol === asset)?.price ?? null
  const ngnPerUnit = worth.rate !== null && price !== null ? worth.rate * price : null

  const read = useCallback(async (text: string) => {
    setProblem('')
    setRequest(null)
    setHandle(null)
    setPaid(null)
    // A Klyro ID's own link is the same as typing the ID.
    const linked = payLinkName(text)
    const t = linked ? fullId(linked) : text.trim()
    const r = parsePayment(t)
    // An address on another chain: Klyro bridges it there, so hand it to the cross-chain send with the address in.
    const elsewhere = r.ok ? null : bridgeChainOf(t)
    // One wrong character: nothing is sent, and it says which network it nearly was.
    const typo = r.ok ? undefined : identify(t)?.typo
    if (typo) return setProblem(typo)
    if (elsewhere !== null) return setCross({ to: t, chain: params.get('chain') || elsewhere })
    if (!r.ok) {
      // GNOT is sent from the Gno wallet, which opens with the address filled in.
      if (GNO_ADDRESS.test(t)) return nav(`/app/gno?to=${t}`)
      // A saved contact's name works as well as an address; "@name" is always a Klyro username.
      const c = t.startsWith('@') ? null : findContact(t)
      if (c) return setTarget({ to: c.address })
      // A Nigerian mobile number: the Klyro wallet linked to it.
      if (looksLikePhone(t)) {
        const me = myAddress()
        if (!me) return setProblem('Your wallet is still being set up.')
        try {
          await ensureSignedIn()
          const w = await phones.lookup(me, t)
          setHandle(w.name ? fullId(w.name) : prettyPhone(t))
          return setTarget({ to: w.address })
        } catch (e) {
          return setProblem(e instanceof Error && /not linked/.test(e.message) ? `${prettyPhone(t)} is not on Klyro yet. Send them money in a link instead: they can claim it without a wallet.` : (e as Error).message)
        }
      }
      // A 10-digit Nigerian account number: pay it in naira through Cash out.
      const digits = t.replace(/\s/g, '')
      if (/^\d{10}$/.test(digits)) {
        const q = new URLSearchParams({ account: digits })
        if (prefill.ngn) q.set('ngn', prefill.ngn)
        return nav(`/app/cash-out?${q}`)
      }
      if (looksLikeUsername(t)) {
        try {
          const u = await usernames.resolve(t)
          setHandle(fullId(u.name))
          setPaid({ name: u.name, was: u.was, moved: idMoved(u.name, u.address) })
          return setTarget({ to: u.address })
        } catch (e) {
          if (!(e instanceof StellarError) || e.status !== 404) return setProblem((e as Error).message)
          return setProblem(isTypedId(t) ? `Nobody on Klyro has the ID ${fullId(bareName(t))}. Check the spelling with them.` : `No saved contact or Klyro user called “${t}”. Paste their address, or add them in Contacts.`)
        }
      }
      return setProblem(/^[a-z][a-z .'-]{0,40}$/i.test(t) ? `No saved contact called “${t}”. Paste their address, or add them in Contacts.` : r.reason)
    }
    if (r.target.requestId) {
      try {
        const q = await stellar.request(r.target.requestId)
        if (q.status !== 'open') return setProblem(`This payment request is ${q.status}.`)
        setRequest(q)
        setAsset(q.asset)
        setAmount(q.amount ?? '')
        if (q.amount) setInNgn(false)
        setTarget({ to: q.to, asset: q.asset, amount: q.amount ?? undefined, memo: q.memo ?? undefined, requestId: q.id })
      } catch (e) {
        setProblem((e as Error).message)
      }
      return
    }
    if (r.target.asset) setAsset(r.target.asset)
    if (r.target.amount) (setAmount(r.target.amount), setInNgn(false))
    setTarget(r.target)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (initial) read(initial)
  }, [initial, read])

  // Start in the asset the account actually holds.
  const [picked, setPicked] = useState(!!prefill.asset)
  if (state && !picked && !target?.asset) {
    setPicked(true)
    if (Number(state.balances.USDC ?? 0) === 0 && Number(state.balances.XLM ?? 0) > 0) setAsset('XLM')
  }
  const [merchant, setMerchant] = useState<Merchant | null>(null)
  useEffect(() => {
    setMerchant(null)
    if (target?.to) merchants.lookup(target.to).then((r) => setMerchant(r.merchant), () => {})
  }, [target?.to])
  // Sui, Aptos and Starknet addresses can look the same. The one it holds money on, when only one does and all of them
  // answered; otherwise the payer picks: a payment on the wrong network is lost.
  const { home: suiHome } = useSuiHome()
  const [chain, setChain] = useState<string | null>(null)
  // Picked under the address, before Next.
  const wanted = useRef<{ to: string; chain: string } | null>(null)
  const mySui = suiHome?.address
  // What Swap handed over lands in the wallet's own account on that chain, where Klyro has one.
  useEffect(() => {
    if (!swapInto) return
    let live = true
    bridge.options().then(async (o) => {
      const d = o.destinations.find((x) => x.assetId === swapInto)
      if (!d) return
      const r = await ownAddressFor(d.chain, { solana: mySolana, sui: mySui })
      if (!live) return
      if (r === 'needBtc') setMakeBtc(true)
      else if (r) setCross(r)
    }, () => {})
    return () => {
      live = false
    }
  }, [swapInto, mySolana, mySui])
  const like = target && !target.requestId ? (identify(target.to)?.chains ?? []) : []
  const shared = like.length > 1 && like.includes('aptos')
  useEffect(() => {
    setChain(null)
    if (!shared || !target) return
    const asked = wanted.current?.to === target.to ? wanted.current.chain : params.get('chain')
    if (asked && like.includes(asked)) return setChain(asked)
    let live = true
    usedOn(target.to, like, market.balances).then((r) => live && r.sure && r.used.length === 1 && setChain((c) => c ?? r.used[0]!))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.to, shared])
  const onSui = shared && chain === 'sui'
  // A Sui address gets the same send screen as Base: paid from the wallet's balance.
  // `direct` is the way back, for sending the SUI the Sui account itself holds.
  const [direct, setDirect] = useState(false)
  useEffect(() => {
    if (onSui && !direct && !cross) setCross({ to: target!.to, chain: 'sui' })
  }, [onSui, direct, cross, target])
  useEffect(() => {
    if (shared && chain === 'aptos' && !cross) setCross({ to: target!.to, chain: 'aptos' })
  }, [shared, chain, cross, target])
  const askChain = shared
  const suiAssets = ['SUI', 'USDC'] as const
  if (onSui && !(suiAssets as readonly string[]).includes(asset)) setAsset((Number(suiHome?.balances.SUI ?? 0) > 0 ? 'SUI' : 'USDC') as Asset)
  const [suiSending, setSuiSending] = useState<string | null>(null)
  const [suiDone, setSuiDone] = useState<{ digest: string; explorer?: string; amount: string } | null>(null)
  // A 0x… address is paid from the wallet's Starknet account, in what it holds there.
  const onStarknet = !!target && isStarknetAddress(target.to) && (shared ? chain === 'starknet' : true)
  // Where Klyro holds no Starknet account, a Starknet address is paid the same way, not from an account that does not exist.
  const [noStarknet, setNoStarknet] = useState(false)
  useEffect(() => {
    starknetConfig().then((c) => setNoStarknet(!c.enabled), () => {})
  }, [])
  useEffect(() => {
    if (onStarknet && noStarknet && !cross) setCross({ to: target!.to, chain: 'starknet' })
  }, [onStarknet, noStarknet, cross, target])
  const sn = useStarknetState().state
  const snAssets = ['USDC', 'STRK', 'ETH'] as const
  if (onStarknet && !(snAssets as readonly string[]).includes(asset)) setAsset('USDC' as Asset)
  const balance = onSui ? suiHome?.balances[asset] : onStarknet ? sn?.balances[asset] : state?.balances[asset]
  const name = target ? contacts.find((c) => c.address === target.to)?.name : undefined
  const fixed = !!request?.amount
  const naira = inNgn && !fixed
  // What is actually sent, in the asset.
  const memoId = target?.to.startsWith('G') && !target.requestId && memo ? memo : ''
  // A Stellar address can also be paid with what this wallet holds on other networks. Not a payment request: that is settled on Stellar.
  const far = useFarCoins()
  const [farPick, setFarPick] = useState<string | null | undefined>(undefined)
  const [farPaid, setFarPaid] = useState<ReceiveOrder | null>(null)
  const farOk = !!target && !target.requestId && !target.memo && isStellarAddress(target.to)
  // With nothing on Stellar and no dollars anywhere, it starts on the first coin held elsewhere. Dollars are picked below.
  const noStellar = !!state && !(Number(state.balances.USDC ?? 0) > 0) && !(Number(state.balances.XLM ?? 0) > 0)
  const farCoin = farOk ? (far.coins.find((c) => c.key === farPick) ?? (farPick === undefined && noStellar && !far.coins.some((c) => DOLLARS.includes(c.symbol) && !c.byHand) ? far.coins[0] : undefined)) : undefined
  // The amount handed to that coin's own form, when Klyro sent the payer there.
  const [farStart, setFarStart] = useState('')
  const memoBad = !!memoId && (!/^\d{1,20}$/.test(memoId) || BigInt(memoId) >= 2n ** 64n)
  const sendAmount = naira ? (ngnPerUnit ? roundFor(asset, Number(ngn) / ngnPerUnit) : '') : amount
  // More dollars than the Stellar balance has: one held on another network pays instead, when it covers the whole amount.
  const spread = farOk && asset === 'USDC' && farPick === undefined && !farCoin
  const onStellar = Number(state?.balances.USDC ?? 0)
  const purses: Source[] = spread
    ? [
        { key: '', asset: 'USDC', balance: onStellar, most: Number(maxSpend(String(onStellar), 'USDC')), way: 'here' },
        ...far.coins.filter((c) => DOLLARS.includes(c.symbol) && !c.byHand).map((c) => ({ key: c.key, asset: c.symbol, balance: Number(c.balance), most: Number(maxSpend(c.balance, c.symbol, c.where)), way: 'far' as const })),
      ]
    : []
  const dollars = reach(purses)
  const pick = usePick(purses, Number(sendAmount) > 0 ? sendAmount : '', target?.to ?? '', async (s, n) => {
    const c = far.coins.find((x) => x.key === s.key)!
    return Number((await receiveCrypto.price(myAddress()!, { sourceAsset: c.source.assetId, amount: n, refundTo: c.from, payTo: target!.to })).price.minNetUsdc) / (Number(n) + (c.where === 'sol' ? SOL_PAY_COST * solPrice : 0))
  })
  const payer = purses.length > 1 && pick.source?.key ? far.coins.find((c) => c.key === pick.source!.key) : undefined
  const inParts = purses.length > 1 && Number(sendAmount) > dollars.most && Number(sendAmount) <= dollars.total
  const other = naira
    ? ngnPerUnit === null
      ? 'Loading the naira rate…'
      : sendAmount
        ? `≈ ${Number(sendAmount).toLocaleString(undefined, { maximumFractionDigits: 4 })} ${asset}`
        : `₦${ngnPerUnit.toLocaleString('en-NG', { maximumFractionDigits: 2 })} per ${asset}`
    : ngnPerUnit !== null && Number(amount) > 0
      ? `≈ ${fmtNgn(Number(amount) * ngnPerUnit)}`
      : ''
  const switchUnit = () => {
    if (naira) {
      setAmount(sendAmount)
      setInNgn(false)
    } else {
      if (ngnPerUnit && Number(amount) > 0) setNgn(String(Math.round(Number(amount) * ngnPerUnit)))
      setInNgn(true)
    }
    // Remembered for next time.
    setState((s) => ({ ...s, amountUnit: naira ? 'asset' : 'NGN' }))
  }

  const memoField = target?.to.startsWith('G') && !target.requestId && (
                <div className="space-y-1">
                  <Field
                    label="Memo (optional)"
                    placeholder="Memo ID, e.g. 123456789"
                    inputMode="numeric"
                    value={memo}
                    onChange={(e) => setMemo(e.target.value.trim())}
                  />
                  <p className={cx('text-xs', memoBad ? 'text-warn' : 'text-dim')}>
                    {memoBad ? 'Only a number can go on-chain from a Klyro account. Ask the exchange for a numeric memo ID or an M address.' : 'Exchanges need this to credit your deposit. Leave it empty when paying a person.'}
                  </p>
                </div>
              )

  if (makeBtc && !cross) return <MakeBitcoin onBack={() => setMakeBtc(false)} onDone={(a) => (setMakeBtc(false), setCross({ to: a, chain: 'btc' }))} />

  // Not enough XLM, but dollars to make up the difference: swapped here first, so nobody has to leave for the Swap page.
  const shortXlm = !request && !onSui && !onStarknet && asset === 'XLM' && balance !== undefined ? Math.max(0, Number(sendAmount) - Number(balance)) : 0
  const shortUsdc = price === null ? 0 : shortXlm * price * 1.03
  const canCover = shortXlm > 0 && shortUsdc > 0 && shortUsdc + 0.05 <= Number(state?.balances.USDC ?? 0)
  /** Swaps just enough USDC. True once the XLM is here. */
  const coverXlm = async () => {
    setCovering(true)
    try {
      let spend = Math.max(0.01, shortUsdc)
      let q = await stellarSwap.quote('USDC', 'XLM', spend.toFixed(7), 100)
      if (Number(q.minOut) < shortXlm) {
        spend *= (shortXlm / Number(q.minOut)) * 1.005
        q = await stellarSwap.quote('USDC', 'XLM', spend.toFixed(7), 100)
      }
      if (Number(q.minOut) < shortXlm) throw new Error('The price moved. Try again.')
      return !!(await reviewStellar({ type: 'swap', from: 'USDC', to: 'XLM', amount: spend.toFixed(7), minOut: q.minOut, deadline: q.deadline! }, { forSend: { to: target!.to, name: merchant?.name ?? name ?? handle ?? undefined, amount: sendAmount, own: +Number(balance).toFixed(7) } }))
    } catch (e) {
      toast.error('Could not swap', (e as Error).message)
      return false
    } finally {
      setCovering(false)
    }
  }
  if (cross) return <SendFlow key={cross.to + cross.chain} to={cross.to} chain={cross.chain} bridge={params.get('bridge') ?? ''} payee={cross.payee} onBack={() => (cross.payee ? setCross(null) : (setCross(null), setTarget(null), setRaw('')))} onDirect={cross.chain === 'sui' && cross.to === target?.to && Number(suiHome?.balances.SUI ?? 0) > 0 ? { balance: String(+Number(suiHome!.balances.SUI).toFixed(4)), go: () => (setDirect(true), setAsset('SUI' as Asset), setCross(null)) } : undefined} />

  const following = params.get('follow')
  if (farPaid || (following && !target))
    return (
      <Panel>
        <div className="p-5">
          <PayFromProgress id={farPaid?.id ?? following!} first={farPaid ?? undefined} name={farPaid ? (name ?? handle ?? undefined) : undefined} onDone={() => (setFarPaid(null), setTarget(null), setRaw(''), setMemo(''), far.reload(), nav('/app/pay', { replace: true }))} />
        </div>
      </Panel>
    )

  if (suiDone) {
    const nairaSent = ngnPerUnit ? Number(suiDone.amount) * ngnPerUnit : null
    return (
      <SendSuccess
        chime
        title={nairaSent !== null ? `${ngnFmt(nairaSent)} sent` : `${suiDone.amount} ${asset} sent`}
        detail={
          <>
            to <span className="font-medium text-fg">{name ?? handle ?? short(target!.to)}</span> on Sui
            {nairaSent !== null && <span className="block text-xs tabular-nums">{token(Number(suiDone.amount), asset)}</span>}
          </>
        }
      >
        <div className="flex w-full gap-2">
          {suiDone.explorer && (
            <a href={suiDone.explorer} target="_blank" rel="noreferrer" className="flex-1">
              <Button className="w-full">
                <ReceiptText className="size-4" /> On Sui
              </Button>
            </a>
          )}
          <Button variant="primary" className="flex-1" onClick={() => (setSuiDone(null), setTarget(null), setRaw(''), setAmount(''), setNgn(''), setMemo(''), reload())}>
            Pay again
          </Button>
        </div>
      </SendSuccess>
    )
  }

  if (done) {
    const nairaSent = ngnPerUnit ? Number(done.amount) * ngnPerUnit : null
    return (
      <SendSuccess
        title={nairaSent !== null ? `${ngnFmt(nairaSent)} sent` : `${done.amount} ${asset} sent`}
        detail={
          <>
            to <span className="font-medium text-fg">{name ?? handle ?? short(target!.to)}</span>
            {nairaSent !== null && <span className="block text-xs tabular-nums">{token(Number(done.amount), asset)}</span>}
          </>
        }
      >
        {!request && !saved.some((c) => c.chain === 'stellar' && c.address === target!.to) && <SaveContact address={target!.to} suggestion={handle?.endsWith('@klyro') ? bareName(handle) : ''} />}
        <div className="flex w-full gap-2">
          <Link to={`/receipt/${done.sent.hash}`} viewTransition className="flex-1">
            <Button className="w-full">
              <ReceiptText className="size-4" /> Receipt
            </Button>
          </Link>
          <Button variant="primary" className="flex-1" onClick={() => (setDone(null), setTarget(null), setRaw(''), setAmount(''), setNgn(''), setMemo(''), reload())}>
            Pay again
          </Button>
        </div>
      </SendSuccess>
    )
  }

  return (
    <AnimatePresence mode="wait">
      {!target ? (
        <motion.div key="scan" variants={rise} initial="hidden" animate="show" exit="hidden">
          <Panel>
            <div className="space-y-4 p-5">
              {recent.length > 0 && (
                <div>
                  <p className="micro mb-2 flex items-center gap-1.5">
                    <Clock className="size-3" /> Recent
                  </p>
                  <div className="-mx-1 flex flex-wrap gap-1 pb-1">
                    {recent.map((p) => (
                      <button key={p.address} onClick={() => read(p.address)} className="flex w-[4.5rem] shrink-0 flex-col items-center gap-1.5 rounded-2xl px-1 py-2 hover:bg-raise" title={p.address}>
                        <Avatar seed={p.address} name={p.name} size={44} />
                        <span className="w-full truncate text-center text-xs">{p.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="flex gap-2">
                <Field
                  className="flex-1"
                  label="Who are you paying?"
                  placeholder="A name, Klyro ID, phone number, address, link or account number"
                  value={raw}
                  onChange={(e) => setRaw(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && raw.trim() && read(raw)}
                />
                <Button variant={raw.trim() ? 'primary' : undefined} className="mt-6" disabled={!raw.trim()} onClick={() => read(raw)}>
                  Next
                </Button>
              </div>
              {!GNO_ADDRESS.test(raw.trim()) && (
                <AddressNetworks
                  text={raw}
                  onPick={(c) => {
                    const to = cleanAddress(raw)
                    if (/^0x[0-9a-f]{40}$/i.test(to)) return setCross({ to, chain: c })
                    wanted.current = { to: to.toLowerCase(), chain: c }
                    read(to)
                  }}
                />
              )}
              {GNO_ADDRESS.test(raw.trim()) && (
                <Link to={`/app/gno?to=${raw.trim()}`} className="flex w-full items-center gap-2 rounded-2xl bg-acid/15 px-3.5 py-2.5 text-left text-sm transition-colors hover:bg-acid/25">
                  <TokenLogo symbol="GNOT" className="size-5" />
                  <span className="min-w-0 flex-1">That is a Gno address. <span className="font-semibold underline underline-offset-4">Open your Gno wallet to send GNOT</span></span>
                  <ArrowRight className="size-4 shrink-0" aria-hidden />
                </Link>
              )}
              {copied && copied.text !== raw ? (
                <button onClick={() => (setRaw(copied.text), read(copied.text))} className="flex w-full items-center gap-2 rounded-2xl bg-acid/15 px-3.5 py-2.5 text-left text-sm transition-colors hover:bg-acid/25">
                  <ClipboardPaste className="size-4 shrink-0 text-acid-ink" />
                  <span className="min-w-0 flex-1 truncate">
                    Pay <span className="font-semibold">{copied.label}</span>?
                  </span>
                  <span className="text-xs text-dim">From what you copied</span>
                </button>
              ) : (
                canPaste &&
                !raw && (
                  <button
                    onClick={async () => {
                      const t = await readClipboard(true)
                      if (t) (setRaw(t), read(t))
                    }}
                    className="flex items-center gap-1.5 text-sm font-medium text-fg underline decoration-line-strong decoration-1 underline-offset-4 hover:decoration-fg"
                  >
                    <ClipboardPaste className="size-4" /> Paste what I copied
                  </button>
                )
              )}
              {canPickContact && (
                <button
                  onClick={async () => {
                    try {
                      const [c] = await (navigator as unknown as { contacts: { select: (p: string[], o: { multiple: boolean }) => Promise<{ name?: string[]; tel?: string[] }[]> } }).contacts.select(['name', 'tel'], { multiple: false })
                      const tel = c?.tel?.find((x) => looksLikePhone(x)) ?? c?.tel?.[0]
                      if (tel) (setRaw(tel), read(tel))
                    } catch {
                      /* closed without picking */
                    }
                  }}
                  className="flex items-center gap-1.5 text-sm font-medium text-fg underline decoration-line-strong decoration-1 underline-offset-4 hover:decoration-fg"
                >
                  <BookUser className="size-4" /> Pick from my phone's contacts
                </button>
              )}
              {problem && problem !== identify(raw)?.typo && (
                <p className="flex gap-2 rounded-xl border border-warn/40 bg-warn/10 px-3.5 py-3 text-sm text-warn">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {problem}
                </p>
              )}
              {savedOnly.length > 0 && (
                <div>
                  <p className="micro mb-2">Saved</p>
                  <div className="flex flex-wrap gap-2">
                    {savedOnly.map((c) => (
                      <button key={c.id} onClick={() => read(c.address)} className="rounded-full border border-line px-3 py-1.5 text-sm hover:border-line-strong">
                        {c.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <QrScanner auto={params.get('scan') === '1'} quiet={!!raw.trim()} onResult={(t) => (setRaw(t), read(t))} />
            </div>
          </Panel>
        </motion.div>
      ) : (
        <motion.div key="amount" variants={rise} initial="hidden" animate="show" exit="hidden">
          <Panel>
            <div className="space-y-5 p-5">
              <button onClick={() => (setTarget(null), setRequest(null), setMemo(''))} className="flex items-center gap-1 text-sm text-dim hover:text-fg">
                <ArrowLeft className="size-4" /> Back
              </button>
              <div>
                <p className="micro">Paying</p>
                <p className="mt-1 flex items-center gap-2 text-lg">
                  {merchant?.logoUrl && <img src={merchant.logoUrl} alt="" className="size-6 rounded-full" />}
                  {merchant?.name ?? name ?? handle ?? short(target.to)}
                  {merchant && (
                    <span className="flex items-center gap-1 rounded-full bg-mint/15 px-2 py-0.5 text-xs text-mint">
                      <BadgeCheck className="size-3" /> Verified merchant
                    </span>
                  )}
                </p>
                {(handle || name) && !merchant && <p className="font-mono text-xs text-dim">{short(target.to)}</p>}
                {merchant && handle && <p className="text-sm text-dim">{handle}</p>}
                {request?.memo && <p className="text-sm text-dim">“{request.memo}”</p>}
              </div>
              {paid && <IdNotice paid={paid} />}
              {paid && !request && <IdNetworks name={paid.name} wallet={target.to} onPick={setCross} />}
              {!fixed && (
                <LastPaid
                  to={target.to}
                  onUse={(a, unit) => {
                    setInNgn(false)
                    if (unit === 'USDC' || unit === 'XLM') setAsset(unit)
                    setAmount(a)
                  }}
                />
              )}
              {askChain && (
                <div>
                  <p className="micro mb-2">{chain ? 'Network' : 'Which network is this address on?'}</p>
                  <div className="flex gap-2">
                    {like.map((c) => (
                      <button key={c} onClick={() => setChain(c)} className={cx('flex items-center gap-2 rounded-full border py-1.5 pr-3.5 pl-2 text-sm', chain === c ? 'border-fg bg-fg text-ink' : 'border-line hover:border-line-strong')}>
                        <NetworkLogo network={NETWORK_NAME[c]!} className="size-5" /> {NETWORK_NAME[c]}
                      </button>
                    ))}
                  </div>
                  {!chain && <p className="mt-2 text-xs text-dim">This address could be on any of these. Ask the person which network they use: money sent on the wrong one is lost.</p>}
                </div>
              )}
              {onSui && suiHome && !suiHome.canSend && (
                <p className="flex gap-2 rounded-xl border border-warn/40 bg-warn/10 px-3.5 py-3 text-sm text-warn">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                  {suiHome.address ? 'This device’s sign-in is not one of your wallet’s sign-in devices, so it cannot send from your Sui account.' : 'Your Sui account is not set up yet.'}
                </p>
              )}
              {!request && (onSui || onStarknet) && <FromChips value={asset} onChange={(a) => setAsset(a as Asset)} coins={(onSui ? suiAssets : snAssets).map((a) => ({ key: a, symbol: a, network: onSui ? 'Sui' : 'Starknet', balance: (onSui ? suiHome?.balances : sn?.balances)?.[a] }))} />}
              {!request && !onSui && !onStarknet && (!askChain || chain) && <FromPicker coins={farOk ? far.coins : []} picked={farCoin?.key ?? payer?.key ?? null} auto={farPick === undefined || !!farStart} note={pick.choosing ? 'Finding the cheapest way…' : (payer && Number(sendAmount) > 0) || farStart ? 'Your Stellar balance is short, so this pays' : undefined} stellar={state ? `${+Number(state.balances.USDC ?? 0).toFixed(2)} USDC, ${+Number(state.balances.XLM ?? 0).toFixed(2)} XLM` : 'Stellar'} onPick={(k) => (setFarStart(''), setFarPick(k))} />}
              {farOk && far.needsSignIn && (
                <button type="button" onClick={far.signIn} className="text-sm font-medium text-fg underline underline-offset-4">
                  Sign in to pay from your wallets on other networks
                </button>
              )}
              {farCoin ? (
                <>
                  {memoField}
                  <PayFrom
                    key={farCoin.key}
                    coin={farCoin}
                    start={farStart}
                    to={memoId && !memoBad ? muxedAddress(target.to, memoId) : target.to}
                    name={merchant?.name ?? name ?? handle ?? short(target.to)}
                    blocked={!online ? "You're offline. Reconnect to pay." : memoBad ? 'The memo must be a number.' : undefined}
                    onSent={(o) => {
                      setFarPaid(o)
                      setFarPick(undefined)
                      setFarStart('')
                      if (paid) rememberId(paid.name, target.to)
                      setState(() => rememberPayee(target.to))
                    }}
                  />
                </>
              ) : (<>
              <div className="flex items-end gap-3">
                {naira && <span className="mb-1 font-display text-5xl font-semibold text-dim">₦</span>}
                <input data-amount
                  autoFocus
                  inputMode={naira ? 'numeric' : 'decimal'}
                  aria-label={naira ? 'Amount in naira' : `Amount in ${asset}`}
                  value={naira ? ngn : amount}
                  readOnly={fixed}
                  onChange={(e) => (naira ? setNgn : setAmount)(e.target.value.replace(/[^\d.]/g, ''))}
                  placeholder={naira ? '0' : '0.00'}
                  className="w-full min-w-0 bg-transparent font-display text-5xl font-semibold tracking-tight placeholder:text-faint focus:outline-none"
                />
                <span className="mb-2 flex shrink-0 items-center gap-1.5 text-sm font-medium">
                  <TokenLogo symbol={asset} className="size-6" /> {asset}
                </span>
              </div>
              {!fixed && (
                <Keypad
                  pad={!touch}
                  value={naira ? ngn : amount}
                  onChange={naira ? setNgn : setAmount}
                  decimals={naira ? 0 : asset === 'USDC' ? 2 : 4}
                  quick={naira ? [1000, 5000, 10000, 20000].map((n) => ({ label: ngnCompactShort(n), value: String(n) })) : ['5', '10', '20', '50'].map((n) => ({ label: `${n} ${asset}`, value: n }))}
                />
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-dim">
                <span className="tabular-nums">{other}</span>
                {!fixed && (
                  <button onClick={switchUnit} className="flex items-center gap-1 rounded-full border border-line px-2.5 py-1 hover:text-fg">
                    <ArrowUpDown className="size-3" /> Type in {naira ? asset : 'naira'}
                  </button>
                )}
              </div>
              <p className="text-xs text-dim">
                {spread && dollars.total > onStellar ? `$${dollars.total.toFixed(2)} in all, on ${purses.filter((p) => p.balance > 0).length} networks` : <>Balance {balance === undefined ? `… ${asset}` : <>{ngnPerUnit !== null && Number(balance) > 0 ? `${ngnWhole(Number(balance) * ngnPerUnit)} (${balance} ${asset})` : `${balance} ${asset}`}</>}</>}
                {balance && !fixed && (
                  <button className="ml-2 text-acid-ink" onClick={() => (setInNgn(false), setAmount(spread ? String(dollars.most) : maxSpend(balance, asset, onStarknet ? 'starknet' : undefined)))}>
                    Max
                  </button>
                )}
              </p>
              {inParts && <SendInParts total={dollars.total} most={dollars.most} onUse={() => (setInNgn(false), setAmount(String(Math.floor(dollars.most * 100) / 100)))} />}
              {shortXlm > 0 && (
                <p className="text-xs text-dim">
                  {canCover ? `You pay about ${money(shortUsdc.toFixed(2), 'USDC')}${Number(balance) > 0 ? ` and your ${+Number(balance).toFixed(4)} XLM` : ''}. They get XLM. You confirm twice.` : <span className="text-bad">You don't have enough XLM, or enough USDC to swap for it.</span>}
                </p>
              )}
              {balance && !payer && Number(sendAmount) > Number(maxSpend(balance, asset, onStarknet ? 'starknet' : undefined)) && Number(sendAmount) <= Number(balance) && (
                <p className="text-xs text-warn">
                  Keep a little {asset} for the network fee: at most {maxSpend(balance, asset, onStarknet ? 'starknet' : undefined)} {asset} usually works. The review shows the exact fee.
                </p>
              )}
              {!request && (
                <TheyReceive value={asset} onChange={(a) => setAsset(a as Asset)} options={onSui ? suiAssets : onStarknet ? snAssets : ['USDC', 'XLM']} />
              )}
              {onSui && suiHome && suiHome.earlier.some((e) => Number(e.balances[asset] ?? 0) > 0) && (
                <p className="text-sm text-dim">
                  {+suiHome.earlier.reduce((t, e) => t + Number(e.balances[asset] ?? 0), 0).toFixed(9)} {asset} is still at an earlier Sui address of yours.{' '}
                  <Link to="/app/networks" className="font-medium text-fg underline underline-offset-2">
                    Move it into your Sui account
                  </Link>{' '}
                  to spend it here.
                </p>
              )}
              {onSui && Number(sendAmount) > Number(balance ?? 0) && (
                <div className="space-y-2">
                  <p className="text-sm text-dim">Not enough {asset} on Sui. Pay with your USDC dollars: they can receive SUI or USDC.</p>
                  <Button type="button" variant="primary" className="w-full" onClick={() => setCross({ to: target.to, chain: 'sui' })}>
                    Send from your dollars instead
                  </Button>
                </div>
              )}
              {onSui && suiSending ? (
                <SuiSend
                  to={target.to}
                  asset={asset as SuiAsset}
                  amount={suiSending}
                  onCancel={() => setSuiSending(null)}
                  onSent={(r) => {
                    setSuiSending(null)
                    setSuiDone({ ...r, amount: sendAmount })
                    if (!request) setState(() => rememberPayee(target.to))
                  }}
                />
              ) : onSui ? (
                <Button
                  variant="primary"
                  className="h-12 w-full text-base"
                  why={!online ? "You're offline. Reconnect to pay." : !suiHome?.canSend ? 'This device cannot send from your Sui account.' : !(Number(sendAmount) > 0) ? 'Enter an amount.' : Number(sendAmount) > Number(balance ?? 0) ? `Not enough ${asset} on Sui.` : null}
                  onClick={() => setSuiSending(sendAmount)}
                >
                  Review payment on Sui
                </Button>
              ) : askChain && !chain ? (
                <Button variant="primary" className="h-12 w-full text-base" why="Pick the network first." onClick={() => {}}>
                  Review payment
                </Button>
              ) : (<>
              {memoField}
              <label className="flex items-center gap-2 text-xs text-dim">
                <input type="checkbox" checked={feeUsdc} onChange={(e) => setFeeUsdc(e.target.checked)} className="accent-[var(--k-accent)]" />
                Pay the network fee in USDC
              </label>
              <Button
                variant="primary"
                className="h-12 w-full text-base"
                disabled={covering || pick.choosing}
                why={!online ? "You're offline. Reconnect to pay." : !(Number(sendAmount) > 0) ? 'Enter an amount.' : shortXlm > 0 && !canCover ? "You don't have enough XLM." : inParts ? 'No one network holds that much.' : memoBad ? 'The memo must be a number.' : null}
                onClick={async () => {
                  if (payer) return (setFarStart(sendAmount), setFarPick(payer.key))
                  const swapped = canCover
                  if (swapped && !(await coverXlm())) return
                  const to = memoId ? muxedAddress(target.to, memoId) : target.to
                  const r = await reviewStellar({ type: 'transfer', asset, to, amount: sendAmount, memo: target.memo }, { requestId: target.requestId, feeMode: feeUsdc || swapped ? 'usdc' : 'auto', secondStep: swapped })
                  if (r) {
                    addRecentSend({ hash: r.hash, to: target.to, amount: sendAmount, asset, at: Date.now() })
                    if (paid) rememberId(paid.name, target.to)
                    setDone({ sent: r, amount: sendAmount })
                    if (!request) setState(() => rememberPayee(target.to))
                  } else if (swapped) toast.info('Not sent yet', 'The XLM is in your account. Tap Review payment to send it.')
                }}
              >
                {covering ? <Busy>Getting a price…</Busy> : pick.choosing ? <Busy>Finding the cheapest way…</Busy> : payer && online ? `Continue with ${payer.symbol} on ${payer.chainName}` : online ? `Review payment${naira && sendAmount ? `, ${sendAmount} ${asset}` : ''}` : 'Offline: payments paused'}
              </Button>
              </>)}
              </>)}
            </div>
          </Panel>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/** After paying someone new: give them a name so they show up by name next time. */
function SaveContact({ address, suggestion }: { address: string; suggestion: string }) {
  const [name, setName] = useState(suggestion)
  const [done, setDone] = useState(false)
  if (done) return <p className="text-sm text-mint">Saved to your contacts.</p>
  return (
    <form
      className="mt-1 flex w-full max-w-xs items-end gap-2 text-left"
      onSubmit={(e) => {
        e.preventDefault()
        if (!name.trim()) return
        setState((s) => ({ ...s, contacts: [{ id: uid(), name: name.trim(), chain: 'stellar', address, addedAt: Date.now() }, ...s.contacts] }))
        setDone(true)
      }}
    >
      <Field className="flex-1" label="Save as contact?" placeholder="Their name" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
      <Button type="submit" disabled={!name.trim()}>
        Save
      </Button>
    </form>
  )
}

function Batch() {
  const money = useMoney()
  const [rows, setRows] = useState([{ to: '', amount: '' }])
  const [asset, setAsset] = useState<Asset>('USDC')
  const valid = rows.length > 0 && rows.every((r) => isStellarAddress(r.to.trim()) && Number(r.amount) > 0)
  const total = rows.reduce((a, r) => a + (Number(r.amount) || 0), 0)
  return (
    <Panel label="Batch payment" aside={<Users className="size-3.5 text-dim" />}>
      <div className="space-y-3 p-5">
        <p className="text-sm text-dim">Up to 10 payments under one fingerprint or face confirmation. If any one is refused, none go through.</p>
        {rows.map((r, i) => (
          <div key={i} className="flex flex-wrap items-start gap-2 sm:flex-nowrap">
            <Field className="min-w-0 flex-1" label={`Recipient ${i + 1}`} placeholder="G… or C…" value={r.to} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, to: e.target.value } : x)))} />
            <AmountField className="w-full sm:w-52" label="Amount" asset={asset} value={r.amount} onChange={(v) => setRows((all) => all.map((x, j) => (j === i ? { ...x, amount: v } : x)))} />
            <button aria-label={`Remove recipient ${i + 1}`} className="order-first mt-9 text-faint sm:order-none hover:text-bad disabled:opacity-30" disabled={rows.length === 1} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              <Trash2 className="size-4" />
            </button>
          </div>
        ))}
        <div className="flex items-center justify-between">
          <Button variant="quiet" disabled={rows.length >= 10} onClick={() => setRows([...rows, { to: '', amount: '' }])}>
            <Plus className="size-4" /> Add recipient
          </Button>
          <AssetPicker value={asset} onChange={setAsset} className="px-3 py-1" />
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
          Review {rows.length} payment{rows.length === 1 ? '' : 's'}, {money(+total.toFixed(7), asset)}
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

/**
 * Before the amount: what you last sent this person, with "Same as last time" to fill it in.
 * Shows nothing until history has loaded, or when you have never paid them.
 */
function LastPaid({ to, onUse }: { to: string; onUse: (amount: string, asset: string) => void }) {
  const money = useMoney()
  const history = useHistory()
  const past = history.rows.filter((r) => r.dir === 'out' && r.party === to && r.status === 'confirmed' && r.amount && r.asset).slice(0, 3)
  if (!past.length) return null
  const last = past[0]
  return (
    <div className="rounded-2xl bg-raise/60 p-3.5">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-dim">Your last payments to them</p>
        <button type="button" onClick={() => onUse(last.amount!, last.asset!)} className="rounded-full bg-panel px-3 py-1.5 text-xs font-semibold hover:bg-line">
          Same as last time: {money(+Number(last.amount), last.asset!)}
        </button>
      </div>
      <ul className="mt-2 space-y-1 text-sm">
        {past.map((r) => (
          <li key={r.id} className="flex justify-between gap-3 tabular-nums">
            <span className="text-dim">{new Date(r.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>
            <span>
              {money(+Number(r.amount), r.asset!)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

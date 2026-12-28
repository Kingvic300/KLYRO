/**
 * The review sheet for every Stellar action: what will change, what Klyro's checks found, who
 * pays the fee. Built from the server's simulation of the exact invocation, not from what the
 * page asked for. Blocked actions cannot be signed.
 */
import { Approx, Money } from './Money'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import gsap from 'gsap'
import { useGSAP } from '@gsap/react'
import { AnimatePresence, motion, useDragControls } from 'motion/react'
import { SuccessScreen } from './SuccessScreen'
import { AlertTriangle, ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Ban, CheckCircle2, ExternalLink, Info, KeyRound, Landmark, ReceiptText, Smartphone, X, Zap } from 'lucide-react'
import { Link } from 'react-router-dom'
import { capabilities, explainPasskeyError } from '../lib/passkey'
import { WALLET_PIN_DIGITS, openWalletPin, walletPin, type WalletPin } from '../lib/walletPin'
import { PAID_ONCE } from '../lib/install'
import { openTapToPay, tapToPay, type TapToPay } from '../lib/tapToPay'
import { QrCode } from './QrCode'
import { WaitForMorning } from './NightGuard'
import { approvals, myAddress, myPasskey, networkOf, sessionState, short, payStarknetWithSession, signJoint, signPrepared, signWithSession, starknet, starknetConfig, starknetSessionLeft, usdcShortfall, walletMoves, stellar, walletJoint, StellarError, type FeeMode, type JointPrepared, type Network, type Prepared, type Preview, type Risk, type Sent, type StellarAction } from '../lib/stellar'
import { refreshStarknet } from './StarknetState'
import { AnimatedNumber, Button, cx, Skeleton, SkeletonLines } from './ui'
import { haptic } from './Pro'
import { nameFor } from '../lib/payees'
import { useWorth } from '../lib/worth'
import { toast, ErrorToast } from './Toast'
import { Spin } from './Spin'

interface Job {
  action: StellarAction
  /** Which part of the wallet runs it: Starknet for a 0x… counterparty, else Stellar. Same sheet either way. */
  network: Network
  requestId?: string
  feeMode?: FeeMode
  resolve: (r: Sent | null) => void
  /** Already on screen as the loading sheet: don't slide in again. */
  shown?: boolean
  /** As soon as it is confirmed (the success screen shows), before the person taps Done. */
  onSent?: (r: Sent) => void
  /** A signing attempt failed (the passkey prompt was declined, the network refused): the sheet stays open. */
  onSignError?: (e: unknown) => void
  /**
   * A change to the whole wallet (a protection, a device, a PIN): made on every account with one
   * passkey confirmation. An action here is the Starknet form when it differs (a session key).
   */
  everywhere?: true | StellarAction
  forSend?: ForSend
  /** The send that follows a `forSend` swap: labelled step 2, so it doesn't look like the window just approved. */
  secondStep?: boolean
}
/** This swap is the first step of a send: the sheet shows the send it is for, and hands straight over to it. `own`: what is already held. */
export interface ForSend {
  to: string
  name?: string
  amount: string
  own: number
}
/** Hooks for a caller that must report before the person taps Done (Klyro Connect). */
export interface ReviewHooks {
  onSent?: (r: Sent) => void
  onSignError?: (e: unknown) => void
}
let job: Job | null = null
/** The sheet is open while the action is still being prepared (reviewStellarLater). */
let preparing: { cancelled: boolean } | null = null
gsap.registerPlugin(useGSAP)

const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())
const PREPARING = 'preparing' as const

/** Prepares `action`, shows the review, signs with the passkey and submits. Resolves null if cancelled or refused. */
export function reviewStellar(action: StellarAction, opts: { requestId?: string; feeMode?: FeeMode; network?: Network; everywhere?: true | StellarAction; forSend?: ForSend; secondStep?: boolean } & ReviewHooks = {}): Promise<Sent | null> {
  return new Promise((resolve) => {
    job = { action, network: opts.network ?? networkOf(action), requestId: opts.requestId, feeMode: opts.feeMode, resolve, onSent: opts.onSent, onSignError: opts.onSignError, everywhere: opts.everywhere, forSend: opts.forSend, secondStep: opts.secondStep }
    emit()
  })
}

/**
 * Like reviewStellar, for an action the server must set up first (a cash-out, a bill): the sheet
 * opens at once in its loading state instead of after that request. Closing it early cancels.
 */
export async function reviewStellarLater(load: () => Promise<{ action: StellarAction; requestId?: string }>, opts: { feeMode?: FeeMode } & ReviewHooks = {}): Promise<Sent | null> {
  const mine = { cancelled: false }
  preparing = mine
  emit()
  try {
    const r = await load()
    if (mine.cancelled) return null
    return await new Promise<Sent | null>((resolve) => {
      job = { action: r.action, network: networkOf(r.action), requestId: r.requestId, feeMode: opts.feeMode, resolve, shown: true, onSent: opts.onSent, onSignError: opts.onSignError }
      emit()
    })
  } finally {
    if (preparing === mine) preparing = null
    emit()
  }
}

export function StellarReviewHost() {
  const j = useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => job ?? (preparing ? PREPARING : null),
  )
  // One key for the loading sheet and the sheet that replaces it, so it never slides out and back.
  return <AnimatePresence>{j === PREPARING ? <PreparingSheet key="review" /> : j && <Sheet key={j.shown ? 'review' : JSON.stringify(j.action)} job={j} />}</AnimatePresence>
}

function PreparingSheet() {
  const cancel = () => {
    if (preparing) preparing.cancelled = true
    preparing = null
    emit()
  }
  return (
    <motion.div className="fixed inset-0 z-[70] flex items-end justify-center scrim p-0 sm:items-center sm:p-6" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <motion.div role="dialog" aria-modal="true" aria-label="Review" className="glass glass-thick flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-[24px] sm:rounded-b-[24px]" initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ type: 'spring', stiffness: 260, damping: 26 }}>
        <div className="shrink-0 pt-2 pb-1 sm:hidden">
          <div aria-hidden className="mx-auto h-1.5 w-10 rounded-full bg-line-strong" />
        </div>
        <header className="flex shrink-0 items-center justify-between border-b border-line px-5 py-3">
          <span className="font-display text-[15px] font-semibold">Review</span>
          <button onClick={cancel} className="grid size-8 place-items-center rounded-full text-dim hover:bg-raise hover:text-fg" aria-label="Close">
            <X className="size-4" />
          </button>
        </header>
        <div role="status" aria-label="Preparing" className="space-y-4 p-5">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-7 w-3/4" />
          <SkeletonLines lines={3} />
        </div>
        <footer className="flex shrink-0 gap-2 border-t border-line px-5 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <Button variant="quiet" onClick={cancel}>
            Cancel
          </Button>
          <Button variant="primary" className="flex-1" disabled>
            <Spin className="size-4" /> Preparing…
          </Button>
        </footer>
      </motion.div>
    </motion.div>
  )
}

const tone: Record<Risk['level'], { icon: typeof Info; cls: string }> = {
  block: { icon: Ban, cls: 'border-bad/40 bg-bad/10 text-bad' },
  warn: { icon: AlertTriangle, cls: 'border-warn/40 bg-warn/10 text-warn' },
  info: { icon: Info, cls: 'border-line bg-raise text-dim' },
}

const UNDO_SECS = 5

function Sheet({ job: j }: { job: Job }) {
  const [p, setP] = useState<Prepared | null>(null)
  // Set when this change covers every account of the wallet: the one challenge the passkey signs.
  const [joint, setJoint] = useState<JointPrepared | null>(null)
  // Without joint confirmations: the Starknet part, confirmed right after the Stellar one.
  const [after, setAfter] = useState<Prepared | null>(null)
  // The Starknet part of a joint confirmation, checked with the rest before signing.
  const [snPart, setSnPart] = useState<Prepared | null>(null)
  const [phase, setPhase] = useState<'loading' | 'topup' | 'moving' | 'review' | 'signing' | 'undo' | 'phone' | 'done' | 'error'>('loading')
  const bodyRef = useRef<HTMLDivElement>(null)
  // Each step of the process arrives in order: the loading skeleton gives way to the review, the review to signing, a failure shakes.
  useGSAP(
    () => {
      const kids = gsap.utils.toArray<HTMLElement>(bodyRef.current?.children ?? [])
      if (!kids.length) return
      gsap.matchMedia().add('(prefers-reduced-motion: no-preference)', () => {
        if (phase === 'error') {
          gsap.fromTo(kids, { x: -8 }, { x: 0, duration: 0.5, ease: 'elastic.out(1,0.3)' })
          return
        }
        const inner = kids.flatMap((k) => (k.children.length > 1 ? gsap.utils.toArray<HTMLElement>(k.children) : [k]))
        gsap.fromTo(inner.slice(0, 12), { autoAlpha: 0, y: 14 }, { autoAlpha: 1, y: 0, duration: 0.55, stagger: 0.05, ease: 'power3.out', clearProps: 'transform,opacity,visibility' })
      })
    },
    { scope: bodyRef, dependencies: [phase], revertOnUpdate: true },
  )
  // USDC to bring over from the wallet's other account before this payment, and whether that is settled.
  const [shortfall, setShortfall] = useState<string | null>(null)
  const [moved, setMoved] = useState(false)
  const [moveText, setMoveText] = useState('')
  // Dragged down by its handle or header only, so a swipe on the details scrolls them.
  const dragControls = useDragControls()
  // Signed payments wait UNDO_SECS before they are sent, so a mistake can still be stopped.
  const [left, setLeft] = useState(0)
  const undo = useRef<(() => void) | null>(null)
  const moves = j.action.type === 'transfer' || j.action.type === 'batch'
  useEffect(() => () => undo.current?.(), [])
  /** Waits out the undo window (payments only). Resolves false if the user pressed Undo. */
  const holdBack = () =>
    new Promise<boolean>((resolve) => {
      if (!moves) return resolve(true)
      setPhase('undo')
      setLeft(UNDO_SECS)
      let n = UNDO_SECS
      const t = setInterval(() => {
        n -= 1
        setLeft(n)
        if (n <= 0) {
          clearInterval(t)
          undo.current = null
          resolve(true)
        }
      }, 1000)
      undo.current = () => {
        clearInterval(t)
        undo.current = null
        resolve(false)
      }
    })
  const [error, setError] = useState('')
  const [sent, setSent] = useState<Sent | null>(null)
  // Backed out of a ready review: say so, and that nothing moved, before closing.
  const [cancelled, setCancelled] = useState(false)
  // Tell the caller the moment it is confirmed, once, not only when Done closes the sheet.
  useEffect(() => {
    if (phase === 'done' && sent) j.onSent?.(sent)
  }, [phase, sent, j])
  const [ack, setAck] = useState(false)
  // No built-in passkey here (Firefox on Linux, many desktops): approve on the phone, or with a wallet PIN.
  const [remote, setRemote] = useState(false)
  const [pinPay, setPinPay] = useState<{ w: WalletPin; left: number } | null>(null)
  // When a wallet PIN is set but can't pay this one, say why rather than hiding the field.
  const [pinWhy, setPinWhy] = useState<string | null>(null)
  const [pin, setPin] = useState('')
  const [approval, setApproval] = useState<string | null>(null)
  // Tap to pay: a small payment of the allowance's token goes without the passkey.
  const [tap, setTap] = useState<{ t: TapToPay; left: number } | null>(null)
  const [usePasskey, setUsePasskey] = useState(false)
  useEffect(() => {
    const address = myAddress()
    const t = tapToPay(address)
    const a = j.action
    setTap(null)
    if (!address || !t || !p || p.blocked || (j.network === 'starknet' && p.preview.fee) || a.type !== 'transfer' || a.asset !== t.asset || Number(a.amount) > Number(t.perPay)) return
    // On Starknet, the same allowance under the key derived from the same secret.
    if (j.network === 'starknet' && !t.starkKey) return
    let live = true
    ;(j.network === 'starknet' ? starknetSessionLeft(address, t.starkKey!, a.to, a.amount).then((x) => ({ limit: String(x.left), spent: '0', expiresAt: t.expiresAt })) : sessionState(address, t.sessionKey)).then(
      (st) => {
        const left = Number(st.limit) - Number(st.spent)
        if (live && st.expiresAt * 1000 > Date.now() && left >= Number(a.amount)) setTap({ t, left })
      },
      () => {},
    )
    return () => {
      live = false
    }
  }, [p, j.action])
  useEffect(() => {
    capabilities().then((c) => setRemote(!c.webauthn || !c.platform), () => {})
  }, [])
  // Can this payment go out with the wallet PIN? Only a single transfer of the PIN's token, fee paid by Klyro, within what is left.
  useEffect(() => {
    const address = myAddress()
    const w = walletPin(address)
    const a = j.action
    setPinPay(null)
    setPinWhy(null)
    if (!remote || !address || !w || !p || p.blocked) return
    if (a.type !== 'transfer') return setPinWhy('Your wallet PIN only sends payments. Approve this on your phone.')
    if (a.asset !== w.asset) return setPinWhy(`Your wallet PIN allowance is for ${w.asset}. Approve this ${a.asset} payment on your phone.`)
    // Stellar: the PIN payment is prepared again with its fee owed (forSession). Starknet can't yet.
    if (j.network === 'starknet' && p.preview.fee) return setPinWhy("This payment's network fee is paid in USDC, which only your phone can approve.")
    let live = true
    ;(async () => {
      // Right after a PIN is set, the network may not show the allowance for a few seconds: ask again.
      for (let i = 0; i < 4 && live; i++) {
        const st =
          j.network === 'starknet'
            ? w.starkKey
              ? await starknetSessionLeft(address, w.starkKey, a.to, a.amount).then((x) => ({ limit: String(x.left), spent: '0', expiresAt: w.expiresAt }), () => null)
              : null
            : await sessionState(address, w.sessionKey).catch(() => null)
        if (st) {
          const left = Number(st.limit) - Number(st.spent) // whole tokens
          if (st.expiresAt * 1000 <= Date.now()) return live && setPinWhy('Your wallet PIN allowance expired. Set it again in Security.')
          if (left < Number(a.amount)) return live && setPinWhy(`This is more than your wallet PIN allowance has left (${+left.toFixed(7)} ${w.asset}). Approve it on your phone.`)
          return live && setPinPay({ w, left })
        }
        await new Promise((r) => setTimeout(r, 2000))
      }
      if (live) setPinWhy('Your wallet PIN allowance was not found on your wallet. It may have been removed: set it again in Security.')
    })()
    return () => {
      live = false
    }
  }, [remote, p, j.action])
  // Follow the phone's answer.
  useEffect(() => {
    const address = myAddress()
    if (!approval || !address) return
    const t = setInterval(async () => {
      const r = await approvals.get(address, approval).catch(() => null)
      if (!r || r.status === 'pending') return
      clearInterval(t)
      if (r.status === 'approved' && r.result) {
        setSent(r.result)
        setPhase('done')
        if (!j.forSend) toast.success(`${p?.preview.title ?? 'Payment'}: confirmed`, 'Approved on your phone.')
      } else {
        j.onSignError?.(Object.assign(new Error('You declined this on your phone.'), { name: r.status === 'declined' ? 'NotAllowedError' : 'Error' }))
        setError(r.status === 'declined' ? 'You declined this on your phone.' : r.status === 'expired' ? 'The request expired. Review it again.' : (r.error ?? 'Your phone could not complete this.'))
        setPhase('error')
      }
    }, 2000)
    return () => clearInterval(t)
  }, [approval, p])

  const close = (r: Sent | null) => {
    const address = myAddress()
    if (approval && !r && address) approvals.decline(address, approval).catch(() => {}) // withdraw the request from the phone
    job = null
    emit()
    j.resolve(r)
  }

  // The first step of a send is done: on to the send itself, without a screen to dismiss in between.
  useEffect(() => {
    if (phase === 'done' && sent && j.forSend) {
      toast.info('Your XLM is ready', 'It is not sent yet. Approve step 2 to send it.')
      close(sent)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, sent])

  // Only from 'review' is it certain that nothing was signed or sent.
  const cancel = () => (phase === 'review' ? setCancelled(true) : close(sent))

  useEffect(() => {
    const address = myAddress()
    if (!address) {
      setError('Your wallet is still being set up. Try again in a moment.')
      setPhase('error')
      return
    }
    let live = true
    // A USDC payment bigger than this network holds: move the rest of the wallet's USDC over first.
    if (!j.everywhere && !moved && j.action.type === 'transfer' && j.action.asset === 'USDC') {
      const amount = j.action.amount
      Promise.all([walletMoves.info().catch(() => ({ available: false })), usdcShortfall(address, j.network, amount).catch(() => null)]).then(([info, short]) => {
        if (!live) return
        if (info.available && short) (setShortfall(short), setPhase('topup'))
        else setMoved(true) // nothing to move: prepare as usual
      })
      return () => {
        live = false
      }
    }
    const one = j.network === 'starknet' ? starknet.prepare(address, j.action, j.feeMode, myPasskey()?.publicKey) : stellar.prepare(address, j.action, j.requestId, j.feeMode)
    // A change to the whole wallet: prepare it on every account, then one challenge covers them all.
    // An account where it is already so (or not possible) is left out; the rest still go together.
    const all = !j.everywhere
      ? one.then((x) => ({ x, joint: null, after: null as Prepared | null, sn: null as Prepared | null }))
      : Promise.all([one, starknetConfig().then((c) => (c.enabled ? starknet.prepare(address, j.everywhere === true ? j.action : j.everywhere!, j.feeMode, myPasskey()?.publicKey).catch(() => null) : null))]).then(async ([x, sn]) => {
          const both = x.id && sn?.id && !sn.blocked ? sn : null
          // A wallet whose account code predates joint confirmations confirms each network in turn.
          const joint = both ? await walletJoint.prepare([{ network: 'stellar', id: x.id! }, { network: 'starknet', id: both.id! }]).catch(() => null) : null
          return { x, joint, after: both && !joint ? both : null, sn: joint ? both : null }
        })
    all
      .then(({ x, joint, after, sn }) => live && (setP(x), setJoint(joint), setAfter(after ?? null), setSnPart(sn ?? null), setPhase('review')))
      .catch((e: StellarError) => live && (setError(e.message), setPhase('error')))
    return () => {
      live = false
    }
  }, [j, moved])

  /** Moves `shortfall` USDC from the wallet's other account to this payment's network, then prepares the payment. */
  async function moveThenPay() {
    const address = myAddress()
    const rec = myPasskey()
    if (!address || !rec || !shortfall) return
    setPhase('moving')
    try {
      const q = await walletMoves.quote(address, j.network, shortfall)
      setMoveText(`Moving ${q.move.amountOut} USDC across your wallet…`)
      const prep = q.network === 'starknet' ? await starknet.prepare(address, q.action, 'auto', rec.publicKey) : await stellar.prepare(address, q.action, undefined, 'auto')
      if (prep.blocked || !prep.id) throw new Error(prep.preview.risks.find((r) => r.level === 'block')?.explain ?? 'Your wallet refused to move this money.')
      const sentMove = await (await signPrepared(prep, rec, q.network))()
      await walletMoves.deposit(address, q.move.id, sentMove.hash)
      // Usually about a minute; give it up to 15.
      for (let i = 0; i < 180; i++) {
        await new Promise((r) => setTimeout(r, 5000))
        const m = await walletMoves.get(address, q.move.id).catch(() => null)
        if (m?.status === 'success') break
        if (m && ['refunded', 'failed', 'expired'].includes(m.status)) throw new Error(m.status === 'refunded' ? 'The move was refunded: the money is back where it was.' : (m.error ?? 'The move did not go through.'))
        if (i === 179) throw new Error('Moving the money is taking longer than usual. It will arrive; try the payment again in a few minutes.')
      }
      refreshStarknet()
      setShortfall(null)
      setPhase('loading')
      setMoved(true)
    } catch (e) {
      setError(e instanceof StellarError ? e.message : (e as Error).message)
      setPhase('error')
    }
  }

  // On a computer with a wallet PIN that can pay this, the PIN field shows rather than tap to pay.
  const useTap = !!tap && !usePasskey && !(remote && pinPay)
  const warns = p?.preview.risks.filter((r) => r.level === 'warn') ?? []
  const needsAck = warns.length > 0 && !p?.blocked
  // Refused only by the night guard: a plain payment can wait for the morning instead.
  const blocks = p?.preview.risks.filter((r) => r.level === 'block') ?? []
  const forMorning = phase === 'review' && j.action.type === 'transfer' && !j.requestId && j.network === 'stellar' && (j.action.asset === 'XLM' || j.action.asset === 'USDC') && blocks.length > 0 && blocks.every((r) => r.code === 'night_guard') ? { asset: j.action.asset as 'XLM' | 'USDC', to: j.action.to, amount: j.action.amount } : null

  async function sign() {
    const rec = myPasskey()
    if (!p || !rec) return
    setPhase('signing')
    try {
      let send: () => Promise<Sent>
      if (joint) {
        const all = await signJoint(joint, rec, snPart ? [p, snPart] : [p])
        send = async () => {
          const results = await all()
          refreshStarknet()
          const failed = results.filter((x) => !x.ok)
          if (failed.length) toast.error('Not applied everywhere', `${failed.map((x) => x.error).join(' ')} Try it again from Security.`)
          return results.find((x) => x.ok)!.result!
        }
      } else if (after) {
        const first = await signPrepared(p, rec, j.network)
        send = async () => {
          const r = await first()
          toast.info('One more check', 'Confirm again to apply this to the rest of your wallet.')
          await (await signPrepared(after, rec, 'starknet'))().catch((e) => toast.error('Not applied everywhere', `${(e as Error).message} Try it again from Security.`))
          refreshStarknet()
          return r
        }
      } else send = await signPrepared(p, rec, j.network)
      if (!(await holdBack())) return undone()
      setPhase('signing')
      const r = await send()
      if (j.network === 'starknet') refreshStarknet()
      setSent(r)
      setPhase('done')
      toast.success(`${p.preview.title}: confirmed`, p.preview.fee ? `Fee paid: ${p.preview.fee.amount} ${p.preview.fee.asset}.` : 'Network fee paid by Klyro.')
    } catch (e) {
      j.onSignError?.(e)
      const msg = e instanceof StellarError ? e.message : explainPasskeyError(e).title
      setError(msg)
      setPhase('error')
    }
  }

  function undone() {
    setPin('')
    setPhase('review')
    toast.info('Payment stopped', 'Nothing was sent. The signature was thrown away.')
  }

  async function onPhone() {
    const address = myAddress()
    if (!p?.id || !address) return
    try {
      const a = await approvals.create(address, p.id, { network: j.network, joint: joint?.id })
      setApproval(a.id)
      setPhase('phone')
    } catch (e) {
      setError((e as Error).message)
      setPhase('error')
    }
  }

  /**
   * A wallet PIN or tap to pay signs only one plain transfer. A payment to an app whose fee would be
   * split off it is prepared again with the fee charged to the app's developer instead.
   */
  /** A Starknet payment with the wallet's session: the secret is used now (it is wiped right after), sent later. */
  const starknetSessionSend = (wallet: string, secret: Uint8Array, to: string, amount: string) => {
    const seed = secret.slice()
    return () => payStarknetWithSession(wallet, seed, to, amount).finally(() => seed.fill(0))
  }
  // A session key signs one plain transfer: an app's fee goes to the developer's balance, and the
  // network fee is owed, paid with the next payment approved on the phone.
  const forSession = async (x: Prepared) => (x.preview.appFee || x.preview.fee || x.preview.merchantFee ? stellar.prepare(myAddress()!, j.action, j.requestId, x.preview.fee ? 'later' : j.feeMode, x.preview.appFee ? 'balance' : 'payment') : x)

  async function withPin() {
    if (!p || !pinPay) return
    setPhase('signing')
    try {
      const secret = await openWalletPin(pinPay.w, pin)
      const a = j.action
      const send = j.network === 'starknet' && a.type === 'transfer' ? starknetSessionSend(myAddress()!, secret, a.to, a.amount) : await signWithSession(await forSession(p), pinPay.w.sessionKey, secret)
      secret.fill(0)
      if (!(await holdBack())) return undone()
      setPhase('signing')
      const r = await send()
      setSent(r)
      setPhase('done')
      toast.success(`${p.preview.title}: confirmed`, 'Paid with your wallet PIN.')
    } catch (e) {
      setPin('')
      toast.error('Not sent', (e as Error).message)
      setPhase('review')
    }
  }

  async function withTap() {
    const address = myAddress()
    if (!p || !tap || !address) return
    setPhase('signing')
    try {
      const secret = await openTapToPay(address, tap.t)
      const a = j.action
      const send = j.network === 'starknet' && a.type === 'transfer' ? starknetSessionSend(address, secret, a.to, a.amount) : await signWithSession(await forSession(p), tap.t.sessionKey, secret)
      secret.fill(0)
      if (!(await holdBack())) return undone()
      setPhase('signing')
      const r = await send()
      setSent(r)
      setPhase('done')
      toast.success(`${p.preview.title}: confirmed`, 'Paid with tap to pay.')
    } catch (e) {
      // Tap to pay is a shortcut: when it fails, the passkey still can, so offer that instead of a dead button.
      toast.error('Tap to pay did not work', `${(e as Error).message} ${remote ? 'Use your wallet PIN or your phone instead.' : 'Confirm with your fingerprint or face instead.'}`)
      setUsePasskey(true)
      setPhase('review')
    }
  }

  // The install prompt on Home waits until the first payment.
  useEffect(() => {
    if (phase === 'done' && j.action.type === 'transfer') localStorage.setItem(PAID_ONCE, '1')
  }, [phase, j.action])

  const order = { block: 0, warn: 1, info: 2 }
  const risks = (p?.preview.risks ?? []).filter((r) => r.code !== 'no_limit' && r.code !== 'fee_in_xlm' && !(j.forSend && r.code === 'swap_fee')).sort((a, b) => order[a.level] - order[b.level])

  // A payment that went through gets the full-screen confirmation.
  const a = j.action
  if (phase === 'done' && sent && j.forSend) return null
  if (phase === 'done' && sent && a.type === 'swap')
    return (
      <SuccessScreen
        verb="Swap successful"
        big={`+${+a.minOut} ${a.to}`}
        sub={`at least, for ${+a.amount} ${a.from}`}
        chip={{ label: 'You paid', name: `${+a.amount} ${a.from}`, sub: 'Swapped on Stellar', icon: <ArrowLeftRight className="size-4" /> }}
        footer={`Confirmed in ledger ${sent.ledger.toLocaleString()}. The exact amount you got is in your history.`}
        onDone={() => close(sent)}
      />
    )
  if (phase === 'done' && sent && a.type === 'transfer') return <Success sent={sent} to={a.to} amount={a.amount} asset={String(a.asset)} cashout={p?.preview.cashout} onDone={() => close(sent)} />
  if (cancelled)
    return (
      <SuccessScreen
        failed
        verb={a.type === 'transfer' ? 'Payment cancelled' : 'Cancelled'}
        big={a.type === 'transfer' ? `${+a.amount} ${a.asset}` : 'Cancelled'}
        sub={j.secondStep ? `Nothing was sent. The ${a.type === 'transfer' ? a.asset : 'money'} is in your account.` : 'Nothing was sent.'}
        onDone={() => close(null)}
      />
    )
  // Swipe the sheet down to cancel (not while signing).
  const draggable = phase === 'review' || phase === 'error' || phase === 'loading'
  const startDrag = (e: React.PointerEvent) => draggable && dragControls.start(e)

  return (
    <motion.div className="fixed inset-0 z-[70] flex items-end justify-center scrim p-0 sm:items-center sm:p-6" initial={j.shown ? false : { opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Review"
        className="glass glass-thick flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-[24px] sm:rounded-b-[24px]"
        initial={j.shown ? false : { y: 40, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 40, opacity: 0 }}
        transition={{ type: 'spring', stiffness: 260, damping: 26 }}
        drag={draggable && matchMedia('(max-width: 639px)').matches ? 'y' : false}
        dragControls={dragControls}
        dragListener={false}
        dragConstraints={{ top: 0, bottom: 0 }}
        dragElastic={{ top: 0, bottom: 0.6 }}
        onDragEnd={(_, i) => i.offset.y > 120 && cancel()}
      >
        <div onPointerDown={startDrag} className="shrink-0 touch-none pt-2 pb-1 sm:hidden">
          <div aria-hidden className="mx-auto h-1.5 w-10 rounded-full bg-line-strong" />
        </div>
        <header onPointerDown={startDrag} className="flex shrink-0 touch-none items-center justify-between border-b border-line px-5 py-3 sm:touch-auto">
          <span className="font-display text-[15px] font-semibold">{phase === 'done' ? 'Done' : 'Review'}</span>
          <button onClick={cancel} disabled={phase === 'signing'} className="grid size-8 place-items-center rounded-full text-dim hover:bg-raise hover:text-fg" aria-label="Close">
            <X className="size-4" />
          </button>
        </header>

        {/* Only the details scroll: the confirm button stays in view, above the phone's toolbar. */}
        <div ref={bodyRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-5">
          {phase === 'loading' && (
            <div role="status" aria-label="Checking the transaction against your rules" className="space-y-4 py-2">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-7 w-3/4" />
              <SkeletonLines lines={3} />
              <Skeleton className="h-12 w-full rounded-full" />
            </div>
          )}

          {phase === 'topup' && shortfall && (
            <div className="space-y-4">
              <div>
                <p className="micro">Klyro wallet</p>
                <h2 className="mt-1 font-display text-2xl font-semibold tracking-tight">Getting your USDC ready</h2>
                <p className="mt-2 text-sm leading-relaxed text-dim">
                  Part of your USDC sits elsewhere in your wallet. Klyro moves {shortfall} USDC over first. It takes about a minute and costs a small bridge fee. Then you confirm the payment.
                </p>
              </div>
              <Button variant="primary" className="h-12 w-full text-base" onClick={moveThenPay}>
                Move {shortfall} USDC and continue
              </Button>
            </div>
          )}
          {phase === 'moving' && (
            <div role="status" className="space-y-3 py-4 text-center">
              <Spin className="mx-auto size-6 text-dim" />
              <p className="text-sm text-dim">{moveText || 'Confirm with your fingerprint or face to move the money…'}</p>
              <p className="text-xs text-faint">You can leave this open. The payment comes next.</p>
            </div>
          )}

          {p && phase !== 'loading' && phase !== 'topup' && phase !== 'moving' && (
            <>
              <div className="text-center">
                {!/mainnet$/.test(p.preview.network) && <p className="micro">Test network</p>}
                {(j.forSend || j.secondStep) && <p className="text-sm font-medium text-acid-ink">{j.forSend ? 'Step 1 of 2' : 'Step 2 of 2: last one'}</p>}
                <h2 className="mt-1 font-display text-3xl font-semibold tracking-tight">{j.forSend ? 'Get your XLM ready' : p.preview.title}</h2>
                {/* A payment's rows below already say who and how much; other actions need the sentence. */}
                {!p.preview.effects.length && <p className="mt-2 text-sm leading-relaxed text-dim">{p.preview.summary}</p>}
              </div>

              {j.forSend && a.type === 'swap' ? (
                <>
                  <ul className="divide-y divide-line rounded-2xl bg-raise/60 text-sm">
                    <li className="flex items-center justify-between gap-3 px-4 py-3">
                      <span className="flex min-w-0 items-center gap-2 text-dim">
                        <ArrowUpRight className="size-3.5 shrink-0" /> To <span className={cx('truncate text-fg', j.forSend.name ? 'font-medium' : 'font-mono')}>{j.forSend.name ?? short(j.forSend.to)}</span>
                      </span>
                      <Money amount={+j.forSend.amount} symbol="XLM" className="font-semibold" />
                    </li>
                    <li className="flex items-center justify-between gap-3 px-4 py-3">
                      <span className="text-dim">You pay</span>
                      <span className="text-right font-mono font-semibold">
                        {+a.amount} USDC{j.forSend.own > 0 && <> + {j.forSend.own} XLM</>}
                        <Approx amount={a.amount} symbol="USDC" className="block font-sans font-normal" />
                      </span>
                    </li>
                    <li className="flex items-center justify-between gap-3 px-4 py-3">
                      <span className="text-dim">Network fee</span>
                      <span className="text-right font-mono text-dim">{p.preview.fee ? <>{p.preview.fee.amount} {p.preview.fee.asset}<Approx amount={p.preview.fee.amount} symbol={p.preview.fee.asset} className="block font-sans" /></> : 'Free'}</span>
                    </li>
                  </ul>
                  <p className="text-xs leading-relaxed text-dim">
                    This turns {+a.amount} USDC into at least {+a.minOut} XLM in your account{p.preview.swapFee ? `, with Klyro's ${+p.preview.swapFee.amount} ${p.preview.swapFee.asset} fee included` : ''}. Nothing is sent yet: you approve the send next.
                  </p>
                </>
              ) : p.preview.effects.length > 0 && (
                <ul className="divide-y divide-line rounded-2xl bg-raise/60">
                  {p.preview.effects.map((e, i) => (
                    <li key={i} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                      <span className="flex min-w-0 items-center gap-2 text-dim">
                        {e.delta.startsWith('+') ? <ArrowDownLeft className="size-3.5 shrink-0 text-mint" /> : <ArrowUpRight className="size-3.5 shrink-0" />} {e.delta.startsWith('+') ? 'From' : 'To'} {p.preview.names?.[e.counterparty] ? <span className="truncate font-medium text-fg">{p.preview.names[e.counterparty]}</span> : <span className="truncate font-mono text-fg">{short(e.counterparty)}</span>}
                      </span>
                      <span className="font-mono font-semibold">
                        {e.delta} {e.asset}
                        <Approx amount={e.delta.replace(/^[-+−]/, '')} symbol={e.asset} className="block text-right font-sans font-normal" />
                      </span>
                    </li>
                  ))}
                  <li className="flex items-center justify-between px-4 py-3 text-sm">
                    <span className="text-dim">{p.preview.fee?.owed ? 'Fees' : 'Network fee'}</span>
                    {p.preview.fee ? (
                      <span className="font-mono text-dim">
                        -{p.preview.fee.amount} {p.preview.fee.asset}
                        <Approx amount={p.preview.fee.amount} symbol={p.preview.fee.asset} className="block text-right font-sans" />
                      </span>
                    ) : (
                      <span className="font-mono text-mint">Free</span>
                    )}
                  </li>
                </ul>
              )}

              {risks.length > 0 && (
                <ul className="space-y-2">
                  {risks.map((r) => {
                    const T = tone[r.level]
                    return (
                      <li key={r.code} className={cx('flex gap-3 rounded-xl border px-3.5 py-3', T.cls)}>
                        <T.icon className="mt-0.5 size-4 shrink-0" />
                        <div>
                          <p className="text-sm font-medium">{r.title}</p>
                          <p className="mt-0.5 text-xs leading-relaxed opacity-90">{r.explain}</p>
                          {r.code === 'missing' && r.level === 'block' && j.action.type === 'transfer' && j.action.asset !== 'XLM' && location.pathname.startsWith('/app') && (
                            // 2 XLM: one opens the account, and the rest lets its owner turn on USDC.
                            <span className="mt-2.5 flex flex-wrap gap-2">
                              <Link to={`/app/pay?${new URLSearchParams({ to: j.action.to, asset: 'XLM', amount: '2' })}`} onClick={() => close(null)} className="rounded-full bg-bad px-3.5 py-1.5 text-xs font-medium text-white">
                                Open it with 2 XLM
                              </Link>
                              <Link to="/app/swap?from=USDC&to=XLM" onClick={() => close(null)} className="rounded-full border border-current px-3.5 py-1.5 text-xs font-medium">
                                Get XLM
                              </Link>
                            </span>
                          )}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}

            </>
          )}

          {phase === 'phone' && approval && (
            <div className="flex flex-col items-center gap-4 rounded-2xl bg-raise p-5 text-center">
              <QrCode url={`${location.origin}/app?approve=${approval}`} />
              <p className="font-medium">Approve on your phone</p>
              <p className="text-sm text-dim">Your phone gets a notification if you turned on notifications in its Settings. Or open Klyro on your phone, or scan this code. Confirm with Face ID, your fingerprint or your phone's PIN.</p>
              <p className="flex items-center gap-2 text-xs text-dim">
                <Spin className="size-3.5" /> Waiting for your phone…
              </p>
            </div>
          )}

          {useTap && tap && phase === 'review' && (
            <p className="flex items-start gap-2 rounded-2xl bg-acid/10 px-4 py-3 text-sm">
              <Zap className="mt-0.5 size-4 shrink-0 text-acid-ink" />
              <span>
                Tap to pay: no fingerprint or face needed. {+tap.left.toFixed(2)} {tap.t.asset} left on this device's allowance.{' '}
                <button onClick={() => setUsePasskey(true)} className="text-dim underline underline-offset-2">
                  Use fingerprint or face instead
                </button>
              </span>
            </p>
          )}

          {remote && !(useTap) && phase === 'review' && p && !p.blocked && (
            pinPay ? (
              <div className="rounded-2xl bg-raise/60 p-4 text-center">
                <label className="block">
                  <span className="text-sm font-medium">Enter your wallet PIN</span>
                  {/* One real input, invisible, over the boxes: the keyboard, paste and screen readers work as usual. */}
                  <span className="relative mt-3 flex justify-center gap-2">
                    {Array.from({ length: WALLET_PIN_DIGITS }, (_, i) => (
                      <span key={i} aria-hidden className={cx('grid h-12 w-10 place-items-center rounded-xl border bg-ink', i === Math.min(pin.length, WALLET_PIN_DIGITS - 1) ? 'border-fg' : 'border-line-strong')}>
                        {i < pin.length && <span className="size-2.5 rounded-full bg-fg" />}
                      </span>
                    ))}
                    <input
                      type="password"
                      inputMode="numeric"
                      autoComplete="off"
                      autoFocus
                      aria-label="Wallet PIN"
                      maxLength={WALLET_PIN_DIGITS}
                      value={pin}
                      onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, WALLET_PIN_DIGITS))}
                      className="absolute inset-0 h-full w-full cursor-text opacity-0"
                    />
                  </span>
                </label>
                <p className="mt-3 text-xs text-dim">
                  {pinPay.left.toFixed(2).replace(/\.?0+$/, '')} {pinPay.w.asset} left on this computer's allowance.
                </p>
              </div>
            ) : (
              pinWhy && !pinWhy.startsWith('Your wallet PIN allowance is for') && (
                <p className="flex items-start gap-2 rounded-2xl border border-line px-4 py-3 text-sm text-dim">
                  <KeyRound className="mt-0.5 size-4 shrink-0" /> <span>{pinWhy}</span>
                </p>
              )
            )
          )}

          {phase === 'done' && sent && (
            <div className="space-y-3">
              <p className="flex items-center gap-2 text-mint">
                <CheckCircle2 className="size-5" /> Confirmed in ledger {sent.ledger.toLocaleString()}
              </p>
              <div className="flex flex-wrap gap-2">
                <a href={sent.explorer} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-sm text-acid-ink hover:underline">
                  View on Stellar Expert <ExternalLink className="size-3.5" />
                </a>
                {p?.preview.kind === 'transfer' && (
                  <Link to={`/receipt/${sent.hash}`} onClick={() => close(sent)} className="inline-flex items-center gap-1.5 text-sm text-acid-ink hover:underline">
                    <ReceiptText className="size-3.5" /> Receipt
                  </Link>
                )}
              </div>
            </div>
          )}

          <ErrorToast message={phase === 'error' && error} title="Not sent" />
        </div>

        {/* Next to the buttons, so it's never scrolled out of sight while the button waits on it. */}
        {phase === 'review' && p && !p.blocked && needsAck && (
          <label className="flex shrink-0 cursor-pointer items-start gap-3 border-t border-line bg-panel px-5 pt-3 text-sm">
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-1 size-4 accent-[var(--k-accent)]" />
            <span>I checked the warning above. Continue.</span>
          </label>
        )}
        <footer className="flex shrink-0 gap-2 border-t border-line bg-panel px-5 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {phase === 'undo' ? (
            <div className="relative flex flex-1 items-center gap-3 overflow-hidden rounded-full bg-raise py-1.5 pr-1.5 pl-4">
              <motion.span className="absolute inset-y-0 left-0 bg-acid/25" initial={{ width: '0%' }} animate={{ width: '100%' }} transition={{ duration: UNDO_SECS, ease: 'linear' }} />
              <span className="relative flex-1 text-sm font-medium tabular-nums">Sending in {left}s…</span>
              <Button variant="primary" className="relative" onClick={() => (haptic('warn'), undo.current?.())} autoFocus>
                Undo
              </Button>
            </div>
          ) : phase === 'done' ? (
            <Button variant="primary" className="flex-1" onClick={() => close(sent)}>
              Close
            </Button>
          ) : (
            <>
              <Button variant="quiet" onClick={cancel} disabled={phase === 'signing'}>
                Cancel
              </Button>
              {forMorning ? (
                <WaitForMorning {...forMorning} onDone={() => close(null)} />
              ) : useTap ? (
                <Button variant="primary" className="flex-1" disabled={phase !== 'review' || !p || p.blocked || (needsAck && !ack)} onClick={withTap} autoFocus>
                  {phase === 'signing' ? <Spin className="size-4" /> : <Zap className="size-4" />} Pay
                </Button>
              ) : (
              <>
              {remote && phase !== 'phone' && pinPay && (
                <Button className="flex-1" disabled={phase !== 'review' || !p || p.blocked || (needsAck && !ack)} onClick={onPhone}>
                  <Smartphone className="size-4" /> Phone
                </Button>
              )}
              {remote ? (
                phase === 'phone' ? null : pinPay ? (
                  <Button variant="primary" className="flex-1" disabled={phase !== 'review' || !p || p.blocked || (needsAck && !ack) || pin.length !== WALLET_PIN_DIGITS} onClick={withPin}>
                    {phase === 'signing' ? <Spin className="size-4" /> : <KeyRound className="size-4" />} Pay with PIN
                  </Button>
                ) : (
                  <Button variant="primary" className="flex-1" disabled={phase !== 'review' || !p || p.blocked || (needsAck && !ack)} onClick={onPhone}>
                    {p?.blocked ? 'Blocked' : (<><Smartphone className="size-4" /> Approve on your phone</>)}
                  </Button>
                )
              ) : (
              <Button variant="primary" className="flex-1" disabled={phase !== 'review' || !p || p.blocked || (needsAck && !ack)} onClick={sign}>
                {phase === 'signing' ? (
                  <>
                    <Spin className="size-4" /> Confirm it's you…
                  </>
                ) : p?.blocked ? (
                  'Blocked'
                ) : (
                  'Confirm'
                )}
              </Button>
              )}
              </>
              )}
            </>
          )}
        </footer>
      </motion.div>
    </motion.div>
  )
}

/** After a payment: the success screen, saying where a cash-out went rather than Klyro's address. */
function Success({ sent, to, amount, asset, cashout, onDone }: { sent: Sent; to: string; amount: string; asset: string; cashout?: Preview['cashout']; onDone: () => void }) {
  const w = useWorth({ [asset]: amount })
  // Paid Klyro, but the cash-out could not start (Linq refused it, say): Klyro already sent the USDC back.
  if (cashout && sent.outcome && !sent.outcome.ok)
    return (
      <SuccessScreen
        failed
        verb={sent.outcome.status === 'refunded' ? 'Cash-out refunded' : 'Cash-out did not start'}
        big={`₦${Number(cashout.amountNgn).toLocaleString('en-NG', { maximumFractionDigits: 2 })}`}
        sub={sent.outcome.status === 'refunded' ? `${+amount} ${asset} is back in your account` : 'Klyro is checking what happened to your USDC'}
        chip={{ label: 'To', name: cashout.accountName, sub: `${cashout.bankName} ••${cashout.accountLast4}`, icon: <Landmark className="size-4" /> }}
        footer={sent.outcome.error ?? 'Nothing was paid to the bank. Try again in a few minutes.'}
        onDone={onDone}
      />
    )
  if (cashout)
    return (
      <SuccessScreen
        verb="Cashing out"
        big={`₦${Number(cashout.amountNgn).toLocaleString('en-NG', { maximumFractionDigits: 2 })}`}
        sub={`${+amount} ${asset} sent`}
        chip={{ label: 'To', name: cashout.accountName, sub: `${cashout.bankName} ••${cashout.accountLast4}`, icon: <Landmark className="size-4" /> }}
        footer="Your bank usually gets it within a few minutes. If the payout fails, your USDC comes back."
        onDone={onDone}
      />
    )
  return (
    <SuccessScreen
      verb="Sent"
      big={w.ngn !== null ? <AnimatedNumber value={w.ngn} format={(n) => `₦${n.toLocaleString('en-NG', { maximumFractionDigits: 0 })}`} /> : `${+amount} ${asset}`}
      sub={w.ngn !== null ? `${+amount} ${asset}` : undefined}
      chip={{ label: 'To', name: nameFor(to) ?? short(to), seed: to }}
      receiptHash={sent.hash}
      footer={`Confirmed in ledger ${sent.ledger.toLocaleString()}`}
      onDone={onDone}
    />
  )
}

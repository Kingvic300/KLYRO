/**
 * USDC swapped into the coin of an EVM network (ETH, MON, INJ and so on) through Circle and an exchange there.
 * `OneTapSwap` follows one approved on the Swap page to the end: the coin lands, or everything paid comes back.
 * `CircleSwap` finishes one started before that, when it took two approvals: its USDC is in the person's own wallet there.
 */
import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2 } from 'lucide-react'
import { crossChain, evmWallet, myAddress, sendEvm, type CrossChainTransfer, type EvmNetwork, type EvmPrepared } from '../lib/stellar'
import { useStore } from '../lib/store'
import { Busy, Spin } from './Spin'
import { SwapSteps } from './SwapSteps'
import { toast } from './Toast'
import { TokenLogo } from './TokenLogo'
import { Button, Panel } from './ui'

/** The smallest swap this route takes, in USDC. */
export const CIRCLE_SWAP_FROM = 1

const KEY = 'klyro.circleSwap'
/** The transfer being finished, kept on this device for the wallet that made it. */
export const openCircleSwap = (): string | null => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { wallet: string; id: string } | null
    return v && v.wallet === myAddress() ? v.id : null
  } catch {
    return null
  }
}
export const keepCircleSwap = (id: string | null) => {
  try {
    if (id) localStorage.setItem(KEY, JSON.stringify({ wallet: myAddress(), id }))
    else localStorage.removeItem(KEY)
  } catch {
    // Private mode: the USDC is still in their wallet there, listed on Swap.
  }
}

const STOPPED = ['refunded', 'failed', 'expired', 'requires_attention']
const show = (n: string) => Number(n).toLocaleString(undefined, { maximumFractionDigits: Number(n) < 10 ? 6 : 2 })

export function CircleSwap({ id, onDone }: { id: string; onDone: () => void }) {
  const wallet = myAddress()!
  const rec = useStore((s) => s.account?.passkey ?? s.stellarPasskey)
  const [t, setT] = useState<CrossChainTransfer | null>(null)
  const [review, setReview] = useState<{ p: EvmPrepared; network: EvmNetwork; from: string; amount: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [got, setGot] = useState<{ least: string; explorer: string } | null>(null)
  // The network it goes to, by the same id as the wallet's networks; its coin once the wallet has told us.
  const [coin, setCoin] = useState('')
  const where = t?.toName ?? ''
  const to = t?.to
  useEffect(() => {
    if (to) evmWallet.config().then((c) => setCoin(c.networks?.find((n) => n.id === to)?.native ?? ''), () => {})
  }, [to])
  const landed = t?.status === 'completed'
  const stopped = !!t && STOPPED.includes(t.status)

  useEffect(() => {
    if (landed || stopped) return
    const look = () => crossChain.list(wallet).then((r) => setT(r.items.find((x) => x.id === id) ?? null), () => {})
    void look()
    const timer = setInterval(look, 4_000)
    return () => clearInterval(timer)
  }, [id, wallet, landed, stopped])

  const finish = useCallback(() => (keepCircleSwap(null), onDone()), [onDone])

  async function price() {
    if (!rec || !t) return
    setBusy(true)
    try {
      const [cfg, home] = await Promise.all([evmWallet.config(), evmWallet.home(wallet)])
      const network = cfg.networks?.find((n) => n.id === t.to)
      const held = home.networks.find((n) => n.id === t.to)?.balances?.USDC
      if (!network || held === undefined) throw new Error(`${where} is not answering. Your USDC is safe there. Try again shortly.`)
      // What arrived, or what is left of it.
      const amount = Number(held) < Number(t.received ?? t.amount) ? held : (t.received ?? t.amount)
      if (!(Number(amount) > 0)) throw new Error(`There is no USDC in your ${where} wallet to swap.`)
      setReview({ p: await evmWallet.prepare({ wallet, publicKey: rec.publicKey, network: t.to, asset: 'USDC', amount, toNative: true }), network, from: home.address, amount })
    } catch (e) {
      toast.error('No price', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function confirm() {
    if (!review) return
    setBusy(true)
    try {
      const r = await sendEvm(review.p, { network: review.network, asset: 'USDC', amount: review.amount, toNative: true, from: review.from })
      keepCircleSwap(null)
      setGot({ least: review.p.toNative!.minOut, explorer: r.explorer })
    } catch (e) {
      toast.error('Not swapped', (e as Error).message)
    } finally {
      setReview(null)
      setBusy(false)
    }
  }

  return (
    <Panel label={coin ? `USDC to ${coin}` : 'Your swap'}>
      <div className="space-y-4 p-5 text-sm">
        <p className="flex items-center gap-3 font-medium">
          {coin && <TokenLogo symbol={coin} network={where} className="size-9" />} {t ? `${show(t.amount)} USDC to ${coin} on ${where}` : 'Finding your swap…'}
        </p>
        {got ? (
          <>
            <p className="flex items-center gap-2 rounded-xl bg-mint/10 px-3.5 py-3 font-medium text-mint">
              <CheckCircle2 className="size-5 shrink-0" /> At least {show(got.least)} {coin} is in your {where} wallet.
            </p>
            <a href={got.explorer} target="_blank" rel="noreferrer" className="text-dim underline underline-offset-4 hover:text-fg">
              See the transaction
            </a>
          </>
        ) : stopped ? (
          <p className="rounded-xl bg-warn/10 px-3.5 py-3 text-warn">{t.status === 'refunded' ? 'The transfer could not start. Your USDC came back to your balance.' : (t.error ?? 'The transfer did not go through.')}</p>
        ) : !landed ? (
          <SwapSteps steps={['USDC sent', `Arriving in your ${where} wallet`, `You approve the swap to ${coin}`]} at={!t || t.status === 'awaiting_payment' ? 0 : 1} wait="a few minutes" />
        ) : review ? (
          <div className="space-y-2 rounded-2xl border border-line p-4">
            <p className="font-medium">Swap {show(review.amount)} USDC on {where}</p>
            {review.p.toNative && (
              <p>
                You get about <b>{show(review.p.toNative.expected)} {coin}</b>, at least {show(review.p.toNative.minOut)}. If the price drops below that, nothing is swapped.
              </p>
            )}
            <p className="text-dim">
              Network fee: {review.p.preview.fee.amount} USDC (about ${review.p.preview.fee.usd.toFixed(2)}), taken from the USDC above.
            </p>
            {review.p.preview.risks.map((r) => (
              <p key={r.code} className={r.level === 'block' ? 'text-bad' : 'text-warn'}>
                {r.title}: {r.explain}
              </p>
            ))}
            <p className="text-xs text-dim">Once sent, this can't be cancelled. Your Klyro spending limits do not apply on {where}.</p>
            <div className="flex gap-2">
              <Button variant="quiet" disabled={busy} onClick={() => setReview(null)}>
                Cancel
              </Button>
              <Button variant="primary" className="flex-1" disabled={busy || review.p.blocked} onClick={confirm}>
                {busy && <Spin className="size-4" />}
                {review.p.blocked ? 'Blocked' : 'Confirm'}
              </Button>
            </div>
          </div>
        ) : (
          <>
            <p className="flex items-center gap-2 rounded-xl bg-mint/10 px-3.5 py-3 font-medium text-mint">
              <CheckCircle2 className="size-5 shrink-0" /> Your {show(t.received ?? t.amount)} USDC is in your {where} wallet. One step left.
            </p>
            <Button variant="primary" className="h-13 w-full text-base" disabled={busy || !rec} onClick={price}>
              {busy ? <Busy>Getting a price…</Busy> : `Swap it to ${coin}`}
            </Button>
          </>
        )}
        {(got || stopped || (landed && !review)) && (
          <Button className="w-full" onClick={finish}>
            {got || stopped ? 'New swap' : `Keep it as USDC on ${where}`}
          </Button>
        )}
      </div>
    </Panel>
  )
}

/** A swap approved once: where it is, until the coin or the money back has landed. Klyro finishes it with this page closed. */
export function OneTapSwap({ id, onDone }: { id: string; onDone: () => void }) {
  const wallet = myAddress()!
  const [t, setT] = useState<CrossChainTransfer | null>(null)
  const over = !!t && (t.status === 'completed' || STOPPED.includes(t.status))
  useEffect(() => {
    if (over) return
    const look = () => crossChain.get(wallet, id).then((r) => setT(r.transfer), () => {})
    void look()
    const timer = setInterval(look, 3_000)
    return () => clearInterval(timer)
  }, [id, wallet, over])
  const coin = t?.swap?.asset ?? ''
  const where = t?.toName ?? ''
  const back = !!t?.swap?.state && ['returning', 'coming_back', 'refunding'].includes(t.swap.state)
  return (
    <Panel label={coin ? `USDC to ${coin}` : 'Your swap'}>
      <div className="space-y-4 p-5 text-sm">
        <p className="flex items-center gap-3 font-medium">
          {coin && <TokenLogo symbol={coin} network={where} className="size-9" />} {t ? `${show(t.amount)} USDC to ${coin} on ${where}` : 'Finding your swap…'}
        </p>
        {t?.status === 'completed' ? (
          <>
            <p className="flex items-center gap-2 rounded-xl bg-mint/10 px-3.5 py-3 font-medium text-mint">
              <CheckCircle2 className="size-5 shrink-0" /> {t.swap?.out ? show(t.swap.out) : `At least ${show(t.swap?.minOut ?? '0')}`} {coin} is {t.to === 'injective' ? 'at the Injective address you gave' : `in your ${where} wallet`}.
            </p>
            {t.swap?.explorer && (
              <a href={t.swap.explorer} target="_blank" rel="noreferrer" className="text-dim underline underline-offset-4 hover:text-fg">
                See the transaction
              </a>
            )}
          </>
        ) : t?.status === 'refunded' ? (
          <p className="rounded-xl bg-warn/10 px-3.5 py-3 text-warn">The swap could not be made. {t.refund ? `${show(t.refund.amount)} USDC` : 'Everything you paid'} is back in your balance.</p>
        ) : over ? (
          <p className="rounded-xl bg-warn/10 px-3.5 py-3 text-warn">{t?.error ?? 'The swap did not go through.'}</p>
        ) : back ? (
          <>
            <p className="rounded-xl bg-warn/10 px-3.5 py-3 text-warn">The swap could not be made at the price you agreed to. Everything you paid is coming back.</p>
            <SwapSteps steps={[`Leaving ${where}`, 'Circle is confirming it', 'Back in your balance']} at={t?.swap?.state === 'returning' ? 0 : t?.swap?.state === 'coming_back' ? 1 : 2} wait="up to 20 minutes" />
          </>
        ) : (
          <SwapSteps steps={['USDC sent', `Moving to ${where}`, `Swapping to ${coin || 'the coin'}`]} at={!t || t.status === 'awaiting_payment' || t.status === 'paid' ? 0 : t.swap?.state === 'swapping' ? 2 : 1} wait="one to three minutes" />
        )}
        <Button className="w-full" onClick={onDone}>
          New swap
        </Button>
      </div>
    </Panel>
  )
}

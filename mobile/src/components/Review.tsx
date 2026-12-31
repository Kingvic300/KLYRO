/**
 * The last step of every payment: what will change, what Klyro's checks found, the fee, then your fingerprint or face.
 * Built from the server's dry run of the exact payment, and checked again on this phone (lib/sign.ts).
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ActivityIndicator, Linking, View } from 'react-native'
import { CircleCheck, CircleHelp, CircleX, ScanFace } from 'lucide-react-native'
import { KlyroError } from '@/lib/api'
import { unshownFees } from '@/lib/amounts'
import { exact, short } from '@/lib/format'
import { klyro } from '@/lib/klyro'
import { Cancelled } from '@/lib/passkey'
import { nameFor, usePeople } from '@/lib/people'
import { moneyMoved } from '@/lib/query'
import { session } from '@/lib/session'
import { checkPrepared, signPrepared } from '@/lib/sign'
import type { Prepared, Sent, StellarAction } from '@/lib/types'
import { useTheme } from '@/lib/theme'
import { TokenLogo } from './logos'
import { Sheet } from './Sheet'
import { BREAK, Button, buzz, Fact, Notice, Press, Skeleton, Txt } from './ui'

/** `unknown`: it was sent and the answer never came. It may have gone through, so nothing may be cancelled or tried again blindly. */
export type Outcome = { kind: 'sent'; sent: Sent } | { kind: 'unknown' } | { kind: 'cancelled' }
export interface Ask {
  action: StellarAction
  requestId?: string
}
interface Job {
  load: () => Promise<Ask>
  done: string
  /** Said under the title once it is sent. */
  after?: string
  /** Who an address belongs to, when the screen before knew. */
  names?: Record<string, string>
  onSent?: (s: Sent) => void
  resolve: (o: Outcome) => void
}
let job: Job | null = null
const subs = new Set<() => void>()
const set = (j: Job | null) => ((job = j), subs.forEach((f) => f()))

/** Opens the review at once; `load` may first make an order. `onSent` runs as soon as it is confirmed, before Done is tapped. */
export function review(load: () => Promise<Ask>, o: { done: string; after?: string; names?: Record<string, string>; onSent?: (s: Sent) => void }): Promise<Outcome> {
  if (job) return Promise.resolve({ kind: 'cancelled' })
  return new Promise((resolve) => set({ load, ...o, resolve }))
}

export function ReviewHost() {
  const j = useSyncExternalStore((f) => (subs.add(f), () => void subs.delete(f)), () => job)
  const [n, setN] = useState(0)
  useEffect(() => {
    if (j) setN((x) => x + 1)
  }, [j])
  return j ? <Review key={n} job={j} /> : null
}

const UNDO_SECS = 5
type Phase = 'loading' | 'review' | 'signing' | 'undo' | 'sending' | 'done' | 'unknown' | 'error'

function Review({ job: j }: { job: Job }) {
  const t = useTheme()
  const people = usePeople()
  const [phase, setPhase] = useState<Phase>('loading')
  const [ask, setAsk] = useState<Ask | null>(null)
  const [p, setP] = useState<Prepared | null>(null)
  /** Fees read from the payment itself, on this phone. */
  const [signedFees, setSignedFees] = useState<{ asset: string; amount: string }[]>([])
  const [error, setError] = useState('')
  const [sent, setSent] = useState<Sent | null>(null)
  const [ack, setAck] = useState(false)
  const [left, setLeft] = useState(UNDO_SECS)
  const stop = useRef<(() => void) | null>(null)
  const live = useRef(true)

  const fail = (e: unknown) => {
    if (!live.current) return
    setError((e as Error).message)
    setPhase('error')
    buzz(false)
  }
  async function prepare(a: Ask) {
    const s = session()
    if (!s) throw new Error('Sign in first.')
    const [x, cfg] = await Promise.all([klyro.prepare(s.address, a.action, a.requestId), klyro.config()])
    // Checked before it is shown, so the screen never describes something else than what would be signed.
    const checked = x.blocked ? null : checkPrepared(x, s.address, a.action, cfg)
    if (!live.current) return
    setSignedFees(checked?.fees ?? [])
    setP(x)
    setPhase('review')
  }
  useEffect(() => {
    live.current = true
    j.load()
      .then((a) => {
        if (!live.current) return
        setAsk(a)
        return prepare(a)
      })
      .catch(fail)
    return () => {
      live.current = false
      stop.current?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const close = (o: Outcome) => {
    live.current = false
    set(null)
    j.resolve(o)
  }
  /** Waits out the undo window. False: the person stopped it. */
  const holdBack = () =>
    new Promise<boolean>((resolve) => {
      let n = UNDO_SECS
      setLeft(n)
      setPhase('undo')
      const timer = setInterval(() => {
        n -= 1
        setLeft(n)
        if (n <= 0) end(true)
      }, 1000)
      const end = (go: boolean) => {
        clearInterval(timer)
        stop.current = null
        resolve(go)
      }
      stop.current = () => end(false)
    })

  async function approve() {
    const s = session()
    if (!p || !ask || !s) return
    setPhase('signing')
    let send: () => Promise<Sent>
    try {
      send = await signPrepared(p, s, ask.action)
    } catch (e) {
      // Closing the prompt isn't a failure: back to the review.
      if (e instanceof Cancelled) return setPhase('review')
      return fail(e)
    }
    if (ask.action.type === 'transfer' && !(await holdBack())) {
      if (live.current) setPhase('review')
      return
    }
    setPhase('sending')
    try {
      const r = await send()
      setSent(r)
      setPhase('done')
      buzz(true)
      j.onSent?.(r)
      moneyMoved()
      setTimeout(moneyMoved, 4000)
    } catch (e) {
      // No answer, or the server broke half way: it may be on the network already.
      if (!(e instanceof KlyroError) || e.status === 0 || e.status >= 500) {
        setPhase('unknown')
        buzz(false)
        moneyMoved()
        setTimeout(moneyMoved, 8000)
      } else fail(e)
    }
  }

  const v = p?.preview
  const warns = v?.risks.filter((r) => r.level === 'warn') ?? []
  const needsAck = warns.length > 0 && !p?.blocked
  const who = (a: string) => j.names?.[a] ?? v?.names?.[a] ?? nameFor(a, people) ?? short(a)
  const fees = v ? [v.fee && ['Network fee', v.fee], v.swapFee && ['Klyro swap fee', v.swapFee], v.appFee && [`${v.appFee.app} fee`, v.appFee], v.merchantFee && ['Merchant fee', v.merchantFee], v.feeLater && ['Fee, added to your next payment', v.feeLater]].filter((f): f is [string, { asset: string; amount: string }] => !!f) : []

  for (const f of unshownFees(signedFees, fees.map(([, f]) => f))) fees.push(['Fee to Klyro', f])

  const canClose = !['signing', 'undo', 'sending'].includes(phase)
  const onClose = !canClose ? undefined : () => close(phase === 'done' && sent ? { kind: 'sent', sent } : phase === 'unknown' ? { kind: 'unknown' } : { kind: 'cancelled' })
  const title = { loading: 'Review', review: 'Review', signing: 'Confirm it’s you', undo: 'Sending', sending: 'Sending', done: j.done, unknown: 'Not sure yet', error: 'Not sent' }[phase]

  const footer =
    phase === 'review' ? (
      p?.blocked ? (
        <Button kind="quiet" onPress={() => close({ kind: 'cancelled' })}>
          Close
        </Button>
      ) : (
        <>
          <Button icon={ScanFace} disabled={needsAck && !ack} onPress={() => void approve()}>
            {ask?.action.type === 'transfer' ? 'Approve and send' : 'Approve'}
          </Button>
          <Button kind="plain" onPress={() => close({ kind: 'cancelled' })}>
            Cancel
          </Button>
        </>
      )
    ) : phase === 'undo' ? (
      <Button kind="quiet" onPress={() => stop.current?.()}>
        Undo
      </Button>
    ) : phase === 'done' && sent ? (
      <Button onPress={() => close({ kind: 'sent', sent })}>Done</Button>
    ) : phase === 'unknown' ? (
      <Button onPress={() => close({ kind: 'unknown' })}>Got it</Button>
    ) : phase === 'error' ? (
      <>
        {ask ? (
          <Button
            onPress={() => {
              setP(null)
              setAck(false)
              setPhase('loading')
              prepare(ask).catch(fail)
            }}
          >
            Try again
          </Button>
        ) : null}
        <Button kind="quiet" onPress={() => close({ kind: 'cancelled' })}>
          Close
        </Button>
      </>
    ) : phase === 'loading' ? (
      <Button kind="plain" onPress={() => close({ kind: 'cancelled' })}>
        Cancel
      </Button>
    ) : null

  return (
    <Sheet open title={title} onClose={onClose} footer={footer}>
      {phase === 'loading' ? (
        <View style={{ gap: 14, paddingVertical: 10 }}>
          <Skeleton h={30} w="72%" />
          <Skeleton h={58} r={16} />
          <Skeleton h={18} w="55%" />
        </View>
      ) : phase === 'review' && v ? (
        <>
          <Txt size="lead" bold>
            {v.title}
          </Txt>
          {v.summary && v.summary !== v.title ? (
            <Txt size="small" tone="dim">
              {v.summary}
            </Txt>
          ) : null}
          <View style={{ gap: 12, paddingVertical: 4 }}>
            {v.effects.map((e, i) => (
              <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <TokenLogo symbol={e.asset} size={36} />
                <View style={{ flex: 1 }}>
                  <Txt bold tabular tone={e.delta.startsWith('-') ? 'fg' : 'mint'}>
                    {exact(e.delta.startsWith('-') || e.delta.startsWith('+') ? e.delta : `+${e.delta}`)} {e.asset}
                  </Txt>
                  {e.counterparty ? (
                    <Txt size="small" tone="dim">
                      {e.delta.startsWith('-') ? 'to' : 'from'} {who(e.counterparty)}
                    </Txt>
                  ) : null}
                </View>
              </View>
            ))}
          </View>
          {ask?.action.type === 'transfer' && !v.cashout ? (
            <View style={{ gap: 2 }}>
              <Txt size="small" tone="dim">
                Address
              </Txt>
              <Txt selectable size="tiny" style={BREAK}>
                {ask.action.to}
              </Txt>
            </View>
          ) : null}
          {v.cashout ? (
            <>
              <Fact name="Bank gets" strong>{`₦${exact(v.cashout.amountNgn)}`}</Fact>
              <Fact name="Account">{`${v.cashout.accountName}, ${v.cashout.bankName} ••${v.cashout.accountLast4}`}</Fact>
            </>
          ) : null}
          {fees.map(([name, f]) => (
            <Fact key={name} name={name}>{`${exact(f.amount)} ${f.asset}`}</Fact>
          ))}
          {!fees.length ? <Fact name="Network fee">Paid by Klyro</Fact> : null}
          {v.risks.map((r) => (
            <Notice key={r.code} level={r.level} title={r.title}>
              {r.explain}
            </Notice>
          ))}
          {needsAck ? (
            <Press onPress={() => setAck(!ack)} accessibilityRole="checkbox" accessibilityState={{ checked: ack }} style={{ flexDirection: 'row', gap: 12, alignItems: 'center', minHeight: 48 }}>
              <View style={{ width: 26, height: 26, borderRadius: 8, borderWidth: 2, borderColor: ack ? t.accent : t.strong, backgroundColor: ack ? t.accent : 'transparent', alignItems: 'center', justifyContent: 'center' }}>{ack ? <CircleCheck size={16} color={t.onAccent} /> : null}</View>
              <Txt size="small" bold style={{ flex: 1 }}>
                I read this and still want to go on
              </Txt>
            </Press>
          ) : null}
        </>
      ) : (
        <View accessibilityLiveRegion="polite" style={{ alignItems: 'center', gap: 14, paddingVertical: 22 }}>
          {phase === 'done' ? (
            <CircleCheck size={60} color={t.mint} strokeWidth={1.6} />
          ) : phase === 'error' ? (
            <CircleX size={60} color={t.bad} strokeWidth={1.6} />
          ) : phase === 'unknown' ? (
            <CircleHelp size={60} color={t.warn} strokeWidth={1.6} />
          ) : phase === 'undo' ? (
            <Txt size="hero" tabular>
              {String(left)}
            </Txt>
          ) : (
            <ActivityIndicator size="large" color={t.accent} />
          )}
          <Txt center size="lead" bold>
            {phase === 'done' || phase === 'undo' ? (v?.title ?? '') : phase === 'signing' ? 'Use your fingerprint or face' : phase === 'sending' ? 'Sending your payment…' : phase === 'unknown' ? 'The connection dropped while sending' : 'This did not go through'}
          </Txt>
          <Txt center tone="dim">
            {phase === 'undo' ? 'It goes out when the count ends. Tap Undo to stop it.' : phase === 'done' ? (j.after ?? '') : phase === 'unknown' ? 'It may have gone through. Look in History before you try again, so you don’t pay twice.' : phase === 'error' ? error : ''}
          </Txt>
          {phase === 'done' && sent?.explorer ? (
            <Button kind="plain" onPress={() => void Linking.openURL(sent.explorer)}>
              See it on the network
            </Button>
          ) : null}
        </View>
      )}
    </Sheet>
  )
}

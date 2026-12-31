/** Digital dollars for a bank transfer. */
import * as Clipboard from 'expo-clipboard'
import { router } from 'expo-router'
import { CircleCheck, Copy } from 'lucide-react-native'
import { useEffect, useState } from 'react'
import { ActivityIndicator, Alert, View } from 'react-native'
import { AmountField } from '@/components/AmountField'
import { BankLogo, TokenLogo } from '@/components/logos'
import { toast } from '@/components/Toast'
import { Button, Card, Chip, Fact, IconButton, Notice, Row, Screen, Skeleton, Txt } from '@/components/ui'
import { VerifyNin } from '@/components/VerifyNin'
import { ensureSignedIn } from '@/lib/account'
import { buyEstimate, toTransfer } from '@/lib/amounts'
import { naira, num } from '@/lib/format'
import { klyro } from '@/lib/klyro'
import { Cancelled } from '@/lib/passkey'
import { moneyMoved, useQuery } from '@/lib/query'
import { useSession } from '@/lib/session'
import { read, write } from '@/lib/storage'
import type { OnrampOrder } from '@/lib/types'
import { useTheme } from '@/lib/theme'

/** The naira partner can't cancel an order, so cancelling hides it here. If the transfer was made anyway, the dollars still come. */
const CANCELLED = 'klyro.buy.cancelled'
const SENT = 'klyro.buy.sent'
const ids = (key: string) => read<string[]>(key) ?? []
const add = (key: string, id: string) => write(key, [...ids(key).filter((x) => x !== id), id].slice(-20))
const SAYS: Record<OnrampOrder['status'], string> = { awaiting_payment: 'Waiting for your transfer', processing: 'Your naira arrived', received: 'Sending your dollars', delivered: 'Done', failed: 'Did not go through', expired: 'Expired', refunding: 'Sending your naira back', refunded: 'Naira sent back' }

export default function Buy() {
  const s = useSession()!
  const o = useQuery('buy:options', klyro.buyOptions, { every: 60_000 })
  const c = useQuery(s.token ? `buy:customer:${s.address}` : null, () => klyro.customer(s.address))
  const orders = useQuery(s.token ? `buys:${s.address}` : null, () => klyro.buys(s.address), { every: 8_000 })
  const [, redraw] = useState(0)
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const live = orders.data?.items.find((x) => !ids(CANCELLED).includes(x.id) && (['processing', 'received', 'refunding'].includes(x.status) || (x.status === 'awaiting_payment' && (ids(SENT).includes(x.id) ? now - Date.parse(x.createdAt) < 24 * 3600_000 : Date.parse(x.expiresAt) > now))))
  const off = o.data && !o.data.enabled
  return (
    <Screen title="Buy with naira">
      {off ? (
        <Notice level="warn">{o.data?.reason ?? 'Buying with naira is not available right now.'}</Notice>
      ) : !s.token ? (
        <Card>
          <Txt tone="dim">Confirm it’s you to buy with naira.</Txt>
          <Button onPress={() => void ensureSignedIn().catch((e: Error) => e instanceof Cancelled || toast('Not signed in', e.message, true))}>Confirm it’s me</Button>
        </Card>
      ) : (o.error && !o.data) || (c.error && !c.data) ? (
        <Notice level="warn">{(o.error ?? c.error)!.message}</Notice>
      ) : !o.data || !c.data || !orders.data ? (
        <>
          <Skeleton h={120} r={28} />
          <Skeleton h={60} r={16} />
        </>
      ) : live ? (
        <PayIn key={live.id} order={live} now={now} onChange={() => (redraw((n) => n + 1), void orders.reload())} />
      ) : !c.data.customer?.verified ? (
        <VerifyNin onDone={() => void c.reload()} />
      ) : (
        <Amount opts={o.data} onOrder={() => void orders.reload()} />
      )}
      {!live && orders.data?.items.some((x) => x.status !== 'awaiting_payment' && x.status !== 'expired') ? (
        <View style={{ gap: 8 }}>
          <Txt size="small" bold tone="dim">
            Recent
          </Txt>
          <Card pad={false}>
            {orders.data.items
              .filter((x) => x.status !== 'awaiting_payment' && x.status !== 'expired')
              .slice(0, 5)
              .map((x, i) => (
                <Row key={x.id} first={i === 0} left={<TokenLogo symbol="USDC" />} title={`${num(Number(x.deliverUsdc), 2, 2)} USDC`} detail={naira(x.amountNgn)} right={<Txt size="small" bold tone={x.status === 'delivered' ? 'mint' : 'dim'}>{SAYS[x.status]}</Txt>} />
              ))}
          </Card>
        </View>
      ) : null}
    </Screen>
  )
}

function Amount({ opts, onOrder }: { opts: Parameters<typeof toTransfer>[1] & { feeBps: number; minNgn: number; maxNgn: number }; onOrder: () => void }) {
  const s = useSession()!
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const n = Number(amount)
  const est = buyEstimate(n, opts)
  const bank = toTransfer(n, opts)
  const problem = !n ? null : n < opts.minNgn ? `The least is ${naira(opts.minNgn)}.` : n > opts.maxNgn ? `The most is ${naira(opts.maxNgn)}.` : null
  async function go() {
    setBusy(true)
    try {
      await klyro.buy(s.address, n)
      onOrder()
    } catch (e) {
      toast('Not started', (e as Error).message, true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <AmountField value={amount} onChange={setAmount} naira symbol="USDC" under={est && !problem ? `You get ≈ ${num(est.get, 2, 2)} USDC` : 'How much naira?'} bad={problem} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center' }}>
        {[5000, 10_000, 20_000, 50_000]
          .filter((x) => x >= opts.minNgn && x <= opts.maxNgn)
          .map((x) => (
            <Chip key={x} on={n === x} onPress={() => setAmount(String(x))}>
              {naira(x)}
            </Chip>
          ))}
      </View>
      {est && !problem ? (
        <Card style={{ gap: 10 }}>
          <Fact name="Rate">{`${naira(opts.rate!)} for 1 USDC`}</Fact>
          <Fact name="Klyro fee">{`≈ ${num(est.fee, 4, 2)} USDC`}</Fact>
          {bank !== null && opts.partnerFee ? <Fact name="Naira partner’s fee">{`${naira(opts.partnerFee.ngn)} + ${num(opts.partnerFee.bps / 100)}%`}</Fact> : null}
          {bank !== null ? <Fact name="You transfer" strong>{`≈ ${naira(bank)}`}</Fact> : null}
        </Card>
      ) : null}
      <Button disabled={!n || !!problem || !opts.rate} busy={busy} onPress={() => void go()}>
        Get the bank details
      </Button>
    </>
  )
}

function CopyLine({ name, value, copy, big }: { name: string; value: string; copy: string; big?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Txt size="small" tone="dim">
          {name}
        </Txt>
        <Txt selectable tabular size={big ? 'h1' : 'h2'}>
          {value}
        </Txt>
      </View>
      <IconButton icon={Copy} label={`Copy ${name.toLowerCase()}`} onPress={() => void Clipboard.setStringAsync(copy).then(() => toast(`${name} copied`))} />
    </View>
  )
}

function PayIn({ order, now, onChange }: { order: OnrampOrder; now: number; onChange: () => void }) {
  const t = useTheme()
  const s = useSession()!
  const sent = ids(SENT).includes(order.id) || order.status !== 'awaiting_payment'
  // Asked for this one order, so it moves on as soon as the bank transfer lands.
  const q = useQuery(sent ? `buy:${order.id}` : null, () => klyro.buyStatus(s.address, order.id), { every: 6_000 })
  const o = q.data?.order ?? order
  const done = o.status === 'delivered'
  useEffect(() => {
    if (done) moneyMoved()
  }, [done])
  if (sent) {
    const steps = ['Your transfer', 'Your naira arrived', 'Dollars on the way', 'In your balance']
    const at = { awaiting_payment: 1, processing: 2, received: 3, delivered: 4, failed: 0, expired: 0, refunding: 0, refunded: 0 }[o.status]
    return (
      <>
        <View style={{ alignItems: 'center', gap: 12, paddingVertical: 16 }}>
          {done ? <CircleCheck size={60} color={t.mint} strokeWidth={1.6} /> : at ? <ActivityIndicator size="large" color={t.accent} /> : null}
          <Txt size="h2" center>
            {done ? `${num(Number(o.deliverUsdc), 2, 2)} USDC is in your balance` : SAYS[o.status]}
          </Txt>
          {!done && at ? (
            <Txt tone="dim" center>
              You can leave this page. It goes on by itself.
            </Txt>
          ) : null}
        </View>
        {at ? (
          <Card style={{ gap: 12 }}>
            {steps.map((x, i) => (
              <View key={x} style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
                <CircleCheck size={20} color={i < at ? t.mint : t.strong} />
                <Txt tone={i < at ? 'fg' : 'faint'}>{x}</Txt>
              </View>
            ))}
          </Card>
        ) : (
          <Notice level="warn">{o.error ?? 'Your naira goes back to the account it came from.'}</Notice>
        )}
        {done ? <Button onPress={() => router.navigate('/')}>Done</Button> : null}
        {o.status === 'awaiting_payment' ? (
          <Button
            kind="plain"
            onPress={() => {
              write(SENT, ids(SENT).filter((x) => x !== order.id))
              onChange()
            }}
          >
            Show the bank details again
          </Button>
        ) : null}
      </>
    )
  }
  const left = Math.max(0, Math.floor((Date.parse(order.expiresAt) - now) / 1000))
  const amount = naira(order.amountNgn)
  return (
    <>
      <Card style={{ gap: 18 }}>
        <CopyLine big name="Transfer exactly" value={amount} copy={String(Number(order.amountNgn))} />
        <CopyLine name="Account number" value={order.payTo.accountNumber} copy={order.payTo.accountNumber} />
        <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
          <BankLogo name={order.payTo.bank} />
          <View style={{ flex: 1 }}>
            <Txt bold>{order.payTo.bank}</Txt>
            <Txt size="small" tone="dim">
              {order.payTo.accountName}
            </Txt>
          </View>
        </View>
        <Fact name="You get" strong>{`${num(Number(order.deliverUsdc), 2, 2)} USDC`}</Fact>
        <Fact name="Klyro fee">{`${num(Number(order.feeUsdc), 4, 2)} USDC`}</Fact>
        <Fact name="Time left">{`${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`}</Fact>
      </Card>
      <Notice level="warn">{`Send exactly ${amount} in one transfer. A different amount can’t be matched, and may be held up or sent back.`}</Notice>
      <Button
        onPress={() => {
          add(SENT, order.id)
          onChange()
        }}
      >
        {`I’ve sent ${amount}`}
      </Button>
      <Button
        kind="plain"
        onPress={() =>
          Alert.alert('Cancel this order?', 'Don’t transfer to this account after you cancel. If you already sent the naira, keep the order: it will still arrive.', [
            { text: 'Keep it', style: 'cancel' },
            {
              text: 'Cancel order',
              style: 'destructive',
              onPress: () => {
                add(CANCELLED, order.id)
                onChange()
              },
            },
          ])
        }
      >
        Cancel order
      </Button>
    </>
  )
}

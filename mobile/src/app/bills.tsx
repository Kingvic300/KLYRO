/** Airtime, data, electricity and TV, paid from the Klyro balance. */
import { isMobile, mobile, networkOf, recentNumbers } from '@klyro/web/airtime'
import * as Clipboard from 'expo-clipboard'
import { router } from 'expo-router'
import { useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, View } from 'react-native'
import { AmountField } from '@/components/AmountField'
import { BillerMark } from '@/components/logos'
import { review } from '@/components/Review'
import { toast } from '@/components/Toast'
import { Button, Card, Chip, Fact, Field, Notice, Press, Row, Screen, Segments, Skeleton, Txt } from '@/components/ui'
import { VerifyNin } from '@/components/VerifyNin'
import { ensureSignedIn } from '@/lib/account'
import { billCost, safeUnits } from '@/lib/amounts'
import { naira, token } from '@/lib/format'
import { klyro } from '@/lib/klyro'
import { useBalance } from '@/lib/money'
import { Cancelled } from '@/lib/passkey'
import { onMoneyMoved, useQuery } from '@/lib/query'
import { useSession } from '@/lib/session'
import type { BillCategory, BillOrder } from '@/lib/types'
import { useTheme } from '@/lib/theme'

const CATS: { id: BillCategory; label: string }[] = [
  { id: 'airtime', label: 'Airtime' },
  { id: 'data', label: 'Data' },
  { id: 'electricity', label: 'Power' },
  { id: 'tv', label: 'TV' },
]
const QUICK: Partial<Record<BillCategory, number[]>> = { airtime: [100, 200, 500, 1000, 2000, 5000], electricity: [1000, 2000, 5000, 10_000, 20_000] }
const SAYS: Record<BillOrder['status'], string> = { delivered: 'Delivered', paid: 'On its way', awaiting_payment: 'Not paid', failed: 'Failed', refunded: 'Sent back to you', expired: 'Not paid', cancelled: 'Cancelled' }

export default function Bills() {
  const t = useTheme()
  const s = useSession()!
  const state = useBalance()
  const [cat, setCat] = useState<BillCategory>('airtime')
  const c = useQuery(`bills:${cat}`, () => klyro.billCatalog(cat))
  const who = useQuery(s.token && c.data?.needsCustomer ? `buy:customer:${s.address}` : null, () => klyro.customer(s.address))
  const past = useQuery(s.token ? `billorders:${s.address}` : null, () => klyro.bills(s.address), { every: 8_000 })
  useEffect(() => onMoneyMoved(() => void past.reload()), [past.reload])
  const [provider, setProvider] = useState('')
  const [picked, setPicked] = useState(false)
  const [plan, setPlan] = useState('')
  const [customer, setCustomer] = useState('')
  const [holder, setHolder] = useState<{ for: string; name?: string; error?: string } | null>(null)
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)

  const items = useMemo(() => c.data?.items ?? [], [c.data])
  const providers = useMemo(() => [...new Set(items.map((p) => p.provider))], [items])
  const byPhone = cat === 'airtime' || cat === 'data'
  const chosen = providers.includes(provider) ? provider : (providers[0] ?? '')
  const plans = items.filter((p) => p.provider === chosen)
  const fixed = plans.some((p) => p.amountNgn)
  const product = fixed ? plans.find((p) => p.id === plan) : plans[0]
  const needsName = !!product && product.customer !== 'phone'
  const label = product?.customer === 'meter' ? 'Meter number' : product?.customer === 'smartcard' ? 'Smartcard or IUC number' : 'Phone number'
  const nameKey = `${product?.id}:${customer}`
  const name = holder?.for === nameKey ? holder : null

  const change = (k: BillCategory) => {
    // A phone number carries over between airtime and data, never into a meter field.
    if ((k === 'airtime' || k === 'data') !== byPhone) setCustomer('')
    setAmount('')
    setPlan('')
    setProvider('')
    setPicked(false)
    setCat(k)
  }
  const typeCustomer = (v: string) => {
    const d = byPhone ? mobile(v) : v.replace(/\D/g, '').slice(0, 13)
    setCustomer(d)
    // Follows the number's network until the person picks one.
    const net = byPhone ? networkOf(d) : undefined
    if (net && !picked && providers.includes(net) && net !== chosen) {
      setProvider(net)
      setPlan('')
    }
  }
  const check = () => {
    const key = nameKey
    klyro.billCheck(product!.id, customer).then(
      (r) => setHolder({ for: key, name: r.name }),
      (e: Error) => setHolder({ for: key, error: e.message }),
    )
  }
  useEffect(() => {
    if (!needsName || customer.length < 10 || name) return
    const timer = setTimeout(check, 700)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nameKey, needsName])

  const rate = c.data?.ngnPerUsd ?? 0
  const ngn = product?.amountNgn ?? Number(amount)
  const usdc = billCost(ngn, rate)
  const linq = c.data?.provider === 'linq'
  const min = linq ? 100 : 50
  const max = linq ? 50_000 : 500_000
  const held = state.data?.balances.USDC
  const problem = !ngn ? null : ngn < min ? `The least is ${naira(min)}.` : ngn > max ? `The most in one go is ${naira(max)}.` : held !== undefined && safeUnits(usdc) > safeUnits(held) ? `This needs ${usdc} USDC. You have ${token(held, 'USDC')}.` : null
  const customerOk = byPhone ? isMobile(customer) : customer.length >= 6 && !!name?.name
  const mustVerify = !!c.data?.needsCustomer && (!s.token || !who.data?.customer?.verified)

  async function go() {
    if (!product) return
    setBusy(true)
    let id: string | null = null
    try {
      await ensureSignedIn()
      const out = await review(
        async () => {
          const o = await klyro.bill(s.address, { productId: product.id, customerId: customer, amountNgn: product.amountNgn ? undefined : ngn })
          id = o.orderId
          return { action: { type: 'transfer', asset: 'USDC', to: o.to, amount: o.amountUsdc }, requestId: o.requestId }
        },
        { done: 'Paid', after: cat === 'electricity' ? 'Your token shows below in a moment.' : 'It usually arrives within a minute.', onSent: () => void past.reload() },
      )
      if (out.kind === 'cancelled' && id) void klyro.cancelBill(s.address, id).then(past.reload, () => {})
      if (out.kind === 'sent') {
        setAmount('')
        setPlan('')
      }
      if (out.kind === 'unknown') router.navigate('/history')
    } catch (e) {
      if (!(e instanceof Cancelled)) toast('Not paid', (e as Error).message, true)
    } finally {
      setBusy(false)
    }
  }

  const orders = (past.data?.items ?? []).filter((x) => !['expired', 'cancelled'].includes(x.status)).slice(0, 6)
  const recent = byPhone ? recentNumbers(past.data?.items ?? [], [customer]) : []
  const comingSoon = c.error && /not enabled/i.test(c.error.message)
  return (
    <Screen
      title="Bills"
      footer={
        items.length && !mustVerify ? (
          <Button disabled={!product || !customerOk || !ngn || !!problem} busy={busy} onPress={() => void go()}>
            {usdc && !problem ? `Review, ${usdc} USDC` : 'Review'}
          </Button>
        ) : undefined
      }
    >
      <Segments value={cat} onChange={change} options={CATS} />
      {c.error && !c.data ? (
        <Notice title={comingSoon ? 'Coming soon' : undefined} level={comingSoon ? 'info' : 'warn'}>
          {comingSoon ? 'Bills are not switched on yet.' : c.error.message}
        </Notice>
      ) : !c.data ? (
        <>
          <Skeleton h={48} r={24} />
          <Skeleton h={56} r={16} />
        </>
      ) : !items.length ? (
        <Notice title="Coming soon">{`${CATS.find((x) => x.id === cat)!.label} payments are not here yet.`}</Notice>
      ) : mustVerify ? (
        !s.token ? (
          <Card>
            <Txt tone="dim">Confirm it’s you to pay bills.</Txt>
            <Button onPress={() => void ensureSignedIn().catch((e: Error) => e instanceof Cancelled || toast('Not signed in', e.message, true))}>Confirm it’s me</Button>
          </Card>
        ) : who.data ? (
          <VerifyNin onDone={() => void who.reload()} />
        ) : who.error ? (
          <Notice level="warn">{who.error.message}</Notice>
        ) : (
          <Skeleton h={120} r={28} />
        )
      ) : (
        <>
          <Field label={label} placeholder={byPhone ? '0803 123 4567' : ''} value={customer} onChangeText={typeCustomer} keyboardType="number-pad" bad={!!name?.error} hint={name?.error ?? (name?.name ? name.name : byPhone && customer.length === 11 && !isMobile(customer) ? 'That is not a Nigerian mobile number.' : needsName && customer.length >= 10 ? 'Checking the name…' : null)} />
          {name?.error ? (
            <Button kind="quiet" onPress={() => (setHolder(null), check())}>
              Check again
            </Button>
          ) : null}
          {recent.length && !customer ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {recent.map((r) => (
                <Chip key={r.number} left={<BillerMark name={r.provider} size={26} />} onPress={() => (setProvider(r.provider), setPicked(true), setCustomer(r.number))}>
                  {r.number}
                </Chip>
              ))}
            </View>
          ) : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {providers.map((p) => (
              <Chip key={p} on={p === chosen} left={<BillerMark name={p} size={26} />} onPress={() => (setProvider(p), setPicked(true), setPlan(''))}>
                {p.replace(/\s*\(.*\)$/, '').replace(/ Electric$/, '')}
              </Chip>
            ))}
          </View>
          {fixed ? (
            <Card pad={false}>
              {plans.map((p, i) => (
                <Press key={p.id} onPress={() => setPlan(p.id)} accessibilityRole="radio" accessibilityState={{ checked: p.id === plan }} style={p.id === plan ? { backgroundColor: t.raise } : undefined}>
                  <Row first={i === 0} title={p.name} right={<Txt bold tabular tone={p.id === plan ? 'accentInk' : 'fg'}>{naira(p.amountNgn ?? 0)}</Txt>} />
                </Press>
              ))}
            </Card>
          ) : (
            <>
              <AmountField value={amount} onChange={(v) => setAmount(v.split('.')[0]!)} naira symbol="USDC" under={usdc ? `${usdc} USDC` : 'How much?'} />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center' }}>
                {(QUICK[cat] ?? []).map((n) => (
                  <Chip key={n} on={Number(amount) === n} onPress={() => setAmount(String(n))}>
                    {naira(n)}
                  </Chip>
                ))}
              </View>
            </>
          )}
          {problem ? <Notice level="warn">{problem}</Notice> : null}
          {usdc && !problem ? (
            <Card style={{ gap: 10 }}>
              <Fact name="Rate">{`${naira(rate)} for 1 USDC`}</Fact>
              <Fact name="You pay" strong>{`${usdc} USDC`}</Fact>
            </Card>
          ) : null}
          <Txt size="small" tone="dim">
            If the provider can’t deliver, your money comes back to your balance.
          </Txt>
        </>
      )}
      {orders.length ? (
        <View style={{ gap: 8 }}>
          <Txt size="small" bold tone="dim">
            Recent
          </Txt>
          <Card pad={false}>
            {orders.map((x, i) => (
              <Row
                key={x.id}
                first={i === 0}
                left={x.status === 'paid' ? <ActivityIndicator color={t.accent} style={{ width: 34 }} /> : <BillerMark name={x.product.split(' ')[0]!} />}
                title={x.token ? `Token ${x.token}` : x.product}
                detail={x.token ? `${x.product} · tap to copy` : `${x.customerId} · ${naira(x.amountNgn)}`}
                onPress={x.token ? () => void Clipboard.setStringAsync(x.token!).then(() => toast('Token copied')) : undefined}
                right={
                  x.status === 'awaiting_payment' ? (
                    <Press onPress={() => void klyro.cancelBill(s.address, x.id).then(past.reload, (e: Error) => toast('Not cancelled', e.message, true))} hitSlop={12}>
                      <Txt size="small" bold tone="accentInk">
                        Cancel
                      </Txt>
                    </Press>
                  ) : (
                    <Txt size="small" bold tone={x.status === 'delivered' ? 'mint' : x.status === 'paid' ? 'warn' : 'dim'}>
                      {SAYS[x.status]}
                    </Txt>
                  )
                }
              />
            ))}
          </Card>
        </View>
      ) : null}
    </Screen>
  )
}

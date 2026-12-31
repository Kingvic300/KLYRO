/** Naira to a Nigerian bank, from the Klyro balance. */
import { sameName } from '@klyro/web/banks'
import { router, useLocalSearchParams } from 'expo-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Alert, View } from 'react-native'
import { AmountField } from '@/components/AmountField'
import { BankPicker } from '@/components/BankPicker'
import { BankLogo } from '@/components/logos'
import { review } from '@/components/Review'
import { toast } from '@/components/Toast'
import { Button, Card, Fact, Field, Notice, Press, Row, Screen, Skeleton, Txt } from '@/components/ui'
import { ensureSignedIn } from '@/lib/account'
import { cashoutFee, maxCashout } from '@/lib/amounts'
import { naira, num } from '@/lib/format'
import { klyro } from '@/lib/klyro'
import { useBalance } from '@/lib/money'
import { Cancelled } from '@/lib/passkey'
import { forgetBank, saveBank, useSavedBanks, type SavedBank } from '@/lib/people'
import { onMoneyMoved, useQuery } from '@/lib/query'
import { useSession } from '@/lib/session'
import type { CashoutOrder } from '@/lib/types'
import { useTheme } from '@/lib/theme'

const MIN = 100
const SAYS: Record<CashoutOrder['status'], string> = { awaiting_deposit: 'Not paid', converting: 'Changing to dollars', deposited: 'Paying the bank', processing: 'Paying the bank', success: 'In the bank', refund_due: 'Sending your money back', refunding: 'Sending your money back', refunded: 'Sent back to you', failed: 'Did not go through', expired: 'Not paid' }
const MOVING: CashoutOrder['status'][] = ['converting', 'deposited', 'processing', 'refund_due', 'refunding']

/** Tells Klyro which payment is for this order. Klyro also finds it by itself, so a failure here loses nothing. */
async function tellPaid(account: string, id: string, hash: string) {
  for (let i = 0; ; i++) {
    try {
      return (await klyro.cashoutPaid(account, id, hash)).order
    } catch (e) {
      if (i >= 3) throw e
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)))
    }
  }
}

export default function CashOut() {
  const t = useTheme()
  const s = useSession()!
  const link = useLocalSearchParams<{ account?: string }>()
  const state = useBalance()
  const saved = useSavedBanks()
  const o = useQuery('cashout:options', klyro.cashoutOptions, { every: 60_000 })
  const orders = useQuery(s.token ? `cashouts:${s.address}` : null, () => klyro.cashouts(s.address), { every: 10_000 })
  useEffect(() => onMoneyMoved(() => void orders.reload()), [orders.reload])
  const [code, setCode] = useState('')
  const [number, setNumber] = useState((link.account ?? '').replace(/\D/g, '').slice(0, 10))
  const [holder, setHolder] = useState<{ for: string; name: string } | null>(null)
  const [check, setCheck] = useState('')
  const [checking, setChecking] = useState(false)
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const turn = useRef(0)

  const banks = useMemo(() => o.data?.banks ?? [], [o.data])
  const bank = banks.find((b) => b.code === code) ?? null
  const key = `${code}:${number}`
  const name = holder?.for === key ? holder.name : ''
  const ready = !!bank && number.length === 10

  const lookUp = async () => {
    if (!bank) return
    const mine = ++turn.current
    setChecking(true)
    setCheck('')
    try {
      await ensureSignedIn()
      const r = await klyro.verifyBank(s.address, { bankCode: bank.code, accountNumber: number })
      if (mine === turn.current) setHolder({ for: key, name: r.accountName })
    } catch (e) {
      if (mine === turn.current) setCheck(e instanceof Cancelled ? 'Confirm it’s you to check this account.' : (e as Error).message)
    } finally {
      if (mine === turn.current) setChecking(false)
    }
  }
  useEffect(() => {
    turn.current++
    setCheck('')
    setChecking(false)
    if (ready && !name) void lookUp()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ready])

  if (!o.data)
    return (
      <Screen title="Cash out">
        {o.error ? <Notice level="warn">{o.error.message}</Notice> : [0, 1, 2].map((i) => <Skeleton key={i} h={60} r={16} />)}
      </Screen>
    )
  const { rate, enabled, reason } = o.data
  if (!enabled || !rate)
    return (
      <Screen title="Cash out">
        <Notice level="warn">{reason ?? 'Cashing out is not available right now. Try again soon.'}</Notice>
      </Screen>
    )

  const held = Number(state.data?.balances.USDC ?? 0)
  const max = maxCashout(held, o.data)
  const n = Number(amount)
  const usdc = n / rate
  const fee = cashoutFee(usdc, o.data)
  const problem = !n ? null : n < MIN ? `The least is ${naira(MIN)}.` : state.data && n > max ? (max >= MIN ? `The most you can cash out now is ${naira(max)}.` : 'You don’t have enough USDC.') : null

  const fillIn = (b: SavedBank) => {
    const found = banks.find((x) => x.name === b.bankName)
    if (!found) return toast('This bank is not available now', 'Choose it from the list instead.', true)
    setCode(found.code)
    setNumber(b.accountNumber)
  }

  async function go() {
    if (!bank || !name) return
    setBusy(true)
    let id: string | null = null
    try {
      await ensureSignedIn()
      const out = await review(
        async () => {
          const r = await klyro.cashout(s.address, { bankCode: bank.code, accountNumber: number, amountNgn: n })
          id = r.order.id
          return r
        },
        {
          done: 'On its way to the bank',
          after: `${naira(n)} for ${name}. It usually lands in a few minutes.`,
          onSent: (sent) => {
            saveBank({ bankName: bank.name, accountNumber: number, accountName: name })
            tellPaid(s.address, id!, sent.hash).then(
              (order) => {
                if (order.status === 'failed' || order.status === 'refunded') toast('The bank was not paid', order.error ?? 'Your money comes back to your balance.', true)
                void orders.reload()
              },
              () => toast('Klyro is still matching this payment', 'Your cash-out goes on by itself. Watch it below.'),
            )
          },
        },
      )
      // Only when nothing was sent: an order that may be paid must stay open.
      if (out.kind === 'cancelled' && id) void klyro.cancelCashout(s.address, id).catch(() => {})
      if (out.kind === 'sent') setAmount('')
      if (out.kind === 'unknown') router.navigate('/history')
      void orders.reload()
    } catch (e) {
      if (!(e instanceof Cancelled)) toast('Not started', (e as Error).message, true)
    } finally {
      setBusy(false)
    }
  }

  const recent = (orders.data?.items ?? []).filter((x) => x.status !== 'awaiting_deposit' && x.status !== 'expired').slice(0, 5)
  const known = saved.find((b) => b.accountNumber === number && b.bankName === bank?.name)
  return (
    <Screen
      title="Cash out"
      footer={
        <Button disabled={!name || !n || !!problem} busy={busy} onPress={() => void go()}>
          Review cash-out
        </Button>
      }
    >
      <AmountField value={amount} onChange={setAmount} naira symbol="USDC" under={`≈ ${num(usdc || 0, 2, 2)} USDC`} onMax={max >= MIN ? () => setAmount(String(max)) : undefined} bad={problem} />
      {saved.length && !number ? (
        <View style={{ gap: 8 }}>
          <Txt size="small" bold tone="dim">
            Your bank accounts
          </Txt>
          <Card pad={false}>
            {saved.map((b, i) => (
              <Press
                key={b.bankName + b.accountNumber}
                accessibilityHint="Hold to remove"
                onPress={() => fillIn(b)}
                onLongPress={() =>
                  Alert.alert('Remove this account?', `${b.accountName}, ${b.bankName}`, [
                    { text: 'Keep', style: 'cancel' },
                    { text: 'Remove', style: 'destructive', onPress: () => forgetBank(b) },
                  ])
                }
              >
                <Row first={i === 0} left={<BankLogo name={b.bankName} />} title={b.accountName} detail={`${b.bankName} · ${b.accountNumber}`} />
              </Press>
            ))}
          </Card>
          <Txt size="tiny" tone="faint">
            Hold an account to remove it.
          </Txt>
        </View>
      ) : null}
      <Field label="Account number" placeholder="10 digits" keyboardType="number-pad" maxLength={10} value={number} onChangeText={(v) => setNumber(v.replace(/\D/g, '').slice(0, 10))} />
      <BankPicker banks={banks} bank={bank} onPick={(b) => setCode(b.code)} />
      {checking ? (
        <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
          <ActivityIndicator color={t.dim} />
          <Txt tone="dim">Checking the name…</Txt>
        </View>
      ) : check ? (
        <>
          <Notice level="warn">{check}</Notice>
          <Button kind="quiet" onPress={() => void lookUp()}>
            Check again
          </Button>
        </>
      ) : name ? (
        <Card style={{ gap: 4 }}>
          <Txt size="small" tone="dim">
            The bank says this account belongs to
          </Txt>
          <Txt size="lead" bold>
            {name}
          </Txt>
          {known && !sameName(known.accountName, name) ? <Notice level="warn">Last time this account was in the name {known.accountName}.</Notice> : null}
        </Card>
      ) : null}
      {n && !problem ? (
        <Card style={{ gap: 10 }}>
          <Fact name="Rate">{`${naira(rate)} for 1 USDC`}</Fact>
          <Fact name="Klyro fee">{`≈ ${num(fee, 4, 2)} USDC`}</Fact>
          <Fact name="Leaves your balance" strong>{`≈ ${num(usdc + fee, 2, 2)} USDC`}</Fact>
        </Card>
      ) : null}
      {recent.length ? (
        <View style={{ gap: 8 }}>
          <Txt size="small" bold tone="dim">
            Recent
          </Txt>
          <Card pad={false}>
            {recent.map((x, i) => (
              <Row key={x.id} first={i === 0} left={MOVING.includes(x.status) ? <ActivityIndicator color={t.accent} style={{ width: 40 }} /> : <BankLogo name={x.bank.name} />} title={naira(x.amountNgn)} detail={`${x.bank.accountName} ••${x.bank.accountLast4}`} right={<Txt size="small" bold tone={x.status === 'success' ? 'mint' : MOVING.includes(x.status) ? 'warn' : 'dim'} style={{ maxWidth: 120, textAlign: 'right' }}>{SAYS[x.status]}</Txt>} />
            ))}
          </Card>
        </View>
      ) : null}
    </Screen>
  )
}

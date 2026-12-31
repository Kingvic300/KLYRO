/** Paying someone: who, how much, review. */
import * as Clipboard from 'expo-clipboard'
import { router, useLocalSearchParams } from 'expo-router'
import { ClipboardPaste, ScanLine, X } from 'lucide-react-native'
import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, View } from 'react-native'
import { AmountField } from '@/components/AmountField'
import { TokenLogo } from '@/components/logos'
import { review } from '@/components/Review'
import { Button, Card, Chip, Field, IconButton, Notice, Row, Screen, Txt } from '@/components/ui'
import { maxSpend, nairaToCoin, safeUnits } from '@/lib/amounts'
import { exact, naira, short, token } from '@/lib/format'
import { useBalance, useNairaPrices } from '@/lib/money'
import { nameFor, rememberId, rememberPerson, usePeople } from '@/lib/people'
import { setPrefs, usePrefs } from '@/lib/prefs'
import { readRecipient, withMemoId } from '@/lib/recipient'
import { resolve, type Payee } from '@/lib/resolve'
import { useSession } from '@/lib/session'
import type { Asset } from '@/lib/types'
import { useTheme } from '@/lib/theme'

const memoAddress = (g: string, memo: string) => {
  try {
    return withMemoId(g, memo)
  } catch {
    return undefined
  }
}

export default function Send() {
  const t = useTheme()
  const me = useSession()!.address
  const people = usePeople()
  const state = useBalance()
  const price = useNairaPrices()
  const { inNaira } = usePrefs()
  /** `at` makes the same link opened twice count as new. */
  const link = useLocalSearchParams<{ to?: string; asset?: string; at?: string }>()
  const [text, setText] = useState('')
  const [payee, setPayee] = useState<Payee | null>(null)
  const [problem, setProblem] = useState('')
  const [looking, setLooking] = useState(false)
  const [asset, setAsset] = useState<Asset>('USDC')
  const [amount, setAmount] = useState('')
  const [memo, setMemo] = useState('')
  const [busy, setBusy] = useState(false)
  const turn = useRef(0)

  const find = async (raw: string) => {
    const mine = ++turn.current
    setProblem('')
    setPayee(null)
    setMemo('')
    if (!raw.trim()) return setLooking(false)
    setLooking(true)
    const f = await resolve(raw, me, nameFor(raw.trim(), people))
    if (mine !== turn.current) return
    setLooking(false)
    if (f.kind === 'problem') return setProblem(f.why)
    if (f.kind === 'bank') return router.push({ pathname: '/cashout', params: { account: f.accountNumber } })
    if (f.kind === 'handoff') return router.push({ pathname: '/handoff', params: { id: f.id } })
    setPayee(f.payee)
    if (f.payee.asset) setAsset(f.payee.asset)
    if (f.payee.amount) {
      setPrefs({ inNaira: false })
      setAmount(f.payee.amount)
    }
  }
  const type = (s: string) => {
    setText(s)
    setPayee(null)
    setProblem('')
    turn.current++
    setLooking(false)
  }
  const choose = (s: string) => {
    setText(s)
    void find(s)
  }
  useEffect(() => {
    if (!link.to) return
    setAmount('')
    if (link.asset === 'USDC' || link.asset === 'XLM') setAsset(link.asset)
    choose(link.to)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link.to, link.at])
  // A name or number is looked up once typing stops. An address needs no waiting, and costs nothing to read.
  useEffect(() => {
    if (!text || payee || looking || problem) return
    const kind = readRecipient(text).kind
    if (kind === 'problem' || kind === 'bank' || kind === 'handoff') return
    const timer = setTimeout(() => void find(text), kind === 'address' ? 50 : 600)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text])

  const each = price(asset)
  const typingNaira = inNaira && !!each && !payee?.amount
  const coin = typingNaira ? nairaToCoin(amount, each, asset) : amount.replace(/\.$/, '')
  const held = state.data?.balances[asset]
  const over = held !== undefined && safeUnits(coin) > safeUnits(held)
  const fixed = !!payee?.amount
  // Exchanges share one address between customers and tell them apart by a number.
  const takesMemo = !!payee?.address.startsWith('G') && !payee.requestId && !payee.id
  const to = payee && takesMemo && memo ? memoAddress(payee.address, memo) : payee?.address
  const ok = !!to && safeUnits(coin) > 0n && !over

  const under = !each ? undefined : typingNaira ? (coin ? `${exact(coin)} ${asset}` : `0 ${asset}`) : `≈ ${naira(Math.round((Number(coin) || 0) * each * 100) / 100)}`
  const flip = () => {
    // The amount follows, so nobody sends ₦20 as 20 dollars.
    if (typingNaira) setAmount(coin)
    else setAmount(each && Number(coin) ? String(Math.round(Number(coin) * each)) : '')
    setPrefs({ inNaira: !typingNaira })
  }

  async function pay() {
    if (!payee || !to) return
    setBusy(true)
    const p = payee
    const out = await review(async () => ({ action: { type: 'transfer', asset, to, amount: coin }, requestId: p.requestId }), {
      done: 'Sent',
      names: { [to]: p.name },
      after: `${exact(coin)} ${asset} is with ${p.name}.`,
      onSent: () => {
        rememberPerson(to, p.name === short(p.address) ? short(to) : p.name)
        if (p.id) rememberId(p.id, p.address)
      },
    })
    setBusy(false)
    if (out.kind === 'cancelled') return
    type('')
    setAmount('')
    if (out.kind === 'unknown') router.navigate('/history')
  }

  const recent = people.filter((p) => p.address !== me).slice(0, 6)
  return (
    <Screen
      title="Send"
      back={false}
      right={<IconButton icon={ScanLine} label="Scan a code" onPress={() => router.push('/scan')} />}
      footer={
        payee ? (
          <Button disabled={!ok} busy={busy} onPress={() => void pay()}>
            Review payment
          </Button>
        ) : undefined
      }
    >
      <Field
        label="To"
        placeholder="Klyro ID, phone number or address"
        value={text}
        onChangeText={type}
        onSubmitEditing={() => void find(text)}
        autoCapitalize="none"
        returnKeyType="search"
        bad={!!problem}
        hint={problem || null}
        right={
          looking ? (
            <ActivityIndicator color={t.dim} style={{ marginRight: 12 }} />
          ) : text ? (
            <IconButton icon={X} label="Clear" onPress={() => type('')} />
          ) : (
            <IconButton
              icon={ClipboardPaste}
              label="Paste"
              onPress={() =>
                void Clipboard.getStringAsync().then((s) => {
                  if (s.trim()) choose(s.trim().slice(0, 500))
                })
              }
            />
          )
        }
      />
      {payee ? (
        <>
          <Card pad={false}>
            <Row first title={payee.name} detail={payee.name === short(payee.address) ? 'Check the address in the review' : short(payee.address)} />
          </Card>
          {payee.warn ? (
            <Notice level="warn" title="This ID changed hands">
              {payee.warn}
            </Notice>
          ) : null}
          {takesMemo ? <Field label="Memo number (exchanges only)" placeholder="Leave empty for a person" value={memo} onChangeText={(m) => setMemo(m.replace(/\D/g, '').slice(0, 20))} keyboardType="number-pad" bad={!to} hint={to ? 'An exchange needs this to credit you.' : 'That memo number is too large. Check it with the exchange.'} /> : null}
          <AmountField
            value={amount}
            onChange={fixed ? () => {} : setAmount}
            naira={typingNaira}
            symbol={asset}
            under={under}
            onFlip={each && !fixed ? flip : undefined}
            onMax={
              fixed || !held
                ? undefined
                : () => {
                    const m = maxSpend(held, asset)
                    setPrefs({ inNaira: false })
                    // Max is an exact amount of the coin: rounding it through naira would leave some behind.
                    setAmount(m === '0' ? '' : m)
                  }
            }
            bad={over ? `You have ${token(held!, asset)}.` : null}
          />
          {payee.asset ? null : (
            <View style={{ flexDirection: 'row', gap: 10, justifyContent: 'center' }}>
              {(['USDC', 'XLM'] as const).map((a) => (
                <Chip
                  key={a}
                  on={asset === a}
                  left={<TokenLogo symbol={a} size={26} />}
                  onPress={() => {
                    setAsset(a)
                    if (!typingNaira) setAmount('')
                  }}
                >
                  {a}
                </Chip>
              ))}
            </View>
          )}
        </>
      ) : !text ? (
        <>
          {recent.length ? (
            <View style={{ gap: 8 }}>
              <Txt size="small" bold tone="dim">
                Paid before
              </Txt>
              <Card pad={false}>
                {recent.map((p, i) => (
                  <Row key={p.address} first={i === 0} title={p.name} detail={short(p.address)} onPress={() => choose(p.name.endsWith('@klyro') ? p.name : p.address)} />
                ))}
              </Card>
            </View>
          ) : null}
          <Notice>To pay a Nigerian bank account, type its 10-digit number here or use Cash out.</Notice>
        </>
      ) : null}
    </Screen>
  )
}

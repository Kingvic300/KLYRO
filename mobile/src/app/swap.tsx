/** USDC to XLM and back. */
import { ArrowDownUp } from 'lucide-react-native'
import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { AmountField } from '@/components/AmountField'
import { TokenLogo } from '@/components/logos'
import { review } from '@/components/Review'
import { Button, Card, Fact, IconButton, Notice, Screen, Skeleton, Txt } from '@/components/ui'
import { maxSpend, safeUnits } from '@/lib/amounts'
import { exact, num, token } from '@/lib/format'
import { klyro } from '@/lib/klyro'
import { useBalance } from '@/lib/money'
import type { Asset, SwapQuote } from '@/lib/types'

export default function Swap() {
  const state = useBalance()
  const [from, setFrom] = useState<Asset>('USDC')
  const to: Asset = from === 'USDC' ? 'XLM' : 'USDC'
  const [typed, setTyped] = useState('')
  const amount = typed.replace(/\.$/, '')
  const [quote, setQuote] = useState<{ for: string; q?: SwapQuote; error?: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const held = state.data?.balances[from]
  const some = safeUnits(amount) > 0n
  const over = held !== undefined && safeUnits(amount) > safeUnits(held)
  const key = `${from}:${amount}`
  useEffect(() => {
    if (!some || over) return
    let live = true
    const ask = () =>
      klyro.swapQuote(from, to, amount).then(
        (q) => live && setQuote({ for: key, q }),
        (e: Error) => live && setQuote({ for: key, error: e.message }),
      )
    const first = setTimeout(ask, 400)
    const again = setInterval(ask, 20_000)
    return () => {
      live = false
      clearTimeout(first)
      clearInterval(again)
    }
  }, [key, some, over]) // eslint-disable-line react-hooks/exhaustive-deps
  const now = quote?.for === key ? quote : null
  const q = now?.q

  async function go() {
    setBusy(true)
    const out = await review(
      async () => {
        // A fresh price right before signing, so the least you accept is today's.
        const f = await klyro.swapQuote(from, to, amount)
        return { action: { type: 'swap', from, to, amount, minOut: f.minOut, deadline: f.deadline } }
      },
      { done: 'Swapped', after: `Your ${to} is in your balance.` },
    )
    setBusy(false)
    if (out.kind !== 'cancelled') setTyped('')
  }
  return (
    <Screen
      title="Swap"
      footer={
        <Button disabled={!q || over || !some} busy={busy} onPress={() => void go()}>
          Review swap
        </Button>
      }
    >
      <Card style={{ alignItems: 'stretch' }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <TokenLogo symbol={from} size={32} />
          <Txt bold style={{ flex: 1 }}>
            You pay {from}
          </Txt>
          {held !== undefined ? (
            <Txt size="small" tone="dim" tabular>
              You have {token(held, from)}
            </Txt>
          ) : null}
        </View>
        <AmountField value={typed} onChange={setTyped} naira={false} symbol={from} onMax={held ? () => setTyped(maxSpend(held, from).replace(/^0$/, '')) : undefined} bad={over ? `You have ${token(held!, from)}.` : null} />
      </Card>
      <View style={{ alignItems: 'center', marginVertical: -6 }}>
        <IconButton
          icon={ArrowDownUp}
          label={`Pay with ${to} instead`}
          onPress={() => {
            setFrom(to)
            setTyped('')
          }}
        />
      </View>
      <Card>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <TokenLogo symbol={to} size={32} />
          <Txt bold style={{ flex: 1 }}>
            You get {to}
          </Txt>
        </View>
        {some && !over && !now ? (
          <Skeleton h={34} w="60%" />
        ) : (
          <Txt size="h1" tabular tone={q ? 'fg' : 'faint'}>
            {q ? `≈ ${num(Number(q.amountOut), to === 'USDC' ? 2 : 4)}` : '0'}
          </Txt>
        )}
        {q ? (
          <>
            <Fact name="At least">{`${exact(q.minOut)} ${to}`}</Fact>
            <Fact name="Klyro fee">{`${exact(q.fee)} ${from} (${num(q.feeBps / 100)}%)`}</Fact>
          </>
        ) : null}
      </Card>
      {now?.error ? <Notice level="warn">{now.error}</Notice> : null}
    </Screen>
  )
}

/** Home: what you have, the things people do most, and the latest payments. */
import { router, type Href } from 'expo-router'
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Eye, EyeOff, Landmark, Plus, Receipt, ScanLine, type LucideIcon } from 'lucide-react-native'
import { useState } from 'react'
import { Linking, View } from 'react-native'
import { TokenLogo } from '@/components/logos'
import { PaymentRow } from '@/components/PaymentRow'
import { toast } from '@/components/Toast'
import { Button, Card, IconButton, Notice, Press, Row, Screen, Skeleton, Txt } from '@/components/ui'
import { ensureSignedIn } from '@/lib/account'
import { WEB_URL } from '@/lib/config'
import { ngn, token, usd } from '@/lib/format'
import { useHistory } from '@/lib/history'
import { addUp, useBalance, useElsewhere, useWorth } from '@/lib/money'
import { Cancelled } from '@/lib/passkey'
import { setPrefs, usePrefs } from '@/lib/prefs'
import { useSession } from '@/lib/session'
import { useTheme } from '@/lib/theme'

const DO: { label: string; icon: LucideIcon; to: Href }[] = [
  { label: 'Send', icon: ArrowUpRight, to: '/send' },
  { label: 'Receive', icon: ArrowDownLeft, to: '/receive' },
  { label: 'Cash out', icon: Landmark, to: '/cashout' },
  { label: 'Buy', icon: Plus, to: '/buy' },
  { label: 'Bills', icon: Receipt, to: '/bills' },
  { label: 'Swap', icon: ArrowLeftRight, to: '/swap' },
]

export default function Home() {
  const t = useTheme()
  const s = useSession()
  const { hideBalance } = usePrefs()
  const state = useBalance()
  const far = useElsewhere()
  const history = useHistory()
  const [pulling, setPulling] = useState(false)
  const here = state.data ? addUp([state.data.balances]) : undefined
  const mine = useWorth(here)
  const away = useWorth(far.data?.held)
  const total = mine && { usd: mine.usd + (away?.usd ?? 0), ngn: mine.ngn === null ? null : mine.ngn + (away?.ngn ?? 0) }
  const unpriced = [...(mine?.unpriced ?? []), ...(away?.unpriced ?? [])]
  const hide = (x: string) => (hideBalance ? '••••' : x)

  const refresh = async () => {
    setPulling(true)
    await Promise.all([state.reload(), far.reload(), history.reload()])
    setPulling(false)
  }
  const signInAgain = () =>
    ensureSignedIn().catch((e: Error) => {
      if (!(e instanceof Cancelled)) toast('Not signed in', e.message, true)
    })

  return (
    <Screen title="Klyro" back={false} right={<IconButton icon={ScanLine} label="Scan a code" onPress={() => router.push('/scan')} />} onRefresh={() => void refresh()} refreshing={pulling}>
      <Card style={{ gap: 6, paddingVertical: 24 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Txt size="small" tone="dim">
            Your money
          </Txt>
          <Press onPress={() => setPrefs({ hideBalance: !hideBalance })} accessibilityLabel={hideBalance ? 'Show balance' : 'Hide balance'} hitSlop={14}>
            {hideBalance ? <EyeOff size={20} color={t.dim} /> : <Eye size={20} color={t.dim} />}
          </Press>
        </View>
        {total ? (
          <>
            <Txt size="hero" tabular adjustsFontSizeToFit numberOfLines={1}>
              {hide(total.ngn === null ? usd(total.usd) : ngn(total.ngn))}
            </Txt>
            {total.ngn !== null ? (
              <Txt tone="dim" tabular>
                {hide(usd(total.usd))}
              </Txt>
            ) : null}
          </>
        ) : state.error ? (
          <Notice level="warn">{state.error.message}</Notice>
        ) : (
          <View style={{ gap: 10, paddingVertical: 6 }}>
            <Skeleton h={38} w="70%" />
            <Skeleton h={18} w="35%" />
          </View>
        )}
        {unpriced.length ? (
          <Txt size="tiny" tone="dim">
            Not counted, no price right now: {unpriced.join(', ')}
          </Txt>
        ) : null}
        {far.data && !far.data.complete ? (
          <Txt size="tiny" tone="dim">
            Some networks did not answer, so you may have more.
          </Txt>
        ) : null}
      </Card>

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 14 }}>
        {DO.map(({ label, icon: Icon, to }, i) => (
          <Press key={label} onPress={() => router.push(to)} style={{ width: '33.33%', alignItems: 'center', gap: 7, paddingVertical: 4 }}>
            <View style={{ width: 58, height: 58, borderRadius: 29, alignItems: 'center', justifyContent: 'center', backgroundColor: i === 0 ? t.accent : t.raise }}>
              <Icon size={24} color={i === 0 ? t.onAccent : t.fg} />
            </View>
            <Txt size="small" bold>
              {label}
            </Txt>
          </Press>
        ))}
      </View>

      {state.data?.lock ? (
        <Press onPress={() => router.push('/security')}>
          <Notice level="warn" title="Your account is locked">
            No money can leave until you unlock it. Tap to open Security.
          </Notice>
        </Press>
      ) : null}
      {s && !s.token ? (
        <Card>
          <Txt bold>See everything</Txt>
          <Txt size="small" tone="dim">
            Confirm it’s you to show your history and your coins on other networks.
          </Txt>
          <Button kind="quiet" onPress={() => void signInAgain()}>
            Confirm it’s me
          </Button>
        </Card>
      ) : null}

      <Card pad={false}>
        {(mine?.rows ?? []).map((r, i) => (
          <Row key={r.symbol} first={i === 0} left={<TokenLogo symbol={r.symbol} />} title={r.symbol} detail={r.symbol === 'USDC' ? 'Digital dollars' : 'Stellar Lumens'} right={<Amount top={hide(token(r.amount, r.symbol))} under={r.usd === null || !mine?.rate ? '' : hide(ngn(r.usd * mine.rate))} />} />
        ))}
        {!mine ? (
          <View style={{ padding: 18, gap: 16 }}>
            <Skeleton h={40} />
            <Skeleton h={40} />
          </View>
        ) : null}
      </Card>

      {away?.rows.length ? (
        <View style={{ gap: 8 }}>
          <Txt size="h2">On other networks</Txt>
          <Card pad={false}>
            {away.rows.map((r, i) => (
              <Row key={r.symbol} first={i === 0} left={<TokenLogo symbol={r.symbol} />} title={r.symbol} right={<Amount top={hide(token(r.amount, r.symbol))} under={r.usd === null || !away.rate ? '' : hide(ngn(r.usd * away.rate))} />} />
            ))}
            <Row title="Move these in the web app" detail="Same account, same sign-in" tone="accentInk" onPress={() => void Linking.openURL(`${WEB_URL}/app`)} />
          </Card>
        </View>
      ) : null}

      {history.rows?.length ? (
        <View style={{ gap: 8 }}>
          <Txt size="h2">Latest</Txt>
          <Card pad={false}>
            {history.rows.slice(0, 4).map((r, i) => (
              <PaymentRow key={r.id} row={r} first={i === 0} hide={hideBalance} />
            ))}
            <Row title="See all" tone="accentInk" onPress={() => router.navigate('/history')} />
          </Card>
        </View>
      ) : null}
      {state.data && !state.data.lock && mine && mine.usd === 0 && !away?.usd ? (
        <Card>
          <Txt bold>Add your first money</Txt>
          <Txt size="small" tone="dim">
            Buy digital dollars with a bank transfer, or get paid by someone who has them.
          </Txt>
          <Button icon={Plus} onPress={() => router.push('/buy')}>
            Buy with naira
          </Button>
        </Card>
      ) : null}
    </Screen>
  )
}
function Amount({ top, under }: { top: string; under: string }) {
  return (
    <View style={{ alignItems: 'flex-end' }}>
      <Txt bold tabular>
        {top}
      </Txt>
      {under ? (
        <Txt size="small" tone="dim" tabular>
          {under}
        </Txt>
      ) : null}
    </View>
  )
}

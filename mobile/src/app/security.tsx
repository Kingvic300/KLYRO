/** App lock, the emergency lock that stops all money leaving, and the limits the account enforces. */
import { Linking, Switch, View } from 'react-native'
import { TokenLogo } from '@/components/logos'
import { review } from '@/components/Review'
import { Button, Card, Fact, Notice, Row, Screen, Skeleton, Txt } from '@/components/ui'
import { WEB_URL } from '@/lib/config'
import { exact } from '@/lib/format'
import { useBalance } from '@/lib/money'
import { setPrefs, usePrefs } from '@/lib/prefs'
import { useTheme } from '@/lib/theme'

export default function Security() {
  const t = useTheme()
  const { lock } = usePrefs()
  const state = useBalance()
  const locked = !!state.data?.lock
  const limits = Object.entries(state.data?.limits ?? {})
  const act = (type: 'lock' | 'unlock') => void review(async () => ({ action: { type } }), type === 'lock' ? { done: 'Locked', after: 'No money can leave until you unlock it.' } : { done: 'Unlocked', after: 'You can pay again.' }).then(state.reload)
  return (
    <Screen title="Security">
      <Card pad={false}>
        <Row first title="Lock the app" detail="Ask for your fingerprint or face when Klyro opens" right={<Switch accessibilityLabel="Lock the app" value={lock} onValueChange={(v) => setPrefs({ lock: v })} trackColor={{ true: t.accent, false: t.strong }} thumbColor="#fff" />} />
      </Card>
      <Card>
        <Txt size="lead" bold>
          Emergency lock
        </Txt>
        {!state.data ? (
          <Skeleton h={54} r={27} />
        ) : locked ? (
          <>
            <Notice level="warn" title="Your account is locked">
              Every payment out is refused until you unlock it.
            </Notice>
            <Button onPress={() => act('unlock')}>Unlock my account</Button>
          </>
        ) : (
          <>
            <Txt tone="dim">Lost a device, or something looks wrong? This stops every payment out at once, on all your devices. Money can still come in.</Txt>
            <Button kind="danger" onPress={() => act('lock')}>
              Lock my account
            </Button>
          </>
        )}
      </Card>
      <View style={{ gap: 8 }}>
        <Txt size="h2">Spending limits</Txt>
        <Card>
          {limits.length ? (
            limits.map(([asset, l]) => (
              <View key={asset} style={{ gap: 8 }}>
                <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
                  <TokenLogo symbol={asset} size={28} />
                  <Txt bold>{asset}</Txt>
                </View>
                <Fact name="Each payment">{`${exact(l.perTx)} ${asset}`}</Fact>
                <Fact name="Each day">{`${exact(l.daily)} ${asset}`}</Fact>
                <Fact name="Used today">{`${exact(l.spentToday)} ${asset}`}</Fact>
              </View>
            ))
          ) : (
            <Txt tone="dim">{state.data ? 'You have not set any.' : 'Loading…'}</Txt>
          )}
        </Card>
      </View>
      <Card pad={false}>
        <Row first title="Set up recovery" detail="Get back in if you lose this phone. In the web app" tone="accentInk" onPress={() => void Linking.openURL(`${WEB_URL}/app/security/recovery`)} />
        <Row title="Limits, devices and approved people" detail="Change these in the web app" tone="accentInk" onPress={() => void Linking.openURL(`${WEB_URL}/app/security`)} />
      </Card>
    </Screen>
  )
}

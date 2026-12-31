/** Everything else: the other money pages, security, the web app, signing out. */
import Constants from 'expo-constants'
import { router, type Href } from 'expo-router'
import { ArrowDownLeft, ArrowLeftRight, CircleHelp, Globe, Landmark, LogOut, MonitorSmartphone, Plus, Receipt, ShieldCheck, type LucideIcon } from 'lucide-react-native'
import { Alert, Linking, View } from 'react-native'
import { Card, Row, Screen, Txt } from '@/components/ui'
import { signOut } from '@/lib/account'
import { WEB_URL } from '@/lib/config'
import { short } from '@/lib/format'
import { klyro } from '@/lib/klyro'
import { resetPrefs } from '@/lib/prefs'
import { useQuery } from '@/lib/query'
import { useSession } from '@/lib/session'
import { useTheme } from '@/lib/theme'

function Icon({ icon: I }: { icon: LucideIcon }) {
  const t = useTheme()
  return (
    <View style={{ width: 40, height: 40, borderRadius: 14, backgroundColor: t.raise, alignItems: 'center', justifyContent: 'center' }}>
      <I size={20} color={t.fg} />
    </View>
  )
}

export default function Menu() {
  const s = useSession()!
  const id = useQuery(`name:${s.address}`, () => klyro.nameOf(s.address), { keep: true })
  const go = (to: Href) => () => router.push(to)
  const web = (path: string) => () => void Linking.openURL(WEB_URL + path)
  const leave = () =>
    Alert.alert('Sign out of this phone?', 'Your money stays in your account. You sign back in with the same fingerprint or face.', [
      { text: 'Stay', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => void signOut().then(resetPrefs) },
    ])
  return (
    <Screen title="Menu" back={false}>
      <Card style={{ gap: 2 }}>
        <Txt size="h2">{id.data?.name ? `${id.data.name}@klyro` : s.label}</Txt>
        <Txt size="small" tone="dim">
          {short(s.address)}
        </Txt>
      </Card>
      <Card pad={false}>
        <Row first left={<Icon icon={ArrowDownLeft} />} title="Receive" detail="Your code, link and deposit address" onPress={go('/receive')} />
        <Row left={<Icon icon={Plus} />} title="Buy with naira" detail="Dollars for a bank transfer" onPress={go('/buy')} />
        <Row left={<Icon icon={Landmark} />} title="Cash out" detail="Naira to any Nigerian bank" onPress={go('/cashout')} />
        <Row left={<Icon icon={Receipt} />} title="Bills" detail="Airtime, data, power and TV" onPress={go('/bills')} />
        <Row left={<Icon icon={ArrowLeftRight} />} title="Swap" detail="USDC and XLM" onPress={go('/swap')} />
      </Card>
      <Card pad={false}>
        <Row first left={<Icon icon={ShieldCheck} />} title="Security" detail="App lock, emergency lock, limits" onPress={go('/security')} />
        <Row left={<Icon icon={MonitorSmartphone} />} title="Sign in a computer" detail="Scan the code it shows" onPress={go('/scan')} />
        <Row left={<Icon icon={Globe} />} title="More in the web app" detail="Other networks, links, schedules, recovery" onPress={web('/app')} />
        <Row left={<Icon icon={CircleHelp} />} title="Help" onPress={web('/app/support')} />
      </Card>
      <Card pad={false}>
        <Row first left={<Icon icon={LogOut} />} title="Sign out" tone="bad" onPress={leave} />
      </Card>
      <Txt size="tiny" tone="faint" center>
        Klyro {Constants.expoConfig?.version ?? ''}
      </Txt>
    </Screen>
  )
}

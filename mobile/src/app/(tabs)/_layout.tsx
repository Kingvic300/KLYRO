/** The four tabs. */
import { Tabs } from 'expo-router'
import { ArrowUpRight, House, Menu, ReceiptText } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { FONT, useTheme } from '@/lib/theme'

const TABS = [
  { name: 'index', title: 'Home', icon: House },
  { name: 'send', title: 'Send', icon: ArrowUpRight },
  { name: 'history', title: 'History', icon: ReceiptText },
  { name: 'menu', title: 'Menu', icon: Menu },
] as const

export default function TabLayout() {
  const t = useTheme()
  const { bottom } = useSafeAreaInsets()
  return (
    <Tabs screenOptions={{ headerShown: false, tabBarActiveTintColor: t.fg, tabBarInactiveTintColor: t.faint, tabBarHideOnKeyboard: true, tabBarStyle: { backgroundColor: t.panel, borderTopColor: t.line, height: 68 + bottom, paddingTop: 6, paddingBottom: bottom + 6 }, tabBarLabelStyle: { fontFamily: FONT.bold, fontSize: 12, lineHeight: 17 } }}>
      {TABS.map(({ name, title, icon: Icon }) => (
        <Tabs.Screen key={name} name={name} options={{ title, tabBarIcon: ({ color, focused }) => <Icon size={23} color={focused ? t.accent : color} strokeWidth={focused ? 2.4 : 2} /> }} />
      ))}
    </Tabs>
  )
}

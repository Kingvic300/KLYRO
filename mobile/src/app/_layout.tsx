/** The start of the app: reads what the phone keeps, plays the opening, asks for the lock, then shows the pages. */
import { AtkinsonHyperlegibleNext_400Regular } from '@expo-google-fonts/atkinson-hyperlegible-next/400Regular'
import { AtkinsonHyperlegibleNext_500Medium } from '@expo-google-fonts/atkinson-hyperlegible-next/500Medium'
import { AtkinsonHyperlegibleNext_600SemiBold } from '@expo-google-fonts/atkinson-hyperlegible-next/600SemiBold'
import { Sora_600SemiBold } from '@expo-google-fonts/sora/600SemiBold'
import { Sora_700Bold } from '@expo-google-fonts/sora/700Bold'
import { useFonts } from 'expo-font'
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router'
import * as SplashScreen from 'expo-splash-screen'
import { StatusBar } from 'expo-status-bar'
import { useEffect, useMemo, useState } from 'react'
import { View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { Intro } from '@/components/Intro'
import { LockGate } from '@/components/LockGate'
import { ReviewHost } from '@/components/Review'
import { ToastHost } from '@/components/Toast'
import { openSession, useSession } from '@/lib/session'
import { loadStorage, read, write } from '@/lib/storage'
import { useTheme } from '@/lib/theme'

void SplashScreen.preventAutoHideAsync().catch(() => {})
SplashScreen.setOptions({ fade: false })
const SEEN = 'klyro.intro'

export default function Root() {
  const [fonts, fontError] = useFonts({ AtkinsonHyperlegibleNext_400Regular, AtkinsonHyperlegibleNext_500Medium, AtkinsonHyperlegibleNext_600SemiBold, Sora_600SemiBold, Sora_700Bold })
  const [opened, setOpened] = useState(false)
  useEffect(() => {
    // Storage that can't be read opens as signed out, rather than never opening.
    loadStorage()
      .catch(() => {})
      .finally(() => {
        openSession()
        setOpened(true)
      })
  }, [])
  if (!opened || (!fonts && !fontError)) return null
  return (
    <SafeAreaProvider>
      <App />
    </SafeAreaProvider>
  )
}

function App() {
  const t = useTheme()
  const signedIn = !!useSession()
  const [intro, setIntro] = useState<'full' | 'short' | null>(() => (read(SEEN) ? 'short' : 'full'))
  const nav = useMemo(() => {
    const base = t.dark ? DarkTheme : DefaultTheme
    return { ...base, colors: { ...base.colors, background: t.ink, card: t.ink, text: t.fg, border: t.line, primary: t.accent } }
  }, [t])
  return (
    <ThemeProvider value={nav}>
      <View style={{ flex: 1, backgroundColor: t.ink }}>
        <LockGate ready={!intro}>
          <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.ink } }}>
            <Stack.Protected guard={signedIn}>
              <Stack.Screen name="(tabs)" />
              <Stack.Screen name="receive" />
              <Stack.Screen name="buy" />
              <Stack.Screen name="cashout" />
              <Stack.Screen name="bills" />
              <Stack.Screen name="swap" />
              <Stack.Screen name="scan" options={{ animation: 'fade' }} />
              <Stack.Screen name="payment" />
              <Stack.Screen name="security" />
              <Stack.Screen name="handoff" />
            </Stack.Protected>
            <Stack.Protected guard={!signedIn}>
              <Stack.Screen name="welcome" options={{ animation: 'fade' }} />
            </Stack.Protected>
          </Stack>
        </LockGate>
        <ReviewHost />
        <ToastHost />
        {intro ? (
          <Intro
            full={intro === 'full'}
            onReady={() => void SplashScreen.hideAsync().catch(() => {})}
            onDone={() => {
              write(SEEN, true)
              setIntro(null)
            }}
          />
        ) : null}
        <StatusBar style={intro || t.dark ? 'light' : 'dark'} />
      </View>
    </ThemeProvider>
  )
}

/** Short messages at the top of the screen. */
import { useEffect, useSyncExternalStore } from 'react'
import { AccessibilityInfo, View } from 'react-native'
import Animated, { FadeInUp, FadeOutUp } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { R, useTheme } from '@/lib/theme'
import { Press, Txt } from './ui'

interface Message {
  id: number
  title: string
  body?: string
  bad?: boolean
}
let now: Message | null = null
const subs = new Set<() => void>()
const set = (m: Message | null) => ((now = m), subs.forEach((f) => f()))
export function toast(title: string, body?: string, bad = false) {
  set({ id: (now?.id ?? 0) + 1, title, body, bad })
  AccessibilityInfo.announceForAccessibility(body ? `${title}. ${body}` : title)
}

export function ToastHost() {
  const m = useSyncExternalStore((f) => (subs.add(f), () => void subs.delete(f)), () => now)
  const t = useTheme()
  const pad = useSafeAreaInsets()
  useEffect(() => {
    if (!m) return
    const timer = setTimeout(() => set(null), m.bad ? 7000 : 4000)
    return () => clearTimeout(timer)
  }, [m])
  if (!m) return null
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', top: pad.top + 8, left: 16, right: 16 }}>
      <Animated.View key={m.id} entering={FadeInUp.duration(220)} exiting={FadeOutUp.duration(160)}>
        <Press onPress={() => set(null)} style={{ backgroundColor: t.fg, borderRadius: R.box, padding: 16, gap: 2 }}>
          <Txt bold style={{ color: t.ink }}>
            {m.title}
          </Txt>
          {m.body ? (
            <Txt size="small" style={{ color: t.ink, opacity: 0.85 }}>
              {m.body}
            </Txt>
          ) : null}
        </Press>
      </Animated.View>
    </View>
  )
}

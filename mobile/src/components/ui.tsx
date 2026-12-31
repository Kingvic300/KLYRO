/** The app's building blocks: text, buttons, fields, cards, rows, notices. */
import * as Haptics from 'expo-haptics'
import { router } from 'expo-router'
import { ArrowLeft, Ban, Info, TriangleAlert, type LucideIcon } from 'lucide-react-native'
import { useEffect, useRef, type ReactNode } from 'react'
import { ActivityIndicator, Animated, KeyboardAvoidingView, Pressable, RefreshControl, ScrollView, Text, TextInput, View, type PressableProps, type StyleProp, type TextInputProps, type TextProps, type TextStyle, type ViewStyle } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { FONT, R, useTheme, type Theme } from '@/lib/theme'

type Tone = 'fg' | 'dim' | 'faint' | 'accentInk' | 'onAccent' | 'mint' | 'warn' | 'bad'
const SIZE = { hero: [42, 48], h1: [28, 34], h2: [20, 26], lead: [17, 24], body: [16, 22], small: [14, 19], tiny: [12.5, 17] } as const

export function Txt({ size = 'body', tone = 'fg', bold, center, tabular, style, ...p }: TextProps & { size?: keyof typeof SIZE; tone?: Tone; bold?: boolean; center?: boolean; tabular?: boolean }) {
  const t = useTheme()
  const display = size === 'hero' || size === 'h1' || size === 'h2'
  const [fontSize, lineHeight] = SIZE[size]
  return (
    <Text
      // Very large text settings still fit, and body text grows as far as the person asked.
      maxFontSizeMultiplier={display ? 1.25 : 1.6}
      {...p}
      style={[{ color: t[tone], fontSize, lineHeight, fontFamily: display ? (size === 'hero' ? FONT.displayBold : FONT.display) : bold ? FONT.bold : FONT.text, letterSpacing: display ? -0.02 * fontSize : 0 }, center && { textAlign: 'center' }, tabular && { fontVariant: ['tabular-nums'] }, style]}
    />
  )
}

/** Lets an address break anywhere. Phones do by themselves; browsers must be told. */
export const BREAK = { wordBreak: 'break-all' } as unknown as TextStyle
export const tap = () => void Haptics.selectionAsync().catch(() => {})
export const buzz = (ok: boolean) => void Haptics.notificationAsync(ok ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Error).catch(() => {})

/** Anything that can be tapped: dims a little while pressed. */
export function Press({ style, disabled, ...p }: Omit<PressableProps, 'style'> & { style?: StyleProp<ViewStyle> }) {
  return <Pressable accessibilityRole="button" disabled={disabled} {...p} style={({ pressed }) => [style, pressed && { opacity: 0.65, transform: [{ scale: 0.985 }] }]} />
}

export function Button({ children, onPress, kind = 'primary', busy, disabled, icon: Icon, style }: { children: string; onPress: () => void; kind?: 'primary' | 'quiet' | 'danger' | 'plain'; busy?: boolean; disabled?: boolean; icon?: LucideIcon; style?: StyleProp<ViewStyle> }) {
  const t = useTheme()
  const off = disabled || busy
  const bg = { primary: t.accent, quiet: t.raise, danger: t.bad, plain: 'transparent' }[kind]
  const color = { primary: t.onAccent, quiet: t.fg, danger: t.dark ? '#1a0505' : '#fff', plain: t.accentInk }[kind]
  return (
    <Press
      onPress={() => {
        tap()
        onPress()
      }}
      disabled={off}
      accessibilityState={{ disabled: !!off, busy: !!busy }}
      style={[{ minHeight: 54, paddingHorizontal: 20, paddingVertical: 12, borderRadius: 999, backgroundColor: bg, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.45 : 1 }, style]}
    >
      {busy ? <ActivityIndicator color={color} /> : Icon ? <Icon size={19} color={color} /> : null}
      <Text maxFontSizeMultiplier={1.4} style={{ color, fontFamily: FONT.bold, fontSize: 17, textAlign: 'center' }}>
        {children}
      </Text>
    </Press>
  )
}

export function IconButton({ icon: Icon, label, onPress, tone = 'fg' }: { icon: LucideIcon; label: string; onPress: () => void; tone?: Tone }) {
  const t = useTheme()
  return (
    <Press onPress={onPress} accessibilityLabel={label} hitSlop={6} style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: t.raise }}>
      <Icon size={20} color={t[tone]} />
    </Press>
  )
}

export function Card({ children, style, pad = true }: { children: ReactNode; style?: StyleProp<ViewStyle>; pad?: boolean }) {
  const t = useTheme()
  return <View style={[{ backgroundColor: t.panel, borderRadius: R.card, borderWidth: 1, borderColor: t.line, overflow: 'hidden' }, pad && { padding: 20, gap: 14 }, style]}>{children}</View>
}

/** One line of a list: something on the left, a title over a detail, something on the right. */
export function Row({ left, title, detail, right, onPress, first, tone }: { left?: ReactNode; title: string; detail?: string; right?: ReactNode; onPress?: () => void; first?: boolean; tone?: Tone }) {
  const t = useTheme()
  const inner = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 64, paddingHorizontal: 18, paddingVertical: 11, borderTopWidth: first ? 0 : 1, borderTopColor: t.line }}>
      {left}
      <View style={{ flex: 1, gap: 1 }}>
        <Txt bold numberOfLines={2} tone={tone}>
          {title}
        </Txt>
        {detail ? (
          <Txt size="small" tone="dim" numberOfLines={2}>
            {detail}
          </Txt>
        ) : null}
      </View>
      {right}
    </View>
  )
  return onPress ? <Press onPress={onPress}>{inner}</Press> : inner
}

/** A name on the left, its value on the right. */
export function Fact({ name, children, strong }: { name: string; children: ReactNode; strong?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 16 }}>
      <Txt size="small" tone="dim" style={{ flexShrink: 0, maxWidth: '45%' }}>
        {name}
      </Txt>
      {typeof children === 'string' ? (
        <Txt size="small" bold={strong} tabular style={{ flex: 1, textAlign: 'right' }}>
          {children}
        </Txt>
      ) : (
        children
      )}
    </View>
  )
}

export function Notice({ level = 'info', title, children }: { level?: 'info' | 'warn' | 'block'; title?: string; children?: ReactNode }) {
  const t = useTheme()
  const c = level === 'block' ? t.bad : level === 'warn' ? t.warn : t.dim
  const Icon = level === 'block' ? Ban : level === 'warn' ? TriangleAlert : Info
  return (
    <View accessibilityRole={level === 'info' ? undefined : 'alert'} style={{ flexDirection: 'row', gap: 11, padding: 14, borderRadius: R.field, backgroundColor: t.raise }}>
      <Icon size={18} color={c} style={{ marginTop: 2 }} />
      <View style={{ flex: 1, gap: 2 }}>
        {title ? (
          <Txt size="small" bold tone={level === 'block' ? 'bad' : level === 'warn' ? 'warn' : 'fg'}>
            {title}
          </Txt>
        ) : null}
        {typeof children === 'string' ? (
          <Txt size="small" tone="dim">
            {children}
          </Txt>
        ) : (
          children
        )}
      </View>
    </View>
  )
}

export function Field({ label, hint, bad, right, style, ...p }: TextInputProps & { label: string; hint?: string | null; bad?: boolean; right?: ReactNode }) {
  const t = useTheme()
  return (
    <View style={{ gap: 7 }}>
      <Txt size="small" bold>
        {label}
      </Txt>
      <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: t.raise, borderRadius: R.field, borderWidth: 1, borderColor: bad ? t.bad : 'transparent', paddingRight: right ? 6 : 0 }}>
        <TextInput accessibilityLabel={label} placeholderTextColor={t.faint} selectionColor={t.accent} maxFontSizeMultiplier={1.4} autoCorrect={false} {...p} style={[{ flex: 1, minHeight: 54, paddingHorizontal: 16, paddingVertical: 12, color: t.fg, fontFamily: FONT.text, fontSize: 17 }, style as StyleProp<TextStyle>]} />
        {right}
      </View>
      {hint ? (
        <Txt size="small" tone={bad ? 'bad' : 'dim'}>
          {hint}
        </Txt>
      ) : null}
    </View>
  )
}

/** A few choices side by side; one is picked. */
export function Segments<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { id: T; label: string }[] }) {
  const t = useTheme()
  return (
    <View accessibilityRole="tablist" style={{ flexDirection: 'row', backgroundColor: t.raise, borderRadius: 999, padding: 4 }}>
      {options.map((o) => {
        const on = o.id === value
        return (
          <Press key={o.id} accessibilityRole="tab" accessibilityState={{ selected: on }} onPress={() => (tap(), onChange(o.id))} style={{ flex: 1, minHeight: 44, borderRadius: 999, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4, backgroundColor: on ? t.panel : 'transparent' }}>
            <Txt size="small" bold tone={on ? 'fg' : 'dim'} numberOfLines={1} maxFontSizeMultiplier={1.2}>
              {o.label}
            </Txt>
          </Press>
        )
      })}
    </View>
  )
}

export function Chip({ children, onPress, on, left }: { children: string; onPress: () => void; on?: boolean; left?: ReactNode }) {
  const t = useTheme()
  return (
    <Press onPress={() => (tap(), onPress())} accessibilityState={{ selected: !!on }} style={{ flexDirection: 'row', gap: 8, alignItems: 'center', minHeight: 44, paddingLeft: left ? 8 : 15, paddingRight: 15, borderRadius: 999, borderWidth: 1, borderColor: on ? t.accent : t.strong, backgroundColor: on ? t.raise : 'transparent' }}>
      {left}
      <Txt size="small" bold numberOfLines={1}>
        {children}
      </Txt>
    </Press>
  )
}

export function Skeleton({ h = 20, w = '100%', r = 10 }: { h?: number; w?: number | `${number}%`; r?: number }) {
  const t = useTheme()
  const o = useRef(new Animated.Value(1)).current
  useEffect(() => {
    const a = Animated.loop(Animated.sequence([Animated.timing(o, { toValue: 0.45, duration: 700, useNativeDriver: true }), Animated.timing(o, { toValue: 1, duration: 700, useNativeDriver: true })]))
    a.start()
    return () => a.stop()
  }, [o])
  return <Animated.View accessibilityLabel="Loading" style={{ height: h, width: w, borderRadius: r, backgroundColor: t.raise, opacity: o }} />
}

export const goBack = () => (router.canGoBack() ? router.back() : router.replace('/'))

/** A page: title, scrolling content, and an optional footer that stays above the keyboard. */
export function Screen({ title, back = true, right, footer, children, onRefresh, refreshing = false }: { title?: string; back?: boolean; right?: ReactNode; footer?: ReactNode; children: ReactNode; onRefresh?: () => void; refreshing?: boolean }) {
  const t = useTheme()
  const pad = useSafeAreaInsets()
  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: t.ink }}>
      <View style={{ paddingTop: pad.top + 8, paddingHorizontal: 20, paddingBottom: 10, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: pad.top + 62 }}>
        {back ? <IconButton icon={ArrowLeft} label="Back" onPress={goBack} /> : null}
        <Txt size={back ? 'h2' : 'h1'} accessibilityRole="header" numberOfLines={1} style={{ flex: 1 }}>
          {title ?? ''}
        </Txt>
        {right}
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: footer ? 20 : pad.bottom + 28, gap: 16, flexGrow: 1 }} refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={t.dim} colors={[t.accent]} /> : undefined}>
        {children}
      </ScrollView>
      {footer ? <View style={{ paddingHorizontal: 20, paddingTop: 12, paddingBottom: Math.max(pad.bottom, 16), gap: 10, borderTopWidth: 1, borderTopColor: t.line, backgroundColor: t.ink }}>{footer}</View> : null}
    </KeyboardAvoidingView>
  )
}
export type { Theme }

/**
 * The opening animation. It starts exactly where the phone's own splash screen ends: Klyro's mark in the middle of a dark screen.
 * First time: coins of every kind spiral into the eye, the eye blinks, a naira coin comes out, and the camera flies through the
 * pupil into the app. Every other time only the blink and the flight. Tap to skip. With "reduce motion" on, it just fades.
 */
import { useEffect, useRef, useState } from 'react'
import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native'
import Animated, { Easing, interpolate, interpolateColor, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
import Svg, { Circle, Path } from 'react-native-svg'
import * as Haptics from 'expo-haptics'
import { COIN_FLIGHT, introPlan, NAIRA_AT, type Plan, ZOOM } from '@/lib/intro'
import { FONT, useTheme } from '@/lib/theme'
import { TOKENS } from './logos'
import { tap } from './ui'

const COINS = ['USDC', 'BTC', 'XLM', 'ETH', 'USDT', 'SOL', 'SUI', 'INJ', 'AVAX', 'BNB']
const DARK = '#121110'
const SIZE = 112
/** The mark is drawn on a 32-unit square; the eye's middle is at 16, 12.0 of it. */
const U = SIZE / 32
const EYE = { x: 16 * U, y: 12 * U }
const PUPIL = 2.3 * 0.8 * U
const GOLDEN = 2.399

const clamp = 'clamp' as const

/** How far along its flight a coin is, 0 to 1, and where it is from the eye. It speeds up as it is pulled in. */
function flight(t: number, start: number, i: number, reach: number) {
  'worklet'
  const p = Math.min(1, Math.max(0, (t - start) / COIN_FLIGHT))
  const r = reach * (1 - Math.pow(p, 1.9))
  const a = i * GOLDEN + p * 2.6
  return { p, x: Math.cos(a) * r, y: Math.sin(a) * r }
}

function Coin({ t, plan, i, reach }: { t: SharedValue<number>; plan: Plan; i: number; reach: number }) {
  const style = useAnimatedStyle(() => {
    const { p, x, y } = flight(t.value, plan.coins[i]!, i, reach)
    return { opacity: p < 1 ? Math.min(1, p * 8) : 0, transform: [{ translateX: x }, { translateY: y }, { rotate: `${(1 - p) * (i % 2 ? 220 : -220)}deg` }, { scale: interpolate(p, [0, 0.75, 1], [1.15, 0.9, 0.12]) }] }
  })
  return (
    <Animated.View style={[styles.coin, style]}>
      <Image source={TOKENS[COINS[i]!]!} style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: '#24211e' }} />
    </Animated.View>
  )
}

function Line({ t, from, to, children }: { t: SharedValue<number>; from: number; to: number; children: string }) {
  const style = useAnimatedStyle(() => ({
    opacity: interpolate(t.value, [from, from + 260, to - 180, to], [0, 1, 1, 0], clamp),
    transform: [{ translateY: interpolate(t.value, [from, from + 380], [22, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }) }],
  }))
  return (
    <Animated.View style={[styles.line, style]}>
      <Text allowFontScaling={false} style={styles.words}>
        {children}
      </Text>
    </Animated.View>
  )
}

export function Intro({ full, onReady, onDone }: { full: boolean; onReady: () => void; onDone: () => void }) {
  const theme = useTheme()
  const reduce = useReducedMotion()
  const { width, height } = useWindowDimensions()
  const [plan] = useState(() => introPlan(full, COINS.length))
  const t = useSharedValue(0)
  const timers = useRef<ReturnType<typeof setTimeout>[]>([])
  const done = useRef(false)
  const finish = () => {
    if (done.current) return
    done.current = true
    onDone()
  }
  const play = (from: number) => {
    t.value = from
    t.value = withTiming(plan.end, { duration: plan.end - from, easing: Easing.linear }, (ok) => {
      if (ok) scheduleOnRN(finish)
    })
  }
  useEffect(() => {
    const list = timers.current
    if (reduce) {
      t.value = plan.end - 160
      play(plan.end - 160)
    } else {
      play(0)
      // A light tick as each coin goes in, and one stronger as the naira comes out.
      if (full) {
        for (const c of plan.coins) list.push(setTimeout(tap, c + COIN_FLIGHT))
        list.push(setTimeout(() => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {}), NAIRA_AT))
      }
    }
    // Whatever happens to the animation, the app must open.
    list.push(setTimeout(finish, plan.end + 1500))
    return () => list.forEach(clearTimeout)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const skip = () => {
    if (t.value >= plan.zoomAt) return
    timers.current.splice(0).forEach(clearTimeout)
    timers.current.push(setTimeout(finish, ZOOM + 1500))
    play(plan.zoomAt)
  }

  // Just past the sides of the screen, so the coins are in sight for nearly the whole flight.
  const reach = width / 2 + 110
  // Large enough for the pupil to cover the whole screen from the middle of the eye.
  const big = (Math.hypot(width, height) / 2 + 60) / PUPIL
  const { zoomAt, end, coins } = plan

  const screen = useAnimatedStyle(() => ({ opacity: interpolate(t.value, [end - 150, end], [1, 0], clamp) }))
  const mark = useAnimatedStyle(() => {
    // Each coin swallowed gives a small bump.
    let bump = 0
    for (const c of coins) {
      const since = t.value - (c + COIN_FLIGHT - 40)
      if (since > 0 && since < 200) bump = Math.max(bump, Math.sin((since / 200) * Math.PI))
    }
    const gulp = interpolate(t.value, [NAIRA_AT - 190, NAIRA_AT - 60, NAIRA_AT + 90, NAIRA_AT + 260], full ? [0, -0.1, 0.12, 0] : [0, 0, 0, 0], clamp)
    const z = Math.min(1, Math.max(0, (t.value - zoomAt) / (end - zoomAt - 130)))
    const scale = (1 + bump * 0.05 + gulp) * Math.pow(big, z * z)
    return { transform: [{ scale }] }
  })
  const lid = useAnimatedStyle(() => {
    const blink = (at: number) => {
      'worklet'
      return interpolate(t.value, [at, at + 90, at + 210], [1, 0.06, 1], clamp)
    }
    return { transform: [{ scaleY: full ? blink(130) * blink(NAIRA_AT - 170) : blink(60) }] }
  })
  const pupil = useAnimatedStyle(() => {
    // The eye follows the coins that are on their way.
    let x = 0
    let y = 0
    let w = 0.0001
    for (let i = 0; i < coins.length; i++) {
      const f = flight(t.value, coins[i]!, i, 1)
      const k = f.p * (1 - f.p)
      const d = Math.hypot(f.x, f.y) || 1
      x += (f.x / d) * k
      y += (f.y / d) * k
      w += k
    }
    const pull = Math.min(1, w * 8)
    return { transform: [{ translateX: (x / w) * 1.5 * U * pull }, { translateY: (y / w) * 0.6 * U * pull }], backgroundColor: interpolateColor(t.value, [zoomAt, end - 150], ['#111114', theme.ink]) }
  })
  const naira = useAnimatedStyle(() => {
    const p = interpolate(t.value, [NAIRA_AT, NAIRA_AT + 520], [0, 1], clamp)
    const out = 1 - Math.pow(1 - p, 3)
    const leave = interpolate(t.value, [zoomAt - 60, zoomAt + 140], [1, 0], clamp)
    return { opacity: p > 0 ? leave : 0, transform: [{ translateY: -132 * out - Math.sin(p * Math.PI) * 34 }, { scaleX: Math.cos(p * Math.PI * 4) * 0.98 + 0.02 }, { scale: 0.1 + 0.9 * out }] }
  })

  return (
    <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: DARK }, screen]} onLayout={onReady}>
      <Pressable accessibilityLabel="Klyro. Get paid in any coin. Spend it in naira. Tap to skip." style={StyleSheet.absoluteFill} onPress={skip}>
        <View style={styles.middle} pointerEvents="none">
          <View style={{ width: SIZE, height: SIZE }}>
            {/* Behind the mark until it is out, so it seems to come from inside. */}
            <Animated.View style={[{ width: SIZE, height: SIZE, transformOrigin: [EYE.x, EYE.y, 0] }, mark]}>
              <View style={{ ...StyleSheet.absoluteFill, borderRadius: SIZE / 4, backgroundColor: '#ff5b2e' }} />
              <Svg width={SIZE} height={SIZE} viewBox="0 0 32 32" style={StyleSheet.absoluteFill}>
                <Circle cx={16} cy={12} r={8} fill="#141416" />
                <Path d="M12.48 18 10.96 24.48A1.52 1.52 0 0 0 12.44 26.4h7.12a1.52 1.52 0 0 0 1.48-1.92L19.52 18Z" fill="#141416" />
              </Svg>
              <Animated.View style={[StyleSheet.absoluteFill, { transformOrigin: [EYE.x, EYE.y, 0] }, lid]}>
                <Svg width={SIZE} height={SIZE} viewBox="0 0 32 32">
                  <Path d="M10.72 12C13.6 8.48 18.4 8.48 21.28 12 18.4 15.52 13.6 15.52 10.72 12Z" fill="#ff5b2e" />
                </Svg>
                <Animated.View style={[{ position: 'absolute', left: EYE.x - PUPIL, top: EYE.y - PUPIL, width: PUPIL * 2, height: PUPIL * 2, borderRadius: PUPIL }, pupil]} />
              </Animated.View>
            </Animated.View>
            {full && !reduce ? (
              <>
                {COINS.map((c, i) => (
                  <Coin key={c} t={t} plan={plan} i={i} reach={reach} />
                ))}
                <Animated.View style={[styles.coin, styles.naira, naira]}>
                  <Text allowFontScaling={false} style={styles.nairaSign}>
                    ₦
                  </Text>
                </Animated.View>
              </>
            ) : null}
          </View>
          {full && !reduce ? (
            <View style={styles.lines}>
              <Line t={t} from={420} to={NAIRA_AT - 120}>
                Get paid in any coin.
              </Line>
              <Line t={t} from={NAIRA_AT + 80} to={zoomAt + 120}>
                Spend it in naira.
              </Line>
            </View>
          ) : null}
        </View>
      </Pressable>
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  middle: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  coin: { position: 'absolute', left: EYE.x - 26, top: EYE.y - 26, width: 52, height: 52 },
  naira: { left: EYE.x - 34, top: EYE.y - 34, width: 68, height: 68, borderRadius: 34, backgroundColor: '#34e0a1', alignItems: 'center', justifyContent: 'center', borderWidth: 4, borderColor: '#0b8f63' },
  nairaSign: { fontFamily: FONT.displayBold, fontSize: 32, lineHeight: 40, color: '#06291d' },
  lines: { position: 'absolute', top: '50%', marginTop: SIZE / 2 + 44, left: 0, right: 0, height: 40 },
  line: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  words: { color: '#f6f3ee', fontFamily: FONT.display, fontSize: 25, lineHeight: 34, letterSpacing: -0.4 },
})

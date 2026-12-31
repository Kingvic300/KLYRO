/** Asks for a fingerprint or face when Klyro is opened, and again after a minute away. The phone's own check: nothing is signed. */
import * as LocalAuthentication from 'expo-local-authentication'
import { Lock } from 'lucide-react-native'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AppState, StyleSheet, View } from 'react-native'
import { usePrefs } from '@/lib/prefs'
import { useSession } from '@/lib/session'
import { signOut } from '@/lib/account'
import { useTheme } from '@/lib/theme'
import { Button, Txt } from './ui'

const AWAY_MS = 60_000
/** True when the phone has no lock of its own: there is nothing to ask. */
async function passed() {
  if ((await LocalAuthentication.getEnrolledLevelAsync()) === LocalAuthentication.SecurityLevel.NONE) return true
  return (await LocalAuthentication.authenticateAsync({ promptMessage: 'Open Klyro', cancelLabel: 'Cancel' })).success
}

export function LockGate({ ready, children }: { ready: boolean; children: ReactNode }) {
  const t = useTheme()
  const { lock } = usePrefs()
  const signedIn = !!useSession()
  // Someone who just signed in has only now shown who they are.
  const [open, setOpen] = useState(!signedIn || !lock)
  const asking = useRef(false)
  const left = useRef(0)
  const unlock = useCallback(async () => {
    if (asking.current) return
    asking.current = true
    try {
      if (await passed()) setOpen(true)
    } catch {
      /* The button is there to try again. */
    } finally {
      asking.current = false
    }
  }, [])
  useEffect(() => {
    if (!signedIn) setOpen(true)
  }, [signedIn])
  useEffect(() => {
    if (ready && !open) void unlock()
  }, [ready, open, unlock])
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'background') left.current = Date.now()
      if (s === 'active' && left.current) {
        if (lock && signedIn && Date.now() - left.current > AWAY_MS) setOpen(false)
        left.current = 0
      }
    })
    return () => sub.remove()
  }, [lock, signedIn])
  return (
    <View style={{ flex: 1 }}>
      {/* Kept underneath, so a half-written payment is still there after unlocking. Hidden from screen readers meanwhile. */}
      <View style={{ flex: 1 }} accessibilityElementsHidden={!open} importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}>
        {children}
      </View>
      {!open ? (
        <View style={{ ...StyleSheet.absoluteFill, backgroundColor: t.ink, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 16 }}>
          <Lock size={40} color={t.fg} strokeWidth={1.6} />
          <Txt size="h2">Klyro is locked</Txt>
          <View style={{ alignSelf: 'stretch', gap: 8, marginTop: 12 }}>
            <Button onPress={() => void unlock()}>Unlock</Button>
            <Button kind="plain" onPress={() => void signOut()}>
              Sign out
            </Button>
          </View>
        </View>
      ) : null}
    </View>
  )
}

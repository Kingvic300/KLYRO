/** Before signing in: make an account, or open the one you have. */
import { useState } from 'react'
import { Image, View } from 'react-native'
import Animated, { FadeInDown } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Button, Field, Notice, Txt } from '@/components/ui'
import { Sheet } from '@/components/Sheet'
import { TokenLogo } from '@/components/logos'
import { createAccount, signIn } from '@/lib/account'
import { Cancelled, passkeysSupported } from '@/lib/passkey'

const COINS = ['USDC', 'USDT', 'BTC', 'ETH', 'SOL', 'XLM', 'SUI']

export default function Welcome() {
  const pad = useSafeAreaInsets()
  const [busy, setBusy] = useState<'new' | 'old' | null>(null)
  const [error, setError] = useState('')
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const supported = passkeysSupported()

  async function go(kind: 'new' | 'old', f: () => Promise<void>) {
    setBusy(kind)
    setError('')
    try {
      await f()
    } catch (e) {
      if (!(e instanceof Cancelled)) setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }
  return (
    <View style={{ flex: 1, paddingTop: pad.top + 28, paddingBottom: Math.max(pad.bottom, 20), paddingHorizontal: 24, justifyContent: 'space-between' }}>
      <Image source={require('../../assets/splash-icon.png')} accessibilityLabel="Klyro" style={{ width: 52, height: 52 }} />
      <View style={{ gap: 18 }}>
        <Animated.View entering={FadeInDown.duration(420)} style={{ flexDirection: 'row' }}>
          {COINS.map((c, i) => (
            <View key={c} style={{ marginLeft: i ? -9 : 0 }}>
              <TokenLogo symbol={c} size={38} />
            </View>
          ))}
        </Animated.View>
        <Animated.View entering={FadeInDown.delay(80).duration(420)}>
          <Txt size="hero" accessibilityRole="header">
            Get paid in any coin. Spend it in naira.
          </Txt>
        </Animated.View>
        <Animated.View entering={FadeInDown.delay(160).duration(420)}>
          <Txt size="lead" tone="dim">
            Send money, pay bills and cash out to a Nigerian bank from one place.
          </Txt>
        </Animated.View>
      </View>
      <View style={{ gap: 10 }}>
        {error && !naming ? <Notice level="warn">{error}</Notice> : null}
        {!supported ? <Notice level="warn">Klyro needs a phone with a fingerprint or face lock, on Android 9 or iOS 16 and later.</Notice> : null}
        <Button disabled={!supported} busy={busy === 'new'} onPress={() => (setError(''), setNaming(true))}>
          Create an account
        </Button>
        <Button kind="quiet" disabled={!supported} busy={busy === 'old'} onPress={() => void go('old', signIn)}>
          I already have an account
        </Button>
        <Txt center size="tiny" tone="faint" style={{ marginTop: 4 }}>
          You sign in with your fingerprint or face. Klyro never sees it.
        </Txt>
      </View>

      <Sheet
        open={naming}
        title="Name this account"
        onClose={busy ? undefined : () => setNaming(false)}
        footer={
          <Button busy={busy === 'new'} onPress={() => void go('new', () => createAccount(name.trim().slice(0, 40) || 'My Klyro account'))}>
            Create with fingerprint or face
          </Button>
        }
      >
        <Txt tone="dim">Your phone shows this name when you sign in. Only you see it.</Txt>
        <Field label="Name" placeholder="My Klyro account" value={name} onChangeText={setName} maxLength={40} autoFocus returnKeyType="done" />
        {error ? <Notice level="warn">{error}</Notice> : null}
      </Sheet>
    </View>
  )
}

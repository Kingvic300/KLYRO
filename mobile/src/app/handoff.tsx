/** Signing a computer in with this phone. */
import { useLocalSearchParams } from 'expo-router'
import { MonitorSmartphone } from 'lucide-react-native'
import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { toast } from '@/components/Toast'
import { Button, goBack, Notice, Screen, Skeleton, Txt } from '@/components/ui'
import { confirmItsYou } from '@/lib/account'
import { klyro } from '@/lib/klyro'
import { Cancelled } from '@/lib/passkey'
import { session } from '@/lib/session'
import { useTheme } from '@/lib/theme'

export default function Handoff() {
  const t = useTheme()
  const { id = '' } = useLocalSearchParams<{ id: string }>()
  const [info, setInfo] = useState<{ status: string; device?: string } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    klyro.handoff(id).then(setInfo, (e: Error) => setError(e.message))
  }, [id])
  async function approve() {
    setBusy(true)
    try {
      // Always asked now, whatever was signed earlier: this lets another device in.
      await confirmItsYou()
      const s = session()!
      await klyro.approveHandoff(s.address, id, s.publicKey)
      toast('Computer signed in', 'Payments there still ask for this phone’s fingerprint or face.')
      goBack()
    } catch (e) {
      if (!(e instanceof Cancelled)) setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const open = info?.status === 'pending'
  return (
    <Screen
      title="Sign in a computer"
      footer={
        open ? (
          <>
            <Button busy={busy} onPress={() => void approve()}>
              Yes, sign it in
            </Button>
            <Button kind="plain" onPress={goBack}>
              No, this isn’t me
            </Button>
          </>
        ) : undefined
      }
    >
      <View style={{ alignItems: 'center', gap: 16, paddingVertical: 24 }}>
        <MonitorSmartphone size={56} color={t.fg} strokeWidth={1.5} />
        {info ? (
          <Txt size="h2" center>
            {open ? `Sign in on ${info.device ?? 'a computer'}?` : 'This code has expired. Get a new one on the computer.'}
          </Txt>
        ) : error ? null : (
          <Skeleton h={28} w="70%" />
        )}
      </View>
      {open ? (
        <Notice level="warn" title="Only if you are looking at that computer now">
          It will show your balance, history and settings. Payments still ask for this phone. If someone sent you this code, say no.
        </Notice>
      ) : null}
      {error ? <Notice level="warn">{error}</Notice> : null}
    </Screen>
  )
}

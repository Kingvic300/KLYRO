/** Reads a payment code, or a computer's sign-in code, with the camera. */
import { CameraView, useCameraPermissions } from 'expo-camera'
import { router } from 'expo-router'
import { X } from 'lucide-react-native'
import { useRef, useState } from 'react'
import { Linking, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Button, buzz, goBack, IconButton, Notice, Screen, Txt } from '@/components/ui'
import { readRecipient } from '@/lib/recipient'

export default function Scan() {
  const pad = useSafeAreaInsets()
  const [permission, ask] = useCameraPermissions()
  const [problem, setProblem] = useState('')
  const busy = useRef(false)
  if (!permission) return null
  if (!permission.granted)
    return (
      <Screen title="Scan a code">
        <Txt tone="dim">Klyro needs the camera to read a payment code. Nothing is recorded.</Txt>
        <Button onPress={() => void (permission.canAskAgain ? ask() : Linking.openSettings())}>{permission.canAskAgain ? 'Allow the camera' : 'Open Settings'}</Button>
      </Screen>
    )
  const read = (data: string) => {
    if (busy.current) return
    const r = readRecipient(data.slice(0, 1000))
    if (r.kind === 'problem') return setProblem(r.why)
    busy.current = true
    buzz(true)
    if (r.kind === 'handoff') return router.replace({ pathname: '/handoff', params: { id: r.id } })
    router.dismissTo({ pathname: '/send', params: { to: data, at: String(Date.now()) } })
  }
  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      <CameraView style={{ flex: 1 }} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={(r) => read(r.data)} />
      <View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, alignItems: 'center', justifyContent: 'center' }}>
        <View style={{ width: 250, height: 250, borderRadius: 36, borderWidth: 4, borderColor: '#ff5b2e' }} />
      </View>
      <View style={{ position: 'absolute', top: pad.top + 10, left: 20 }}>
        <IconButton icon={X} label="Close" onPress={goBack} />
      </View>
      <View style={{ position: 'absolute', left: 20, right: 20, bottom: pad.bottom + 28 }}>{problem ? <Notice level="warn">{problem}</Notice> : <Notice>Point at a Klyro code, a Stellar address, or the code on your computer.</Notice>}</View>
    </View>
  )
}

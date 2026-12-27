/** "Tell me when it lands": turns this device's notifications on from a screen where someone is waiting for money. */
import { Busy } from './Spin'
import { useState } from 'react'
import { Bell } from 'lucide-react'
import { enablePush, needsHomeScreen, pushOn, pushSupported } from '../lib/push'
import { toast } from './Toast'
import { Button } from './ui'

export function NotifyMe() {
  const [on, setOn] = useState(pushOn())
  const [busy, setBusy] = useState(false)
  if (on) return <p className="flex items-center gap-2 text-dim"><Bell className="size-4 shrink-0" /> You'll get a notification on this device when it lands.</p>
  if (needsHomeScreen()) return <p className="text-dim">Want a notification when it lands? Add Klyro to your Home Screen, then turn notifications on in Settings.</p>
  if (!pushSupported() || Notification.permission === 'denied') return null
  const go = async () => {
    setBusy(true)
    try {
      await enablePush()
      setOn(true)
    } catch (e) {
      toast.error('Notifications are not on', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Button variant="quiet" className="w-full" disabled={busy} onClick={go}>
      <Bell className="size-4" /> {busy ? <Busy>Turning on…</Busy> : 'Tell me when it lands'}
    </Button>
  )
}

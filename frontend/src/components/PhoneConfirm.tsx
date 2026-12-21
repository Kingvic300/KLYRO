/** Confirms it's you from your phone, on a computer whose passkey is on the phone (see ensureSignedIn). */
import { useEffect, useRef, useState } from 'react'
import { Smartphone } from 'lucide-react'
import { Modal } from './Modal'
import { PhoneHandoff } from './PhoneHandoff'
import { onSignedIn, setPhoneConfirm } from '../lib/stellar'

type Waiting = { resolve: () => void; reject: (e: Error) => void }

export function PhoneConfirmHost() {
  const [open, setOpen] = useState(false)
  const waiting = useRef<Waiting | null>(null)
  useEffect(
    () =>
      setPhoneConfirm(
        () =>
          new Promise<void>((resolve, reject) => {
            waiting.current = { resolve, reject }
            setOpen(true)
          }),
      ),
    [],
  )
  // The phone approved: PhoneHandoff saved the sign-in, which announces itself here.
  useEffect(
    () =>
      onSignedIn(() => {
        waiting.current?.resolve()
        waiting.current = null
        setOpen(false)
      }),
    [],
  )
  if (!open) return null
  const close = () => {
    waiting.current?.reject(new Error('Approval was cancelled.'))
    waiting.current = null
    setOpen(false)
  }
  return (
    <Modal title="Confirm it's you on your phone" sub="Your fingerprint or face is on your phone, so approve from there." icon={<Smartphone className="size-4" />} onClose={close}>
      <div className="p-5">
        <PhoneHandoff compact steps={['Scan the code with your phone camera', 'Open Klyro and confirm with Face ID or your fingerprint', 'Tap Approve on your phone: this computer continues by itself']} />
      </div>
    </Modal>
  )
}

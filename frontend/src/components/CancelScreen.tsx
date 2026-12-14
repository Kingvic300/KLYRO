/** Calling something off: ask first, then say it is cancelled. Every thing that can be cancelled goes through here. */
import { useState, type ReactNode } from 'react'
import { AnimatePresence } from 'motion/react'
import { Ban } from 'lucide-react'
import { Modal } from './Modal'
import { SuccessScreen } from './SuccessScreen'
import { toast } from './Toast'
import { Button } from './ui'

export interface Cancelling {
  /** "Cancel this bill?" */
  title: string
  /** What is being cancelled, shown large on both screens. */
  what: string
  /** What cancelling does. */
  note: ReactNode
  /** Return false when the person backed out of a later step (a passkey review). */
  run: () => Promise<boolean | void>
}

/** Render with `key` per item; `item` null shows nothing. */
export function CancelScreen({ item, onClose }: { item: Cancelling | null; onClose: () => void }) {
  const [step, setStep] = useState<'ask' | 'busy' | 'done'>('ask')
  const close = () => {
    setStep('ask')
    onClose()
  }
  async function confirm() {
    setStep('busy')
    try {
      if ((await item!.run()) === false) return close()
      setStep('done')
    } catch (e) {
      toast.error('Not cancelled', (e as Error).message)
      close()
    }
  }
  if (item && step === 'done') return <SuccessScreen failed verb="Cancelled" big={item.what} onDone={close} />
  return (
    <AnimatePresence>
      {/* Hidden while working, so a passkey review opens on top of nothing. */}
      {item && step === 'ask' && (
        <Modal title={item.title} sub={item.what} icon={<Ban />} onClose={close}>
          <div className="space-y-4 px-6 pt-2 pb-5">
            <p className="text-sm text-dim">{item.note}</p>
            <div className="flex gap-2">
              <Button className="h-12 flex-1" onClick={close}>Keep it</Button>
              <Button variant="danger" className="h-12 flex-1" onClick={confirm}>Yes, cancel</Button>
            </div>
          </div>
        </Modal>
      )}
    </AnimatePresence>
  )
}

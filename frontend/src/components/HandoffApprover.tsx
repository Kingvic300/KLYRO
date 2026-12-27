import { Busy } from './Spin'
import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { Fingerprint, Monitor } from 'lucide-react'
import { Button } from './ui'
import { toast } from './Toast'
import { handoff } from '../lib/stellar'

/**
 * On the phone: the app was opened from a computer's QR code (/app?handoff=…). Once the phone is
 * signed in, ask whether to sign that computer in too, and approve it with the passkey.
 */
export function HandoffApprover() {
  const { search, pathname } = useLocation()
  const nav = useNavigate()
  const id = new URLSearchParams(search).get('handoff')
  const [info, setInfo] = useState<{ device: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const done = () => {
    setInfo(null)
    const p = new URLSearchParams(search)
    p.delete('handoff')
    nav({ pathname, search: p.toString() ? `?${p}` : '' }, { replace: true })
  }

  useEffect(() => {
    if (!id) return
    handoff.info(id).then(
      (r) => {
        if (r.status === 'pending' && r.device) setInfo({ device: r.device })
        else {
          toast.info('That sign-in code expired', 'Show a new code on your computer and scan it again.')
          done()
        }
      },
      () => done(),
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const approve = async () => {
    if (!id) return
    setBusy(true)
    try {
      const r = await handoff.approve(id)
      toast.success('Computer signed in', `${r.device} now shows your wallet. Payments there still ask for this phone's fingerprint or face.`)
      done()
    } catch (e) {
      toast.error('Could not sign the computer in', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AnimatePresence>
      {info && (
        <>
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 scrim" />
          <motion.div
            role="dialog"
            aria-label="Sign in on your computer"
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={{ type: 'spring', stiffness: 320, damping: 34 }}
            className="glass glass-thick fixed! inset-x-0 bottom-0 z-50 mx-auto max-w-md rounded-b-none rounded-t-[28px] p-6 pb-10 sm:bottom-6 sm:rounded-[28px]"
          >
            <span className="grid size-12 place-items-center rounded-2xl bg-acid text-on-acid">
              <Monitor className="size-6" />
            </span>
            <h2 className="mt-4 font-display text-2xl font-semibold tracking-tight">Sign in on {info.device}?</h2>
            <p className="mt-2 text-sm text-dim">
              That browser will show your wallet: balances, activity and settings. It can't move money by itself: every payment still asks for this phone's fingerprint or face. Only approve if you just scanned the code on your own computer.
            </p>
            <div className="mt-6 grid gap-2">
              <Button variant="primary" className="h-12 w-full" disabled={busy} onClick={approve}>
                <Fingerprint className="size-5" /> {busy ? <Busy>Confirm with your fingerprint or face…</Busy> : 'Approve'}
              </Button>
              <Button className="h-12 w-full" disabled={busy} onClick={done}>
                Not me, cancel
              </Button>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  )
}

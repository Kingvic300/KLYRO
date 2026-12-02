import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { ScanLine, X } from 'lucide-react'
import { QrScanner } from './QrScanner'
import { toast } from './Toast'
import { isStellarAddress } from '../lib/stellar'

/**
 * Klyro's own scanner: point it at a computer's QR code to sign that computer in (or approve its
 * payment), or at an address or payment code to pay. Only this site's own links are trusted, so a
 * look-alike domain's code is refused instead of followed.
 */
export function ScanButton({ className }: { className?: string }) {
  const [open, setOpen] = useState(false)
  // Escape closes it; the page behind doesn't scroll while it's open.
  useEffect(() => {
    if (!open) return
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('keydown', k)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', k)
      document.body.style.overflow = prev
    }
  }, [open])
  const nav = useNavigate()
  const handle = useCallback(
    (text: string) => {
      setOpen(false)
      const t = text.trim()
      let url: URL | null = null
      try {
        url = new URL(t)
      } catch {
        /* not a link */
      }
      if (url && (url.protocol === 'http:' || url.protocol === 'https:')) {
        if (url.origin !== location.origin) return toast.error('Not a Klyro code', `This code points to ${url.host}. Klyro only opens its own codes.`)
        const handoff = url.searchParams.get('handoff')
        const approve = url.searchParams.get('approve')
        if (handoff) return nav(`/app?handoff=${encodeURIComponent(handoff)}`)
        if (approve) return nav(`/app?approve=${encodeURIComponent(approve)}`)
        if (/^\/pay\/[\w-]+$/.test(url.pathname)) return nav(url.pathname)
        return nav(url.pathname + url.search)
      }
      if (isStellarAddress(t) || t.startsWith('web+stellar:')) return nav(`/app/pay?to=${encodeURIComponent(t)}`)
      toast.error('Nothing to open', 'That QR code is not a Klyro sign-in, payment or address.')
    },
    [nav],
  )
  return (
    <>
      <button onClick={() => setOpen(true)} className={className} aria-label="Scan a QR code" title="Scan a QR code">
        <ScanLine className="size-[18px]" />
      </button>
      {/* Rendered at the page level: the top bar's blur would otherwise pin the sheet to the bar (Safari). */}
      {createPortal(
      <AnimatePresence>
        {open && (
          <motion.div key="scan" className="fixed inset-0 z-[80] flex items-end justify-center sm:items-center sm:p-6" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <div onClick={() => setOpen(false)} className="absolute inset-0 bg-ink/60 backdrop-blur-sm" />
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="Scan"
              initial={{ y: 40, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 40, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 320, damping: 34 }}
              className="card relative max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-b-none rounded-t-[28px] p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:rounded-[28px] sm:pb-6"
            >
              <div className="mb-3 flex items-center justify-between">
                <h2 className="font-display text-xl font-semibold">Scan</h2>
                <button onClick={() => setOpen(false)} className="grid size-9 place-items-center rounded-full bg-raise" aria-label="Close">
                  <X className="size-4" />
                </button>
              </div>
              <QrScanner auto onResult={handle} />
              <p className="mt-3 text-xs text-dim">Scan the code on your computer to sign it in or approve its payment, or scan an address or payment code to pay.</p>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>,
      document.body,
      )}
    </>
  )
}

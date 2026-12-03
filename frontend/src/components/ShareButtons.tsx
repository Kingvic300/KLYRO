import { useState } from 'react'
import { Check, Copy, MessageCircle, Share2 } from 'lucide-react'
import { Button } from './ui'

/** WhatsApp first (how most people share in Nigeria), then copy, then the system share sheet. */
export function ShareButtons({ url, text }: { url: string; text: string }) {
  const [copied, setCopied] = useState(false)
  const canShare = typeof navigator !== 'undefined' && !!navigator.share
  return (
    <div className="flex flex-wrap gap-2">
      <a href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer" className="flex h-10 items-center gap-2 rounded-full bg-[#25D366] px-4 text-sm font-medium text-white hover:opacity-90">
        <MessageCircle className="size-4" /> Send on WhatsApp
      </a>
      <Button
        onClick={async () => {
          await navigator.clipboard.writeText(url)
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        }}
      >
        {copied ? <Check className="size-4 text-mint" /> : <Copy className="size-4" />} {copied ? 'Copied' : 'Copy link'}
      </Button>
      {canShare && (
        <Button variant="quiet" onClick={() => navigator.share({ text, url }).catch(() => {})}>
          <Share2 className="size-4" /> More
        </Button>
      )}
    </div>
  )
}

/**
 * The first send from this device to a chain: before it, one more look at the network and the address, because a
 * wrong network can't be undone. Remembered per device once a send there has gone out.
 */
import { TriangleAlert } from 'lucide-react'
import { Button } from './ui'

const KEY = 'klyro.sentToChains'
const read = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]')
  } catch {
    return []
  }
}
export const sentTo = (chain: string) => read().includes(chain.toLowerCase())
export function markSentTo(chain: string) {
  try {
    localStorage.setItem(KEY, JSON.stringify([...new Set([...read(), chain.toLowerCase()])]))
  } catch {
    /* storage blocked: asked again next time, which is safe */
  }
}

/** Shown in place of the send button the first time; `onYes` goes ahead. */
export function FirstChainCheck({ chain, address, onYes, onNo }: { chain: string; address: string; onYes: () => void; onNo: () => void }) {
  return (
    <div role="alert" className="space-y-3 rounded-2xl border border-warn/40 bg-warn/10 p-4 text-sm">
      <p className="flex items-center gap-2 font-medium text-warn">
        <TriangleAlert className="size-4 shrink-0" /> Your first send to {chain}
      </p>
      <p className="text-dim">
        Check that <span className="font-mono text-xs break-all text-fg">{address}</span> is an address on <b className="text-fg">{chain}</b>, in a wallet you or they control. Money sent to the wrong network can't be brought back.
      </p>
      <div className="flex gap-2">
        <Button variant="quiet" onClick={onNo}>
          Go back
        </Button>
        <Button variant="primary" className="flex-1" onClick={onYes}>
          Yes, it's a {chain} address
        </Button>
      </div>
    </div>
  )
}

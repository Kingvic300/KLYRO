/** Every address of this wallet in one list, one per network, each copied with a tap. On Receive. */
import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { useMyGnoAddress } from '../lib/gnoLite'
import { short } from '../lib/stellar'
import { ProtectFirst } from './ProtectFirst'
import { NetworkLogo } from './TokenLogo'
import { toast } from './Toast'
import { Panel, cx } from './ui'

export interface MyAddress {
  network: string
  address: string
  /** The coins it takes, and anything to know before sharing it. */
  takes: string
}

export function MyAddresses({ list }: { list: MyAddress[] }) {
  const gno = useMyGnoAddress()
  const [copied, setCopied] = useState('')
  const [ask, setAsk] = useState<'Bitcoin' | 'Solana' | 'Gno' | null>(null)
  const all = [...list, ...(gno ? [{ network: 'Gno', address: gno, takes: 'GNOT' }] : [])]
  const copy = (a: MyAddress) =>
    navigator.clipboard.writeText(a.address).then(
      () => {
        setCopied(a.network)
        if (a.network === 'Bitcoin' || a.network === 'Solana' || a.network === 'Gno') setAsk(a.network)
        setTimeout(() => setCopied((c) => (c === a.network ? '' : c)), 1500)
        toast.success(`${a.network} address copied`, `Send only ${a.takes} on ${a.network} to it.`)
      },
      () => toast.error('Could not copy', 'Your browser blocked clipboard access.'),
    )
  return (
    <Panel label="My addresses">
      {ask && <ProtectFirst network={ask} />}
      <ul className="divide-y divide-line" aria-label="My addresses">
        {all.map((a) => (
          <li key={a.network}>
            <button type="button" aria-label={`Copy ${a.network} address`} onClick={() => copy(a)} className="flex w-full items-center gap-3 px-5 py-3 text-left hover:bg-raise/60">
              <NetworkLogo network={a.network} className="size-8 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{a.network}</span>
                <span className="block truncate text-xs text-dim">
                  <span className="font-mono">{short(a.address)}</span>, {a.takes}
                </span>
              </span>
              <span className={cx('flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium', copied === a.network ? 'border-mint text-mint' : 'border-line-strong')}>
                {copied === a.network ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied === a.network ? 'Copied' : 'Copy'}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <p className="border-t border-line px-5 py-3 text-xs leading-relaxed text-dim">Send each coin on its own network, or it is lost. Sending from an exchange on Stellar? Use the address with a memo, below.</p>
    </Panel>
  )
}

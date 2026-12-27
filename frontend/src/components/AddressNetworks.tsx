/**
 * Says which network a typed or pasted address belongs to, as soon as it is whole. When several networks share its shape,
 * the ones where it already holds money are marked, and tapping one sends there. A mistyped address is caught here.
 */
import { AlertTriangle, Check } from 'lucide-react'
import { useEffect, useState } from 'react'
import { identify, NETWORK_NAME, usedOn } from '../lib/identify'
import { market } from '../lib/stellar'
import { NetworkLogo } from './TokenLogo'

/** Offered for an 0x address. The rest can be picked on the next screen. */
const COMMON = ['base', 'monad', 'ethereum', 'arbitrum', 'optimism', 'polygon', 'avalanche', 'bsc']

/** The networks of `text` where it holds money, looked up once it has stopped changing. Null while looking. */
export function useUsedOn(text: string, chains: string[]) {
  const key = chains.length > 1 ? `${text.trim()}|${chains.join()}` : ''
  const [found, setFound] = useState<{ key: string; used: string[]; sure: boolean } | null>(null)
  useEffect(() => {
    if (!key) return
    let live = true
    const t = setTimeout(() => usedOn(text, chains, market.balances).then((r) => live && setFound({ key, ...r })), 300)
    return () => {
      live = false
      clearTimeout(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return found?.key === key ? found : null
}

export function AddressNetworks({ text, onPick }: { text: string; onPick: (chain: string) => void }) {
  const id = identify(text)
  const evm = !!id?.chains.includes('base')
  const chains = id ? (evm ? COMMON : id.chains) : []
  const found = useUsedOn(text, chains)
  if (!id) return null
  if (id.typo)
    return (
      <p role="alert" className="flex gap-2 rounded-xl border border-warn/40 bg-warn/10 px-3.5 py-3 text-sm text-warn">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {id.typo}
      </p>
    )
  if (chains.length === 1) {
    const name = NETWORK_NAME[chains[0]!]!
    return (
      <p className="flex items-center gap-2.5 text-sm" role="status">
        <NetworkLogo network={name} className="size-6" /> <span><span className="font-medium">{name}</span> address</span>
      </p>
    )
  }
  const used = found?.used ?? []
  const names = used.map((c) => NETWORK_NAME[c]).join(', ')
  return (
    <div className="space-y-2.5">
      <p className="text-sm text-dim" role="status">
        {!found ? 'Checking which network this address uses…' : used.length ? `It holds money on ${names}.` : evm ? 'This address is the same on all of these networks.' : `It could be on ${chains.map((c) => NETWORK_NAME[c]).join(' or ')}. Ask the person which one: money sent on the wrong network is lost.`}
      </p>
      <div className="flex flex-wrap gap-2">
        {[...used, ...chains.filter((c) => !used.includes(c))].map((c) => (
          <button key={c} type="button" onClick={() => onPick(c)} className="flex min-h-10 items-center gap-2 rounded-full border border-line py-1.5 pr-3.5 pl-2 text-sm hover:border-line-strong">
            <NetworkLogo network={NETWORK_NAME[c]!} className="size-6" /> {NETWORK_NAME[c]}
            {used.includes(c) && <Check className="size-3.5 text-mint" aria-label="Holds money here" />}
          </button>
        ))}
      </div>
    </div>
  )
}

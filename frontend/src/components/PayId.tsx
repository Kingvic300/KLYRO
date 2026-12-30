/** Paying a Klyro ID from Send: a word when the ID is not what it was, and the networks its owner takes money on. */
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AlertTriangle } from 'lucide-react'
import { fullId, ids, type IdCard } from '../lib/ids'
import { myAddress } from '../lib/stellar'
import type { Payee } from '../pages/app/CrossChain'
import { Spin } from './Spin'
import { NetworkLogo } from './TokenLogo'
import { cx } from './ui'

export function IdNotice({ paid }: { paid: { name: string; was?: string; moved: boolean } }) {
  if (paid.moved)
    return (
      <p role="alert" className="flex gap-2 rounded-xl border border-warn/40 bg-warn/10 px-3.5 py-3 text-sm text-warn">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {fullId(paid.name)} belongs to a different wallet than the last time you paid it. Ask the person before you send.
      </p>
    )
  if (paid.was) return <p className="text-sm text-dim">{fullId(paid.was)} is now {fullId(paid.name)}. It is the same wallet.</p>
  return null
}

/** The bridge calls two networks by other names than an ID does. */
const SEND_CHAIN: Record<string, string> = { bitcoin: 'btc', solana: 'sol' }

/** Stellar is this screen. Any other network is looked up with the server when picked, then paid from the cross-chain screen. */
export function IdNetworks({ name, wallet, onPick }: { name: string; wallet: string; onPick: (x: { to: string; chain: string; payee: Payee }) => void }) {
  const nav = useNavigate()
  const [card, setCard] = useState<IdCard | null>(null)
  const [busy, setBusy] = useState('')
  const [problem, setProblem] = useState('')
  useEffect(() => {
    let live = true
    setCard(null)
    // Without it the Stellar payment on this screen still works.
    ids.card(name).then((c) => live && c.address === wallet && setCard(c), () => {})
    return () => {
      live = false
    }
  }, [name, wallet])
  if (!card || card.networks.length < 2) return null
  async function pick(id: string) {
    setProblem('')
    setBusy(id)
    try {
      const r = await ids.resolve(myAddress()!, name, id)
      // GNOT leaves from the Gno wallet.
      if (id === 'gno') return void nav(`/app/gno?to=${r.address}`)
      onPick({ to: r.address, chain: SEND_CHAIN[id] ?? id, payee: { id: r.id, name: r.name, wallet, networkId: id, network: r.networkName, assets: r.assets, tokens: r.tokens } })
    } catch (e) {
      setProblem((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  return (
    <div>
      <p className="micro mb-2">Network</p>
      <div className="flex flex-wrap gap-2">
        {card.networks.map((n) => {
          const here = n.id === 'stellar'
          return (
            <button
              key={n.id}
              type="button"
              aria-pressed={here}
              disabled={!!busy}
              onClick={() => !here && pick(n.id)}
              className={cx('flex items-center gap-2 rounded-full border py-1 pr-3 pl-1 text-sm transition-colors disabled:opacity-60', here ? 'border-fg bg-raise font-medium' : 'border-line hover:border-line-strong')}
            >
              {busy === n.id ? <Spin className="size-6" /> : <NetworkLogo network={n.name} className="size-6" />}
              {n.name}
            </button>
          )
        })}
      </div>
      <p className="mt-2 text-xs text-dim">Stellar is direct and cheapest. Pick another only if they want the money there.</p>
      {problem && <p role="alert" className="mt-2 text-sm text-warn">{problem}</p>}
    </div>
  )
}

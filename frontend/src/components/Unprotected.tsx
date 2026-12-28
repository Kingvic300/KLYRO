/**
 * On Home: how much money would be lost with every device, and on which networks, with one button to protect it. Shown
 * only when there is enough to matter, and never beside the card that asks for Klyro as a guardian.
 */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ShieldAlert, X } from 'lucide-react'
import { coverage } from '../lib/coverage'
import { ngnWhole } from '../lib/format'
import { unprotected } from '../lib/unprotected'
import { useWorth } from '../lib/worth'
import { Money } from './Privacy'
import { usePrivate } from './StellarGate'
import { NetworkLogo } from './TokenLogo'
import { Panel } from './ui'

/** In naira. Less than this is not worth a warning. */
const LEAST = 500
const LATER = 'klyro.unprotected.later'
const WEEK = 7 * 86_400_000
const listed = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)
const read = (wallet: string) => coverage(wallet)

/** `gnot`: held on Gno.land, which this device reads for itself. */
export function UnprotectedCard({ gnot }: { gnot: number }) {
  const known = usePrivate(read)
  const [away, setAway] = useState(() => Date.now() - Number(localStorage.getItem(LATER) ?? 0) < WEEK)
  const risk = known.data ? unprotected(known.data, gnot) : null
  const worth = useWorth(risk?.holdings)
  if (away || !risk?.networks.length || !worth.rate) return null
  // A coin with no price is left out of the amount, so it is never too high.
  const ngn = worth.rows.reduce((n, r) => n + (r.usd ?? 0), 0) * worth.rate
  if (ngn < LEAST) return null
  const later = () => {
    localStorage.setItem(LATER, String(Date.now()))
    setAway(true)
  }
  return (
    <Panel
      className="lg:col-span-3"
      label="Not protected"
      aside={
        <button type="button" onClick={later} className="grid size-6 place-items-center rounded-full text-dim hover:bg-raise hover:text-fg" aria-label="Not now">
          <X className="size-3.5" />
        </button>
      }
    >
      <div className="space-y-4 p-5">
        <p className="flex items-center gap-2 text-sm font-semibold">
          <ShieldAlert className="size-5 shrink-0 text-warn" />
          <span><Money dots="₦••••••">{ngnWhole(ngn)}</Money> is not protected</span>
        </p>
        <p className="text-sm text-dim">If you lose every device with your passkey, nobody can bring back your money on {listed(risk.networks)}. Not even Klyro. Protecting it takes a few minutes.</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <Link to="/app/security/recovery" className="inline-flex h-11 items-center rounded-full bg-acid px-5 text-sm font-semibold text-on-acid">Protect my money</Link>
          <span className="flex -space-x-1.5" aria-hidden>{risk.networks.map((n) => <NetworkLogo key={n} network={n === 'Gno.land' ? 'Gno' : n} className="size-7" />)}</span>
        </div>
      </div>
    </Panel>
  )
}

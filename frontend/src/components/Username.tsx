/** The wallet's Klyro ID as the menus and Home show it: its name, and when a premium one runs out. Claiming and changing it is on /app/id. */
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle } from 'lucide-react'
import { usernames } from '../lib/stellar'
import { useStore } from '../lib/store'

export interface MyUsername {
  name: string | null
  expiresAt: number | null
  graceDays: number
  priceUsdc: string
}

const cache = new Map<string, MyUsername>()
const DAY = 86_400_000

/** This wallet's Klyro username and when it runs out (undefined while loading). */
export function useMyUsername() {
  const address = useStore((s) => s.stellar?.address)
  const [me, setMe] = useState<MyUsername | undefined>(address ? cache.get(address) : undefined)
  const load = () => {
    if (!address) return Promise.resolve()
    return usernames.of(address).then(
      (r) => {
        const v = { name: r.name, expiresAt: r.expiresAt ? Date.parse(r.expiresAt) : null, graceDays: r.graceDays, priceUsdc: r.priceUsdc }
        cache.set(address, v)
        setMe(v)
      },
      () => {},
    )
  }
  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address])
  return [me, load] as const
}

/** Days until the name runs out (negative once it has: the grace period). */
export const daysLeft = (me: MyUsername) => (me.expiresAt === null ? null : Math.ceil((me.expiresAt - Date.now()) / DAY))

/** On Home: a reminder when the username runs out within 7 days, or has run out. */
export function UsernameRenewal() {
  const [me] = useMyUsername()
  if (!me?.name) return null
  const left = daysLeft(me)
  if (left === null || left > 7) return null
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm lg:col-span-3">
      <AlertTriangle className="size-4 shrink-0 text-warn" />
      <span className="flex-1">
        {left < 0 ? `${me.name}@klyro has run out. Renew within ${Math.max(0, me.graceDays + left)} days or someone else can take it.` : `${me.name}@klyro runs out in ${left} day${left === 1 ? '' : 's'}.`}
      </span>
      <Link to="/app/id" className="font-medium text-fg underline decoration-warn decoration-2 underline-offset-4">
        Renew, ${+me.priceUsdc} a year
      </Link>
    </div>
  )
}

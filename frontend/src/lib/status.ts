/** Whether the services Klyro depends on are answering, from /v1/status. Asked at most once a minute, however many screens show it. */
import { useEffect, useState } from 'react'
import { call } from './stellar'

export type ServiceId = 'stellar' | 'naira' | 'swaps' | 'circle'
export type ServiceState = 'ok' | 'down' | 'unknown'
export interface Status {
  state: ServiceState
  checkedAt: string | null
  services: { id: ServiceId; name: string; affects: string; state: ServiceState; since: string | null }[]
  coins: { symbol: string; network: string; receive: boolean; send: boolean; minUsd: number | null }[]
}

let last: { at: number; ask: Promise<Status> } | null = null
function load() {
  if (!last || Date.now() - last.at > 55_000) {
    const ask = call<Status>('GET', '/v1/status')
    last = { at: Date.now(), ask }
    ask.catch(() => (last = null))
  }
  return last.ask
}

/** `null` while loading; `failed` when Klyro's own server did not answer. */
export function useStatus() {
  const [status, setStatus] = useState<Status | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    const look = () => document.visibilityState === 'visible' && load().then((s) => live && (setStatus(s), setFailed(false)), () => live && setFailed(true))
    void look()
    const t = setInterval(look, 60_000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [])
  return { status, failed }
}

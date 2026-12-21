/**
 * The Starknet part of the wallet, shared by every screen like the Stellar state (StellarGate.tsx):
 * one copy, polled while something shows it, saved on this device for an instant start. Off (null)
 * when the server has no Starknet configured, so screens look exactly as before.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useStore } from '../lib/store'
import { mergeBalances, starknet, starknetConfig, type StarknetConfig, type StarknetState } from '../lib/stellar'
import { useStellarState } from './StellarGate'
import { refreshChainBalances, useChainBalances } from './ChainBalances'

const POLL = 15_000
const live: { wallet: string | null; state: StarknetState | null; json: string; inflight: Promise<void> | null; loaded: boolean; enabled: boolean | null } = { wallet: null, state: null, json: '', inflight: null, loaded: false, enabled: null }
const subs = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | null = null
const emit = () => subs.forEach((f) => f())
const SAVED = (w: string) => `klyro.snstate.${w}`

function adopt(wallet: string) {
  if (live.wallet === wallet) return
  let state: StarknetState | null = null
  let json = ''
  try {
    json = localStorage.getItem(SAVED(wallet)) ?? ''
    state = json ? (JSON.parse(json) as StarknetState) : null
  } catch {
    /* no saved copy */
  }
  Object.assign(live, { wallet, state, json, inflight: null, loaded: false })
}

async function fetchState(wallet: string): Promise<void> {
  adopt(wallet)
  if (live.inflight) return live.inflight
  const run = (async () => {
    if (live.enabled === null) live.enabled = (await starknetConfig()).enabled
    if (!live.enabled) return
    const s = await starknet.state(wallet)
    if (live.wallet !== wallet) return
    const json = JSON.stringify(s)
    if (json !== live.json) {
      Object.assign(live, { state: s, json })
      try {
        localStorage.setItem(SAVED(wallet), json)
      } catch {
        /* storage full: no instant start */
      }
    }
    live.loaded = true
  })().catch(() => {
    /* keep the last state: a flaky network must not show the balance as gone */
  })
  live.inflight = run.finally(() => {
    live.inflight = null
    emit()
  })
  return live.inflight
}

function subscribe(f: () => void) {
  subs.add(f)
  if (subs.size === 1) timer = setInterval(() => !document.hidden && live.wallet && fetchState(live.wallet), POLL)
  return () => {
    subs.delete(f)
    if (subs.size === 0 && timer) {
      clearInterval(timer)
      timer = null
    }
  }
}

/** The wallet's Starknet account (null while loading, or when Starknet is off). */
export function useStarknetState() {
  const wallet = useStore((s) => s.stellar?.address)
  const [, rerender] = useState(0)
  if (wallet) adopt(wallet)
  useEffect(() => subscribe(() => rerender((n) => n + 1)), [])
  useEffect(() => {
    if (wallet && !live.loaded && !live.inflight) fetchState(wallet)
  }, [wallet])
  const reload = useCallback(() => {
    if (wallet) (live.inflight ?? Promise.resolve()).then(() => fetchState(wallet))
  }, [wallet])
  return { state: wallet && live.wallet === wallet && live.enabled !== false ? live.state : null, reload }
}

export function useStarknetConfig() {
  const [c, setC] = useState<StarknetConfig | null>(null)
  useEffect(() => {
    starknetConfig().then(setC)
  }, [])
  return c
}

/**
 * The whole wallet's balances: Stellar and Starknet added up by asset. `byNetwork` keeps them apart
 * for the places that must know where money is (paying an address, cashing out).
 */
export function useWalletBalances() {
  const st = useStellarState()
  const sn = useStarknetState()
  const other = useChainBalances()
  const reload = useCallback(() => {
    st.reload()
    sn.reload()
    refreshChainBalances()
  }, [st.reload, sn.reload]) // eslint-disable-line react-hooks/exhaustive-deps
  // One total: wait for the other chains too (up to a few seconds), so Sui and the rest come in with
  // Stellar rather than jumping the balance a moment later.
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setWaited(true), 6_000)
    return () => clearTimeout(t)
  }, [])
  // When Stellar's balance changes (a payment in or out), read the other chains again too.
  const stKey = JSON.stringify(st.state?.balances ?? null)
  useEffect(() => {
    if (stKey !== 'null') refreshChainBalances()
  }, [stKey])
  const ready = st.state?.balances && (other !== null || waited)
  // The same object until a balance really changes: a new one on every render made pages that watch it
  // (Home's "Updated just now") render again forever, which left links unable to change the page.
  const balances = useMemo(() => (ready ? mergeBalances(st.state?.balances, sn.state?.balances, other) : undefined), [ready, st.state?.balances, sn.state?.balances, other])
  return { balances, byNetwork: { stellar: st.state?.balances, starknet: sn.state?.balances, other: other ?? undefined }, reload }
}

/** Fetches the Starknet state again now (after a Starknet action), for every screen showing it. */
export function refreshStarknet() {
  if (live.wallet) (live.inflight ?? Promise.resolve()).then(() => fetchState(live.wallet!))
}

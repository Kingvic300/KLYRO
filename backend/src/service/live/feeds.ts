/**
 * Listens to each chain for balance changes of the addresses that are on somebody's screen now. One feed a chain, shared by
 * everybody; it runs only while it has addresses. A feed says "something changed here", never how much: the app reads the
 * balance the usual way.
 *
 *   Stellar  new ledgers' transfer events (its RPC cannot push), one read for all wallets
 *   Sui      the network's checkpoint stream
 *   EVM      USDC and USDT transfers pushed by Base and Monad; their own coins leave no event, so one call reads all of those
 *   Solana   account notifications
 */
import { Address, scValToNative, xdr } from '@stellar/stellar-sdk'
import { multicall3Abi, type Address as Hex } from 'viem'
import type { Ctx } from '../../configuration/context'
import { evmNets, publicClient, type EvmNet } from '../../gateway/evm-wallet'
import { suiNet } from '../../gateway/sui'
import { server } from '../stellar/core'
import { stellarNet } from '../stellar/net'

export type LiveChain = 'stellar' | 'sui' | 'evm' | 'solana'
export interface Feed {
  /** Replaces the addresses being watched. */
  set(addresses: string[]): void
  stop(): void
}
export type MakeFeed = (ctx: Ctx, changed: (address: string) => void) => Feed | null

const LEDGER_MS = 4_000
const NATIVE_MS = 10_000
const STEADY_MS = 60_000
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref())

/** Runs `fn` again and again until stopped; waits longer after each failure. */
function repeat(ctx: Ctx, name: string, ms: number, fn: () => Promise<unknown>) {
  let on = true
  void (async () => {
    let fails = 0
    while (on) {
      try {
        await fn()
        fails = 0
      } catch (e) {
        if (on && fails++ === 3) ctx.log.warn({ feed: name, err: (e as Error).message }, 'live feed failing')
      }
      if (on) await sleep(Math.min(60_000, ms * 2 ** Math.min(fails, 6)))
    }
  })()
  return () => void (on = false)
}

/* ---------------------------------------------------------------- Stellar */

/** Two topics an address (to, from), five topics a filter, five filters a request. */
const PER_READ = 12

export const stellarFeed: MakeFeed = (ctx, changed) => {
  const n = stellarNet(ctx)
  if (!n) return null
  const s = server(n)
  const transfer = xdr.ScVal.scvSymbol('transfer').toXDR('base64')
  let watched: string[] = []
  let last = 0
  const stop = repeat(ctx, 'stellar', LEDGER_MS, async () => {
    const latest = (await s.getLatestLedger()).sequence
    // The first look only marks the place; after an outage, no further back than a few minutes.
    const from = last ? Math.max(last + 1, latest - 60) : latest
    if (from > latest) return
    const now = watched
    const mine = new Set(now)
    const hits = new Set<string>()
    for (let i = 0; i < now.length; i += PER_READ) {
      const topics = now.slice(i, i + PER_READ).flatMap((a) => {
        const v = new Address(a).toScVal().toXDR('base64')
        return [[transfer, '*', v, '*'], [transfer, v, '*', '*']]
      })
      const filters = []
      for (let k = 0; k < topics.length; k += 5) filters.push({ type: 'contract' as const, contractIds: [n.xlmSac, n.usdcSac], topics: topics.slice(k, k + 5) })
      const { events } = await s.getEvents({ startLedger: from, endLedger: latest + 1, filters, limit: 1_000 })
      for (const e of events) for (const t of [e.topic[1], e.topic[2]]) {
        const a = scValToNative(t) as string
        if (mine.has(a)) hits.add(a)
      }
    }
    last = latest
    hits.forEach(changed)
  })
  return { set: (a) => void (watched = a), stop }
}

/* -------------------------------------------------------------------- Sui */

export const suiFeed: MakeFeed = (ctx, changed) => {
  const n = suiNet(ctx)
  if (!n || n.name !== 'mainnet') return null
  let watched = new Set<string>()
  let ac: AbortController | null = null
  const stop = repeat(ctx, 'sui', 2_000, async () => {
    const mine = (ac = new AbortController())
    // Checkpoints come several times a second: silence means a dead connection.
    let quiet = setTimeout(() => mine.abort(), 20_000)
    try {
      const stream = n.client.subscriptionService.subscribeCheckpoints({ readMask: { paths: ['sequence_number', 'transactions.balance_changes'] } }, { abort: mine.signal })
      for await (const m of stream.responses) {
        clearTimeout(quiet)
        quiet = setTimeout(() => mine.abort(), 20_000)
        const hits = new Set<string>()
        for (const t of m.checkpoint?.transactions ?? []) for (const c of t.balanceChanges) if (c.address && watched.has(c.address)) hits.add(c.address)
        hits.forEach(changed)
      }
    } finally {
      clearTimeout(quiet)
    }
  })
  return { set: (a) => void (watched = new Set(a)), stop: () => (stop(), ac?.abort()) }
}

/* -------------------------------------------------------------- WebSockets */

type Msg = { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: { subscription: number | string; result: unknown } }

/** A JSON-RPC WebSocket that comes back by itself. `opened(again)` runs on every connection. */
function socket(ctx: Ctx, name: string, url: string, on: { opened(again: boolean): void; message(m: Msg): void }) {
  let ws: WebSocket | null = null
  let live = true
  let id = 0
  let fails = 0
  let heard = 0
  let before = false
  const open = () => {
    if (!live) return
    const at = Date.now()
    const w = (ws = new WebSocket(url))
    heard = at
    w.onopen = () => {
      on.opened(before)
      before = true
    }
    w.onmessage = (e) => {
      heard = Date.now()
      try {
        on.message(JSON.parse(String(e.data)) as Msg)
      } catch {
        /* not JSON-RPC: ignore */
      }
    }
    w.onerror = () => {}
    w.onclose = () => {
      if (!live || ws !== w) return
      ws = null
      fails = Date.now() - at > STEADY_MS ? 0 : fails + 1
      if (fails === 4) ctx.log.warn({ feed: name }, 'live feed keeps disconnecting')
      setTimeout(open, Math.min(60_000, 1_000 * 2 ** fails)).unref()
    }
  }
  // Any answer, even an error, shows the connection is alive.
  const beat = setInterval(() => {
    if (ws?.readyState !== WebSocket.OPEN) return
    if (Date.now() - heard > 75_000) return ws.close()
    send('eth_blockNumber', [])
  }, 30_000)
  beat.unref()
  function send(method: string, params: unknown[]) {
    if (ws?.readyState !== WebSocket.OPEN) return 0
    ws.send(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }))
    return id
  }
  open()
  return {
    send,
    stop() {
      live = false
      clearInterval(beat)
      ws?.close()
    },
  }
}

/* -------------------------------------------------------------------- EVM */

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const topicOf = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, '0')}`
const MULTICALL = '0xcA11bde05977b3631167028862bE2a173976CA11' as const
const wsUrl = (n: EvmNet) => n.rpc.replace(/^http/, 'ws')

function evmOne(ctx: Ctx, n: EvmNet, changed: (address: string) => void): Feed {
  let watched: string[] = []
  const mine = new Set<string>()
  let subs: (number | string)[] = []
  const asked = new Set<number>()
  let old: (number | string)[] = []
  const subscribe = () => {
    asked.clear()
    old = [...old, ...subs]
    subs = []
    const who = watched.map(topicOf)
    for (const topics of [[TRANSFER, null, who], [TRANSFER, who]]) asked.add(ws.send('eth_subscribe', ['logs', { address: n.usdt ? [n.usdc, n.usdt] : n.usdc, topics }]))
  }
  const ws = socket(ctx, n.id, wsUrl(n), {
    opened(again) {
      subs = []
      old = []
      subscribe()
      if (again) watched.forEach(changed)
    },
    message(m) {
      if (m.id && asked.delete(m.id)) {
        if (m.error) return ctx.log.warn({ feed: n.id, err: m.error.message }, 'live feed refused')
        subs.push(m.result as string)
        // The new list is on: drop the previous one, so nothing is missed between them.
        if (!asked.size) old.splice(0).forEach((s) => ws.send('eth_unsubscribe', [s]))
        return
      }
      const topics = (m.params?.result as { topics?: string[] } | undefined)?.topics
      for (const t of new Set(topics?.slice(1, 3))) {
        const a = `0x${t.slice(26)}`
        if (mine.has(a)) changed(a)
      }
    },
  })
  const had = new Map<string, bigint>()
  const stop = repeat(ctx, `${n.id} coin`, NATIVE_MS, async () => {
    const now = watched
    if (!now.length) return
    const got = await publicClient(n).multicall({ multicallAddress: MULTICALL, allowFailure: false, contracts: now.map((a) => ({ address: MULTICALL, abi: multicall3Abi, functionName: 'getEthBalance' as const, args: [a as Hex] as const })) })
    now.forEach((a, i) => {
      const prev = had.get(a)
      had.set(a, got[i])
      if (prev !== undefined && prev !== got[i]) changed(a)
    })
  })
  return {
    set(a) {
      watched = a
      mine.clear()
      a.forEach((x) => mine.add(x))
      for (const k of had.keys()) if (!mine.has(k)) had.delete(k)
      subscribe()
    },
    stop: () => (stop(), ws.stop()),
  }
}

/** Networks whose public node takes a subscription and has the multicall contract. */
const LIVE_EVM = new Set<string>(['base', 'monad', 'ethereum', 'arbitrum', 'optimism'])

export const evmFeed: MakeFeed = (ctx, changed) => {
  if (!ctx.cfg.EVM_WALLETS_ENABLED) return null
  const all = evmNets(ctx).filter((n) => LIVE_EVM.has(n.id)).map((n) => evmOne(ctx, n, changed))
  return all.length ? { set: (a) => all.forEach((f) => f.set(a)), stop: () => all.forEach((f) => f.stop()) } : null
}

/* ----------------------------------------------------------------- Solana */

export const solanaFeed: MakeFeed = (ctx, changed) => {
  let watched = new Set<string>()
  const asked = new Map<number, string>()
  const subs = new Map<string, number>()
  const ask = (a: string) => {
    const id = ws.send('accountSubscribe', [a, { encoding: 'base64', commitment: 'confirmed' }])
    if (id) asked.set(id, a)
  }
  const ws = socket(ctx, 'solana', 'wss://api.mainnet-beta.solana.com', {
    opened(again) {
      asked.clear()
      subs.clear()
      watched.forEach(ask)
      if (again) watched.forEach(changed)
    },
    message(m) {
      const a = m.id ? asked.get(m.id) : undefined
      if (a) {
        asked.delete(m.id!)
        if (typeof m.result !== 'number') return
        if (watched.has(a)) subs.set(a, m.result)
        else ws.send('accountUnsubscribe', [m.result])
        return
      }
      if (m.method !== 'accountNotification') return
      for (const [address, s] of subs) if (s === m.params?.subscription) changed(address)
    },
  })
  return {
    set(list) {
      const next = new Set(list)
      for (const a of next) if (!subs.has(a) && ![...asked.values()].includes(a)) ask(a)
      for (const [a, s] of subs) if (!next.has(a)) (subs.delete(a), ws.send('accountUnsubscribe', [s]))
      watched = next
    },
    stop: () => ws.stop(),
  }
}

export const FEEDS: Record<LiveChain, MakeFeed> = { stellar: stellarFeed, sui: suiFeed, evm: evmFeed, solana: solanaFeed }

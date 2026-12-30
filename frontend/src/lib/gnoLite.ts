/**
 * Reading Gno.land with plain fetch: the balance and past transfers. Screens that only show GNOT use this,
 * so they do not load the Gno client libraries.
 */
import { useEffect, useState, useSyncExternalStore, useMemo } from 'react'
import { gnoWallet, signedInHere } from './stellar'
import { useStore } from './store'

const RPC = import.meta.env.VITE_GNO_RPC || 'https://rpc.gno.land:443'
const INDEXER = import.meta.env.VITE_GNO_INDEXER || 'https://indexer.gno.land/graphql/query'
/** The key the Gno screen saves this passkey's address under. */
export const gnoStoreKey = (who: string) => `klyro.gno.${who}`

const listeners = new Set<() => void>()
/** Addresses saved this session, for browsers that block storage. */
const session = new Map<string, string>()
const saved = (key: string) => {
  if (session.has(key)) return session.get(key)!
  try {
    return JSON.parse(localStorage.getItem(key) ?? '""') as string
  } catch {
    return ''
  }
}
const save = (key: string, address: string) => {
  session.set(key, address)
  try {
    localStorage.setItem(key, JSON.stringify(address))
  } catch {
    /* storage blocked: the server has it, or it is made again */
  }
  listeners.forEach((l) => l())
}
/** An address made for this passkey away from the Gno screen (lib/autoWallets.ts), which the server already has. */
export const keepGnoAddress = (credentialId: string, address: string) => save(gnoStoreKey(credentialId), address)
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))

/** Wallets whose address this page has already compared with the server. */
const synced = new Set<string>()
/** Makes the address known on every device: told to the server from the phone that made it, read from it elsewhere. */
async function sync(wallet: string, key: string) {
  if (synced.has(wallet + key) || !signedInHere()) return
  synced.add(wallet + key)
  try {
    const { address } = await gnoWallet.get(wallet)
    const mine = saved(key)
    if (!mine && address) save(key, address)
    if (mine && !address) await gnoWallet.register(wallet, mine)
  } catch {
    synced.delete(wallet + key)
  }
}

/** This wallet's Gno address ('' before it is made), and how to save one just made on this phone. */
export function useGnoWallet(): [string, (address: string) => void] {
  const passkey = useStore((s) => s.account?.passkey)
  const wallet = useStore((s) => s.stellar?.address)
  const key = gnoStoreKey(passkey?.kind === 'webauthn' ? passkey.credentialId : 'pin')
  const address = useSyncExternalStore(subscribe, () => saved(key))
  useEffect(() => {
    if (!wallet) return
    const run = () => !document.hidden && void sync(wallet, key)
    run()
    // Not signed in yet, or the server was away: tried again until it worked once.
    const t = setInterval(run, 15_000)
    return () => clearInterval(t)
  }, [wallet, key])
  return [address, (a) => (save(key, a), synced.delete(wallet + key), wallet && void sync(wallet, key))]
}
export const useMyGnoAddress = () => useGnoWallet()[0]

const post = async (url: string, body: unknown) => {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) })
  if (!r.ok) throw new Error(`Gno answered ${r.status}`)
  return r.json()
}

export async function readGnot(address: string, rpc = RPC): Promise<number> {
  const j = await post(rpc, { jsonrpc: '2.0', id: 1, method: 'abci_query', params: { path: `bank/balances/${address}`, data: '' } })
  const base = j.result?.response?.ResponseBase
  if (!base || base.Error) throw new Error('Could not read the Gno balance.')
  // The data is a JSON string of coins, such as "25ugnot,3foo"; empty for an account with nothing.
  const coins = base.Data ? (JSON.parse(atob(base.Data)) as string) : ''
  return Number(/(?:^|,)(\d+)ugnot(?:,|$)/.exec(coins)?.[1] ?? 0) / 1_000_000
}

export interface GnoActivity {
  hash: string
  text: string
  ugnot: number
  incoming: boolean
  ok: boolean
}

interface Tx {
  hash: string
  success: boolean
  messages: { value: { from_address?: string; to_address?: string; amount?: string; caller?: string; send?: string; func?: string } }[]
}

const ugnotIn = (coins?: string) => Number(/(\d+)ugnot/.exec(coins ?? '')?.[1] ?? 0)

/** The last 20 transactions this address sent or received, newest first. */
export async function gnoActivity(address: string, url = INDEXER): Promise<GnoActivity[]> {
  if (!/^g1[0-9a-z]{38}$/.test(address)) return []
  const a = JSON.stringify(address)
  const query = `{ getTransactions(where:{_or:[{messages:{value:{BankMsgSend:{from_address:{eq:${a}}}}}},{messages:{value:{BankMsgSend:{to_address:{eq:${a}}}}}},{messages:{value:{MsgCall:{caller:{eq:${a}}}}}}]}, order:{heightAndIndex:DESC}, limit:20){ hash success messages{ value{ ... on BankMsgSend{from_address to_address amount} ... on MsgCall{caller send func} } } } }`
  const j = await post(url, { query })
  if (j.errors) throw new Error('Could not read Gno history.')
  return ((j.data?.getTransactions ?? []) as Tx[]).flatMap((t) => {
    const m = t.messages[0]?.value
    if (!m) return []
    if (m.func) return [{ hash: t.hash, ok: t.success, incoming: false, ugnot: ugnotIn(m.send), text: m.func === 'Pay' ? 'Paid a request' : m.func === 'Create' ? 'Created a request' : m.func === 'Cancel' ? 'Cancelled a request' : m.func === 'TransferRemote' ? 'Sent to Solana' : m.func }]
    // A kind this does not read, such as publishing code.
    if (!m.from_address) return [{ hash: t.hash, ok: t.success, incoming: false, ugnot: 0, text: 'Other Gno transaction' }]
    const incoming = m.to_address === address
    const other = (incoming ? m.from_address : m.to_address) ?? ''
    return [{ hash: t.hash, ok: t.success, incoming, ugnot: ugnotIn(m.amount), text: `${incoming ? 'From' : 'To'} ${other.slice(0, 8)}…${other.slice(-4)}` }]
  })
}

/** `balances` with the GNOT in this wallet's Gno account added. Unchanged when there is none. */
export function useWithGno(balances: Record<string, string> | undefined) {
  const address = useMyGnoAddress()
  const [gnot, setGnot] = useState<{ address: string; amount: number } | null>(null)
  useEffect(() => {
    if (!address) return
    let live = true
    // Unreadable right now: keep what was last read rather than show zero.
    const load = () => readGnot(address).then((amount) => live && setGnot({ address, amount }), () => {})
    void load()
    const t = setInterval(() => !document.hidden && void load(), 60_000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [address])
  const amount = gnot?.address === address ? gnot.amount : 0
  return useMemo(() => (balances && amount > 0 ? { ...balances, GNOT: String(amount) } : balances), [balances, amount])
}

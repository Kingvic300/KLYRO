/**
 * Reading Gno.land with plain fetch: the balance and past transfers. Screens that only show GNOT use this,
 * so they do not load the Gno client libraries.
 */
import { useEffect, useState } from 'react'
import { useStore } from './store'

const RPC = import.meta.env.VITE_GNO_RPC || 'https://rpc.gno.land:443'
const INDEXER = import.meta.env.VITE_GNO_INDEXER || 'https://indexer.gno.land/graphql/query'
/** The key the Gno screen saves this passkey's address under. */
export const gnoStoreKey = (who: string) => `klyro.gno.${who}`

export function useMyGnoAddress(): string {
  const passkey = useStore((s) => s.account?.passkey)
  try {
    return JSON.parse(localStorage.getItem(gnoStoreKey(passkey?.kind === 'webauthn' ? passkey.credentialId : 'pin')) ?? '""') as string
  } catch {
    return ''
  }
}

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
  return balances && amount > 0 ? { ...balances, GNOT: String(amount) } : balances
}

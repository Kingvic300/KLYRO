/** What moved on chain through the accounts Klyro runs, and whether the deposit account covers what it holds for people. */
import type { Ctx } from '../../configuration/context'
import { stellarNet } from '../stellar/net'

export interface Movement {
  account: string
  at: string
  dir: 'in' | 'out'
  asset: string
  amount: string
  other: string
  txHash: string
}

export async function treasuryActivity(ctx: Ctx, accounts: { name: string; address: string }[]) {
  const n = stellarNet(ctx)
  if (!n) return { items: [] as Movement[], errors: [] as string[] }
  const host = n.name === 'mainnet' ? 'https://horizon.stellar.org' : 'https://horizon-testnet.stellar.org'
  const errors: string[] = []
  const all = await Promise.all(
    accounts.map(async ({ name, address }) => {
      try {
        const res = await ctx.fetch(`${host}/accounts/${address}/payments?order=desc&limit=30`, { signal: AbortSignal.timeout(10_000) })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const body = (await res.json()) as { _embedded: { records: Record<string, any>[] } }
        return body._embedded.records.flatMap((r): Movement[] => {
          // Classic payments, and token moves made by contracts.
          const moves: Record<string, any>[] = r.type === 'invoke_host_function' ? (r.asset_balance_changes ?? []) : [r]
          return moves
            .filter((m) => (m.from === address || m.to === address || r.account === address) && (m.amount || m.starting_balance))
            .map((m) => {
              const into = (m.to ?? r.account) === address
              return { account: name, at: r.created_at, dir: into ? 'in' : 'out', asset: m.asset_type === 'native' || r.type === 'create_account' ? 'XLM' : String(m.asset_code ?? ''), amount: String(m.amount ?? m.starting_balance), other: String(into ? (m.from ?? r.funder ?? '') : (m.to ?? '')), txHash: r.transaction_hash }
            })
        })
      } catch (e) {
        errors.push(`${name}: ${(e as Error).message}`)
        return []
      }
    }),
  )
  return { items: all.flat().sort((a, b) => b.at.localeCompare(a.at)), errors }
}

/** What moved on chain through the accounts Klyro runs, and whether the deposit account covers what it holds for people. */
import type { Ctx } from '../../configuration/context'
import { stellarNet } from '../stellar/net'
import { formatUnits } from 'viem'
import { balancesOn, evmNets, paymasterDeposit, sponsor } from '../../gateway/evm-wallet'
import { balances as suiBalances, suiNet } from '../../gateway/sui'
import { balancesOf as starknetBalances } from '../starknet/core'
import { starknetNet } from '../starknet/net'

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

export interface Holding {
  wallet: string
  chain: string
  address: string
  assets: { asset: string; amount: string }[]
  error?: string
}

/** Everything each of Klyro's own wallets holds, on every chain that is switched on. */
export async function holdings(ctx: Ctx, stellarAccounts: { name: string; address: string }[]) {
  const read = async (wallet: string, chain: string, address: string, f: () => Promise<Holding['assets']>): Promise<Holding> => {
    try {
      return { wallet, chain, address, assets: await f() }
    } catch (e) {
      return { wallet, chain, address, assets: [], error: (e as Error).message.slice(0, 160) }
    }
  }
  const jobs: Promise<Holding>[] = []
  const st = stellarNet(ctx)
  if (st) {
    const host = st.name === 'mainnet' ? 'https://horizon.stellar.org' : 'https://horizon-testnet.stellar.org'
    for (const a of stellarAccounts)
      jobs.push(
        read(a.name === 'paymaster' ? 'Paymaster' : 'Deposit account', 'stellar', a.address, async () => {
          const res = await ctx.fetch(`${host}/accounts/${a.address}`, { signal: AbortSignal.timeout(10_000) })
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          const body = (await res.json()) as { balances: { asset_type: string; asset_code?: string; balance: string }[] }
          return body.balances.map((b) => ({ asset: b.asset_type === 'native' ? 'XLM' : (b.asset_code ?? 'pool share'), amount: b.balance }))
        }),
      )
  }
  const evm = sponsor(ctx)
  if (evm)
    for (const n of evmNets(ctx))
      jobs.push(
        read('Gas signer', n.id, evm.signer.address, async () => {
          const b = await balancesOn(n, evm.signer.address)
          return [{ asset: n.native.symbol, amount: formatUnits(b.native, 18) }, { asset: 'USDC', amount: formatUnits(b.usdc, 6) }]
        }),
        read('Paymaster gas deposit', n.id, evm.paymaster, async () => [{ asset: n.native.symbol, amount: formatUnits((await paymasterDeposit(n, evm.paymaster)) ?? 0n, 18) }]),
      )
  const sui = suiNet(ctx)
  if (sui) {
    const address = sui.sponsor.toSuiAddress()
    jobs.push(read('Gas sponsor', 'sui', address, async () => Object.entries(await suiBalances(sui, address)).map(([asset, amount]) => ({ asset, amount }))))
  }
  const sn = starknetNet(ctx)
  if (sn)
    jobs.push(
      read('Relayer', 'starknet', sn.relayerAddress, async () => {
        const all = await starknetBalances(sn, sn.relayerAddress)
        return Object.values(sn.tokens).map((t) => ({ asset: t.symbol, amount: formatUnits(BigInt(all[t.symbol] ?? '0'), t.decimals) }))
      }),
    )
  return { items: await Promise.all(jobs) }
}

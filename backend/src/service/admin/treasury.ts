/** What moved on chain through the accounts Klyro runs, and whether the deposit account covers what it holds for people. */
import type { Ctx } from '../../configuration/context'
import { stellarNet } from '../stellar/net'
import { formatUnits } from 'viem'
import { balancesOn, evmNets, paymasterDeposit, publicClient, sponsor } from '../../gateway/evm-wallet'
import { EVM_CCTP, evmWallet } from '../../gateway/base'
import { enabledChains } from '../cctp/transfers'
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
        ...(n.noPaymaster || n.userGas ? [] : [read('Paymaster gas deposit', n.id, evm.paymaster, async () => [{ asset: n.native.symbol, amount: formatUnits((await paymasterDeposit(n, evm.paymaster)) ?? 0n, 18) }])]),
      )
  // The wallet that mints and swaps what Circle carries: its coin pays that network's gas (INJ on Injective).
  if (ctx.cfg.CCTP_ENABLED)
    for (const chain of enabledChains(ctx)) {
      const w = evmWallet(ctx, chain)
      // The same key as the gas signer on the same network is listed once.
      if (!w || (evm?.signer.address.toLowerCase() === w.address.toLowerCase() && evmNets(ctx).some((n) => n.id === chain))) continue
      jobs.push(
        read('Circle relayer', chain, w.address, async () => {
          const [native, usdc] = await Promise.all([w.ethBalance(), w.usdcBalance()])
          return [{ asset: EVM_CCTP[chain].gas.symbol, amount: formatUnits(native, 18) }, { asset: 'USDC', amount: formatUnits(usdc, 6) }]
        }),
      )
    }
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

/** Never withdrawn below this (ETH), however long the float has been there. */
const KEEP_WEI = 5_000_000_000_000_000n
const WAIT_MS = 7 * 86_400_000

/**
 * The paymaster's gas deposit per network, and how much of it is safe to take out (docs/EVM_BASE_LAUNCH.md §8):
 * nothing in the first week after it was first seen, then everything above 0.005 ETH. The owner withdraws it
 * with their own wallet from Admin: the server never holds the owner key.
 */
export async function evmGas(ctx: Ctx) {
  const sp = ctx.cfg.EVM_WALLETS_ENABLED ? sponsor(ctx) : null
  if (!sp) return { enabled: false as const }
  const networks = await Promise.all(
    evmNets(ctx).map(async (n) => {
      try {
        const [deposit, relayer] = await Promise.all([n.noPaymaster || n.userGas ? null : paymasterDeposit(n, sp.paymaster), publicClient(n).getBalance({ address: sp.signer.address })])
        const dep = deposit ?? 0n
        let first = 0
        if (dep > 0n) {
          const key = `evm:dep:first:${n.id}`
          await ctx.redis.set(key, String(Date.now()), 'NX')
          first = Number(await ctx.redis.get(key))
        }
        const eth = n.native.symbol === 'ETH'
        const waited = first > 0 && Date.now() - first >= WAIT_MS
        const withdrawable = eth && waited && dep > KEEP_WEI ? dep - KEEP_WEI : 0n
        const note = n.userGas ? `People pay their own gas here in ${n.native.symbol}. Nothing of Klyro's is needed.` : n.noPaymaster ? `Runs without a paymaster: the relayer pays from its own ${n.native.symbol}, and each send pays it back.` : deposit === null ? 'The paymaster is not deployed here.' : !eth ? 'No rule for this coin yet: withdraw by hand.' : !waited ? 'Wait seven days after the first deposit, so there is a week of real use to judge by.' : dep <= KEEP_WEI ? 'At or below the 0.005 ETH floor.' : null
        return { id: n.id, name: n.name, chainId: n.chain.id, symbol: n.native.symbol, explorer: n.explorer, deployed: deposit !== null, deposit: dep.toString(), relayer: relayer.toString(), keep: KEEP_WEI.toString(), withdrawable: withdrawable.toString(), note }
      } catch (e) {
        return { id: n.id, name: n.name, error: (e as Error).message.slice(0, 200) }
      }
    }),
  )
  return { enabled: true as const, owner: ctx.cfg.EVM_PAYMASTER_OWNER as string, paymaster: sp.paymaster as string, relayer: sp.signer.address as string, networks }
}

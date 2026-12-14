/**
 * What one wallet holds on every chain Klyro runs. The Stellar wallet is a contract (C…), which Horizon
 * does not serve, so it is read from the token contracts.
 */
import { formatUnits } from 'viem'
import { adapter, adapters } from '../../chains/adapters'
import type { Ctx } from '../../configuration/context'
import { starknetNet } from '../starknet/net'
import { stellarNet, tokens } from '../stellar/net'
import { balancesOf } from '../stellar/state'
import { balances as horizonBalances } from './admin'
import { linkedAccounts } from './transactions'

export interface ChainHolding {
  chain: string
  network: string
  name: string
  address: string | null
  /** Null when there is no account on this chain, or when the chain could not be read. */
  assets: { asset: string; amount: string }[] | null
  error?: string
}

const within = <T>(ms: number, p: Promise<T>) => {
  let timer: NodeJS.Timeout
  return Promise.race([p, new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error('The network did not answer in time.')), ms)))]).finally(() => clearTimeout(timer))
}

async function read(ctx: Ctx, chain: string, network: string, address: string): Promise<ChainHolding['assets']> {
  if (chain === 'stellar') {
    const n = stellarNet(ctx)!
    if (address.startsWith('G')) {
      const h = await horizonBalances(ctx, address)
      if (!h || h.exists === null) throw new Error('Horizon did not answer.')
      return [{ asset: 'XLM', amount: h.xlm ?? '0' }, { asset: 'USDC', amount: h.usdc ?? '0' }]
    }
    const raw = await balancesOf(n, address)
    return Object.values(tokens(n)).map((t) => ({ asset: t.symbol, amount: formatUnits(BigInt(raw[t.symbol] ?? '0'), t.decimals) }))
  }
  const raw = await adapter(ctx, chain, network)!.balances!(address)
  // Starknet answers in base units; the other adapters already answer in whole coins.
  const sn = chain === 'starknet' ? starknetNet(ctx) : null
  return Object.entries(raw).map(([asset, v]) => {
    const t = sn && Object.values(sn.tokens).find((x) => x.symbol === asset)
    return { asset, amount: t ? formatUnits(BigInt(v), t.decimals) : v }
  })
}

export async function walletBalances(ctx: Ctx, wallet: string): Promise<ChainHolding[]> {
  const linked = (await linkedAccounts(ctx, wallet)).items as { chain: string; network: string; address: string }[]
  const all = adapters(ctx)
  // Every chain the person can have an account on, then any account on a chain not listed here.
  const chains = all.filter((a) => a.balances && a.profile.controller !== 'watch_only')
  const rows = chains.flatMap((a) => {
    const own = a.chain === 'stellar' ? [{ address: wallet }] : linked.filter((l) => l.chain === a.chain && l.network === a.network)
    return (own.length ? own : [{ address: null }]).map((o) => ({ chain: a.chain, network: a.network, name: a.profile.name, address: o.address as string | null }))
  })
  for (const l of linked) {
    if (rows.some((r) => r.chain === l.chain && r.address === l.address)) continue
    const a = all.find((x) => x.chain === l.chain && x.network === l.network)
    rows.push({ chain: l.chain, network: l.network, name: a?.profile.name ?? l.chain, address: l.address })
  }
  return Promise.all(
    rows.map(async (r): Promise<ChainHolding> => {
      if (!r.address) return { ...r, assets: null }
      if (!adapter(ctx, r.chain, r.network)?.balances) return { ...r, assets: null, error: 'Balances are not read for this network.' }
      try {
        return { ...r, assets: await within(20_000, read(ctx, r.chain, r.network, r.address)) }
      } catch (e) {
        return { ...r, assets: null, error: (e as Error).message.slice(0, 160) }
      }
    }),
  )
}

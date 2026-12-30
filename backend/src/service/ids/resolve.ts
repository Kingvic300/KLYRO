/**
 * From a Klyro ID to the address it stands for on one network. The one place that answers it, for the app (a signed-in
 * payer) and for the public payment link, which also needs the owner to have opened the link.
 */
import type { Ctx } from '../../configuration/context'
import { ApiError, bad, notFound, unavailable } from '../../exception/errors'
import { fullId, parseName } from './names'
import { addressOn, idNetworks, openNetworks } from './networks'
import { findName, live } from './registry'

export interface NameRow { id: string; name: string; address: string; tier: 'standard' | 'premium'; status: string; renewal_usdc: string | null; networks: string[]; link_open: boolean; expires_at: Date | number; created_at: Date }

export async function rowOf(ctx: Ctx, address: string) {
  return (await ctx.db.query<NameRow>(`select * from stellar_usernames where address = $1 and (status = 'suspended' or ${live()})`, [address])).rows[0] ?? null
}

/** Who an ID pays now, however it was typed. 404 when nobody. */
export async function holderOf(ctx: Ctx, typed: string) {
  const n = parseName(typed)
  const u = n.ok ? await findName(ctx.db, n.name) : null
  const row = u && (await rowOf(ctx, u.address))
  if (!u || !row) throw notFound('No Klyro user has that ID.')
  return { ...u, row }
}

/** What an ID takes from someone with only the link: Stellar, and the rest once the owner opens it. */
export const publicNetworks = (row: NameRow) => (row.link_open ? row.networks : row.networks.filter((x) => x === 'stellar'))

export async function resolveOn(ctx: Ctx, q: { name: string; network: string; asset?: string }, publicOnly = false) {
  const u = await holderOf(ctx, q.name)
  const net = idNetworks(ctx).find((x) => x.id === q.network)
  if (!net) throw bad('Klyro does not run that network.', 'unknown_network')
  if (!(publicOnly ? publicNetworks(u.row) : u.row.networks).includes(net.id)) throw new ApiError(404, 'network_not_accepted', `${fullId(u.name)} does not take payments on ${net.name}. Pick another network.`)
  if (!(await openNetworks(ctx)).some((x) => x.id === net.id)) throw unavailable(`Klyro has paused ${net.name} for now. Pick another network.`, 'chain_paused')
  const asset = q.asset?.toUpperCase()
  if (asset && !net.assets.includes(asset)) throw bad(`${asset} can't be received on ${net.name}. It takes ${net.assets.join(', ')}.`, 'asset_not_supported')
  let address: string | null
  try {
    address = await addressOn(ctx, net, u.address)
  } catch (e) {
    ctx.log.warn({ err: (e as Error).message, network: net.id }, 'id address not read')
    throw unavailable(`${net.name} is not answering, so the address could not be checked. Try again in a moment.`, 'network_unreachable')
  }
  if (!address) throw new ApiError(404, 'no_address', `${fullId(u.name)} has not set up ${net.name} yet. Pick another network.`)
  return { id: fullId(u.name), name: u.name, was: u.was ? fullId(u.was) : null, network: net.id, networkName: net.name, assets: net.assets, tokens: net.tokens ?? {}, address, addressType: net.addressType, memo: null }
}

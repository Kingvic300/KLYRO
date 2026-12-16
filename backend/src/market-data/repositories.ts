import type { Ctx } from '../configuration/context'
import { NETWORKS, assetId, seedAssets } from './registry'

export interface Asset {
  id: string
  network: string
  address: string
  name: string
  symbol: string
  decimals: number
  isNative: boolean
  kind: string
  coingeckoId: string | null
  geckoNetwork: string | null
  issuer: string | null
  logoUri: string | null
  verification: 'verified' | 'unverified' | 'unsupported'
  providers: { coingecko: boolean; geckoterminal: boolean }
  syncedAt: string | null
}

const row = (r: Record<string, any>): Asset => ({
  id: r.id,
  network: r.network,
  address: r.address,
  name: r.name,
  symbol: r.symbol,
  decimals: r.decimals,
  isNative: r.is_native,
  kind: r.kind,
  coingeckoId: r.coingecko_id,
  geckoNetwork: r.geckoterminal_network,
  issuer: r.issuer,
  logoUri: r.logo_uri,
  verification: r.verification,
  providers: { coingecko: !!r.coingecko_id && r.verification === 'verified', geckoterminal: !!r.geckoterminal_network && r.verification !== 'unsupported' && !r.is_native },
  syncedAt: r.synced_at ? new Date(r.synced_at).toISOString() : null,
})

/** Reads and writes the market_assets table. */
export class AssetRepository {
  constructor(private readonly ctx: Ctx) {}

  /** Writes the seed (idempotent). Only the fields the code owns are overwritten; a logo or a hand-set mapping survives. */
  async sync() {
    for (const a of seedAssets()) {
      await this.ctx.db.query(
        `insert into market_assets (id, network, address, name, symbol, decimals, is_native, kind, coingecko_id, geckoterminal_network, issuer, verification, synced_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, now())
         on conflict (network, address) do update set name = excluded.name, symbol = excluded.symbol, decimals = excluded.decimals, is_native = excluded.is_native, kind = excluded.kind,
           coingecko_id = excluded.coingecko_id, geckoterminal_network = excluded.geckoterminal_network, issuer = excluded.issuer, verification = excluded.verification, synced_at = now(), updated_at = now()`,
        [assetId(a.network, a.address), a.network, a.address, a.name, a.symbol, a.decimals, a.isNative, a.kind, a.coingeckoId, NETWORKS[a.network]?.gecko ?? null, a.issuer, a.verification],
      )
    }
  }

  async get(id: string): Promise<Asset | null> {
    const r = (await this.ctx.db.query('select * from market_assets where id = $1', [id])).rows[0]
    return r ? row(r) : null
  }

  async find(q: { network?: string; verification?: string; q?: string; limit: number; offset: number }): Promise<Asset[]> {
    const where: string[] = []
    const args: unknown[] = []
    if (q.network) where.push(`network = $${args.push(q.network)}`)
    if (q.verification) where.push(`verification = $${args.push(q.verification)}`)
    if (q.q) where.push(`(lower(symbol) like $${args.push(q.q.toLowerCase().replace(/[%_]/g, '') + '%')} or lower(name) like $${args.length})`)
    args.push(q.limit, q.offset)
    const sql = `select * from market_assets ${where.length ? 'where ' + where.join(' and ') : ''} order by (coingecko_id is null), network, symbol limit $${args.length - 1} offset $${args.length}`
    return (await this.ctx.db.query(sql, args)).rows.map(row)
  }

  async count(): Promise<number> {
    return Number((await this.ctx.db.query('select count(*)::int as n from market_assets')).rows[0]?.n ?? 0)
  }
}

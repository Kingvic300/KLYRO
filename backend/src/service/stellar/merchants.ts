/**
 * Merchant registry. A business registers the Stellar address it is paid at; Klyro staff verify
 * it. Paying a verified merchant shows its name and badge instead of a raw address, and the
 * risk checks treat it as known. Unverified or rejected entries are never shown to payers.
 */
import type { Ctx } from '../../configuration/context'

export interface Merchant {
  id: string
  name: string
  address: string
  category: string
  website: string | null
  logoUrl: string | null
}
export const view = (m: Record<string, any>): Merchant => ({ id: m.id, name: m.name, address: m.address, category: m.category, website: m.website, logoUrl: m.logo_url })

/** Verified merchants among these addresses. */
export async function verifiedMerchants(ctx: Ctx, addresses: string[]) {
  if (!addresses.length) return new Map<string, Merchant>()
  const { rows } = await ctx.db.query(`select * from merchants where status = 'verified' and address = any($1)`, [addresses])
  return new Map(rows.map((m) => [m.address as string, view(m)]))
}

export const CATEGORIES = ['food', 'retail', 'transport', 'services', 'education', 'health', 'utilities', 'online', 'other'] as const


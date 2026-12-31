/** Lists of an app's orders, newest first, a page at a time. `before` is the id of the last item already seen. */
import { z } from 'zod'
import type { Ctx } from '../../configuration/context'
import { bad } from '../../exception/errors'

/** The tables an app's lists read, and the column that holds the app's own reference for its customer. */
const REF = { onramp_orders: 'app_customer_ref', cashout_orders: 'app_customer_ref', bill_orders: 'app_customer_ref', klyro_payouts: 'customer_ref', app_swaps: 'customer_ref', app_schedules: 'customer_ref', app_receives: 'customer_ref' } as const

export const pageField = (limit: number) => z.object({ customerRef: z.string().max(64).optional(), before: z.string().max(64).optional(), limit: z.coerce.number().int().min(1).max(100).default(limit) })
export type Page = { customerRef?: string; before?: string; limit: number }

/** The page's rows, and `before` for the next one (null: no more). */
export async function pageOf(ctx: Ctx, table: keyof typeof REF, appId: string, q: Page): Promise<{ rows: Record<string, any>[]; before: string | null }> {
  if (q.before && !(await ctx.db.query(`select 1 from ${table} where id = $1 and app_id = $2`, [q.before, appId])).rowCount) throw bad('before must be the id of an item in this list.')
  const { rows } = await ctx.db.query(
    `select t.* from ${table} t where t.app_id = $1 and ($2::text is null or t.${REF[table]} = $2)
        and ($3::text is null or (t.created_at, t.id) < (select b.created_at, b.id from ${table} b where b.id = $3))
      order by t.created_at desc, t.id desc limit $4`,
    [appId, q.customerRef ?? null, q.before ?? null, q.limit + 1],
  )
  const page = rows.slice(0, q.limit)
  return { rows: page, before: rows.length > q.limit ? page[page.length - 1].id : null }
}

/** The server log and grouped browser errors, as the admin console reads them. */
import type { Ctx } from '../../configuration/context'
import { notFound } from '../../exception/errors'

export interface LogQuery {
  kind?: string
  level?: string
  q?: string
  request?: string
  before?: number
}

export async function logs(ctx: Ctx, s: LogQuery) {
  const args: unknown[] = []
  const p = (v: unknown) => `$${args.push(v)}`
  const where: string[] = []
  if (s.kind) where.push(`kind = ${p(s.kind)}`)
  if (s.level) where.push(`level = ${p(s.level)}`)
  if (s.request) where.push(`request_id = ${p(s.request)}`)
  if (s.q?.trim()) {
    const like = p(`%${s.q.trim().replace(/[\\%_]/g, '\\$&')}%`)
    where.push(`(message ilike ${like} or path ilike ${like} or meta::text ilike ${like})`)
  }
  if (s.before) where.push(`id < ${p(s.before)}`)
  const { rows } = await ctx.db.query(`select id::text, at, level, kind, message, request_id, method, path, status, ms, meta, stack, group_id::text from server_logs ${where.length ? `where ${where.join(' and ')}` : ''} order by id desc limit 100`, args)
  return { items: rows }
}

/** The last 24 hours. */
export async function logStats(ctx: Ctx) {
  const one = async (sql: string) => (await ctx.db.query(sql)).rows
  const [totals, series, open] = await Promise.all([
    one(`select count(*) filter (where status is not null)::int as requests,
                count(*) filter (where status between 400 and 499)::int as client_errors,
                count(*) filter (where status >= 500)::int as server_errors,
                count(*) filter (where kind = 'security')::int as security,
                coalesce(percentile_cont(0.5) within group (order by ms), 0)::int as p50,
                coalesce(percentile_cont(0.95) within group (order by ms), 0)::int as p95
           from server_logs where at > now() - interval '24 hours'`),
    one(`select h.g as hour, count(l.id) filter (where l.status is not null)::int as requests, count(l.id) filter (where l.level = 'error')::int as errors
           from generate_series(date_trunc('hour', now()) - interval '23 hours', date_trunc('hour', now()), interval '1 hour') h(g)
           left join server_logs l on l.at >= h.g and l.at < h.g + interval '1 hour'
          group by h.g order by h.g`),
    one(`select count(*)::int as n from error_groups where status = 'open'`),
  ])
  return { ...totals[0], openErrors: open[0].n as number, series }
}

export async function errorGroups(ctx: Ctx, status: string) {
  const { rows } = await ctx.db.query(
    `select id::text, message, place, count, first_seen, last_seen, status, resolution, resolved_by,
            (select count(*)::int from server_logs l where l.group_id = g.id and l.at > now() - interval '24 hours') as last_day
       from error_groups g ${status === 'open' || status === 'resolved' ? 'where status = $1' : ''} order by last_seen desc limit 100`,
    status === 'open' || status === 'resolved' ? [status] : [],
  )
  return { items: rows }
}

export async function errorGroup(ctx: Ctx, id: string) {
  const g = (await ctx.db.query('select stack from error_groups where id = $1', [id])).rows[0]
  if (!g) throw notFound('No such error.')
  const { rows } = await ctx.db.query('select id::text, at, message, request_id, method, path from server_logs where group_id = $1 order by id desc limit 20', [id])
  return { stack: g.stack as string | null, occurrences: rows }
}

export async function setErrorStatus(ctx: Ctx, id: string, resolved: boolean, note: string, staff: string) {
  const { rowCount } = await ctx.db.query('update error_groups set status = $2, resolution = $3, resolved_by = $4 where id = $1', [id, resolved ? 'resolved' : 'open', resolved ? note || null : null, resolved ? staff : null])
  if (!rowCount) throw notFound('No such error.')
  return { ok: true }
}

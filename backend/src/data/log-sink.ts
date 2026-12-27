/**
 * Keeps a copy of the server's log lines in the database for Admin. It reads the lines pino has
 * already redacted, writes them in batches, and never lets a logging problem reach a request.
 */
import { createHash } from 'node:crypto'
import type { Db } from './db'

interface Entry {
  level: 'info' | 'warn' | 'error'
  kind: 'request' | 'app' | 'security' | 'error'
  message: string
  requestId: string | null
  method: string | null
  path: string | null
  status: number | null
  ms: number | null
  meta: Record<string, unknown>
  stack: string | null
  at: string
}

const MAX = 5000
const KEEP_DAYS = 14
let buffer: Entry[] = []

/** Keys, seeds and tokens that can turn up inside a message or a path. */
export const scrub = (s: string) =>
  s
    .replace(/Bearer\s+[\w.~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\b(?:kly|sk|pk|whsec|gsk)_[A-Za-z0-9_]{8,}/g, '[redacted key]')
    .replace(/\bS[A-Z2-7]{55}\b/g, '[redacted seed]')

/** A long random path segment can be a claim or cancel token. Addresses and hashes stay. */
const cleanPath = (p: string) =>
  p
    .split('/')
    .map((s) => (s.length >= 24 && /^[\w-]+$/.test(s) && !/^([GCM][A-Z2-7]{55,68}|[0-9a-f]{64}|0x[0-9a-fA-F]+)$/.test(s) ? '[id]' : s))
    .join('/')

/** One pino line → one row, or nothing for noise. */
export function parse(line: string): Entry | null {
  let o: Record<string, any>
  try {
    o = JSON.parse(line)
  } catch {
    return null
  }
  const { level: n, time, msg, service: _service, requestId, method, path, status, ms, err, ...rest } = o
  if (n < 30) return null
  const request = msg === 'request' && typeof status === 'number'
  if (request && (method === 'OPTIONS' || /\/health$|\/v1\/admin\/(logs|errors)/.test(String(path)))) return null
  const refused = request ? (rest.refused as { reason?: string; final?: boolean } | undefined) : undefined
  const level = n >= 50 || (request && status >= 500 && !refused?.final) ? 'error' : n >= 40 || (request && status >= 400) ? 'warn' : 'info'
  const kind = request ? ([401, 403, 429].includes(status) ? 'security' : 'request') : n >= 50 || err?.stack ? 'error' : 'app'
  const clean = path ? cleanPath(String(path)) : null
  const message = request ? `${method} ${clean} ${status}${refused?.reason ? `: ${refused.reason}` : ''}` : [msg, err?.message ?? (typeof err === 'string' ? err : null)].filter(Boolean).join(': ')
  return {
    level,
    kind,
    message: scrub(String(message || 'log')).slice(0, 1000),
    requestId: requestId ?? null,
    method: method ?? null,
    path: clean,
    status: status ?? null,
    ms: ms ?? null,
    meta: JSON.parse(scrub(JSON.stringify(rest))),
    stack: err?.stack ? scrub(String(err.stack)).slice(0, 8000) : null,
    at: new Date(time ?? Date.now()).toISOString(),
  }
}

export const logStream = {
  write(line: string) {
    const e = parse(line)
    if (!e) return
    if (buffer.length >= MAX) buffer.shift()
    buffer.push(e)
  },
}

/** Same problem with different ids or numbers: one group. */
export const fingerprint = (e: Pick<Entry, 'message' | 'stack'>) =>
  createHash('sha256')
    .update(`${e.message.replace(/\b[A-Za-z0-9_-]{20,}\b/g, '<id>').replace(/\d+/g, '<n>').slice(0, 300)}|${(e.stack ?? '').split('\n').find((l) => l.trim().startsWith('at ') && !l.includes('node_modules'))?.replace(/:\d+:\d+\)?$/, '') ?? ''}`)
    .digest('hex')

export async function flush(db: Db) {
  const batch = buffer.splice(0, 500)
  for (const e of batch) {
    let group: string | null = null
    // A 5xx answer is an error even when nothing else logged one; if something did, that line already has the group.
    const counted = e.kind === 'request' && !!e.requestId && (await db.query('select 1 from server_logs where request_id = $1 and group_id is not null limit 1', [e.requestId])).rows.length > 0
    if (e.level === 'error' && !counted) {
      const r = await db.query(
        `insert into error_groups (fingerprint, message, place, stack, first_seen, last_seen) values ($1,$2,$3,$4,$5,$5)
         on conflict (fingerprint) do update set count = error_groups.count + 1, last_seen = $5, status = 'open', place = coalesce($3, error_groups.place), stack = coalesce($4, error_groups.stack)
         returning id`,
        [fingerprint(e), e.message, e.path, e.stack, e.at],
      )
      group = r.rows[0]?.id ?? null
    }
    await db.query('insert into server_logs (at, level, kind, message, request_id, method, path, status, ms, meta, stack, group_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [e.at, e.level, e.kind, e.message, e.requestId, e.method, e.path, e.status, e.ms, JSON.stringify(e.meta), e.stack, group])
  }
}

/** Starts writing to the database; returns the function that stops and writes what is left. */
export function startLogSink(db: Db) {
  let busy = false
  let pruned = 0
  const tick = async () => {
    if (busy) return
    busy = true
    try {
      await flush(db)
      if (Date.now() - pruned > 3_600_000) {
        pruned = Date.now()
        await db.query(`delete from server_logs where at < now() - interval '${KEEP_DAYS} days'`)
      }
    } catch (e) {
      // Printed, not logged: logging it would feed this same queue.
      process.stderr.write(`log sink: ${(e as Error).message}\n`)
    } finally {
      busy = false
    }
  }
  const timer = setInterval(tick, 2000)
  timer.unref()
  return async () => {
    clearInterval(timer)
    await tick()
  }
}

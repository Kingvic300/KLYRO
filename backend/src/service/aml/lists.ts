/**
 * The sanctions lists Nigerian law names: the UN Security Council Consolidated List and the Nigeria Sanctions List.
 * Both are kept in Postgres and fetched again each day. Nigeria's can also be pasted in by staff when its site is down.
 */
import type { Ctx } from '../../configuration/context'
import { bad, unavailable } from '../../exception/errors'
import { tx } from '../../data/db'
import type { Listed, ListedName } from './names'

export const LISTS = { un: 'UN Security Council Consolidated List', ng: 'Nigeria Sanctions List' } as const
export type ListId = keyof typeof LISTS
const AGAIN_MS = 20 * 3600_000
const RETRY_MS = 50 * 60_000
type Entry = Omit<Listed, 'list'>

const text = (s: string) =>
  s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
const tag = (xml: string, name: string) => text(new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1] ?? '')
const blocks = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'g'))].map((m) => m[1]!)

/** Reads the UN's XML file. */
export function parseUn(xml: string): Entry[] {
  const read = (kind: Entry['kind'], el: string): Entry[] =>
    blocks(xml, el).flatMap((b) => {
      const name = ['FIRST_NAME', 'SECOND_NAME', 'THIRD_NAME', 'FOURTH_NAME'].map((t) => tag(b, t)).filter(Boolean).join(' ')
      const ref = tag(b, 'DATAID')
      if (!name || !ref) return []
      const aliases: ListedName[] = blocks(b, `${el}_ALIAS`).flatMap((a) => tag(a, 'ALIAS_NAME').split(';').map((n) => ({ name: n.trim(), low: tag(a, 'QUALITY').toLowerCase() === 'low' }))).filter((a) => a.name)
      const births = blocks(b, 'INDIVIDUAL_DATE_OF_BIRTH').map((d) => {
        const y = Number(tag(d, 'YEAR') || tag(d, 'DATE').slice(0, 4))
        const [from, to] = [Number(tag(d, 'FROM_YEAR')), Number(tag(d, 'TO_YEAR'))]
        if (y > 1900) return [y]
        return from > 1900 && to >= from && to - from < 40 ? Array.from({ length: to - from + 1 }, (_, i) => from + i) : []
      })
      // One birth date with no year means any year could be theirs.
      return [{ ref, kind, name, names: [{ name }, ...aliases], born: births.every((x) => x.length) ? births.flat() : [] }]
    })
  return [...read('person', 'INDIVIDUAL'), ...read('entity', 'ENTITY')]
}

async function get(ctx: Ctx, url: string) {
  const r = await ctx.fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; Klyro)' }, signal: AbortSignal.timeout(90_000) })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r
}

/** Nigeria's list from its public API: one register of keys, then a record with every name for each. */
async function fetchNg(ctx: Ctx): Promise<Entry[]> {
  const base = ctx.cfg.SANCTIONS_NG_URL.replace(/\/$/, '')
  const reg = (await (await get(ctx, `${base}/register?lists=NG-NIGSAC&pageSize=200`)).json()) as { pages?: number; rows?: { key?: string }[] }
  if (!Array.isArray(reg.rows) || (reg.pages ?? 1) !== 1) throw new Error('the register has a shape Klyro does not know')
  const out: Entry[] = []
  for (const row of reg.rows) {
    if (!row.key) throw new Error('a register row has no key')
    const s = (await (await get(ctx, `${base}/subjects/${encodeURIComponent(row.key)}`)).json()) as { records?: { id?: unknown; source?: string; entryType?: string; displayName?: string; names?: { fullNameRaw?: string }[] }[] }
    for (const r of s.records ?? []) {
      if (r.source !== 'NG-NIGSAC') continue
      const names = [...new Set([r.displayName, ...(r.names ?? []).map((n) => n.fullNameRaw)].filter((n): n is string => !!n && n !== '(FNU)'))].map((name) => ({ name }))
      if (names.length) out.push({ ref: String(r.id ?? row.key), kind: r.entryType === 'Entity' ? 'entity' : 'person', name: names[0]!.name, names, born: [] })
    }
  }
  return out
}

/** Replaces a list, in one step. Refuses one that is empty or lost more than half its names: that is a broken download. */
export async function save(ctx: Ctx, list: ListId, entries: Entry[], source: string, least = 1) {
  const had = Number((await ctx.db.query('select entries from sanctions_lists where list = $1', [list])).rows[0]?.entries ?? 0)
  const unique = [...new Map(entries.map((e) => [e.ref, e])).values()]
  if (unique.length < Math.max(least, had / 2)) throw new Error(`only ${unique.length} names were read, so the list was left as it was`)
  await tx(ctx.db, async (c) => {
    await c.query('delete from sanctions_entries where list = $1', [list])
    await c.query(
      `insert into sanctions_entries (list, ref, kind, name, names, born)
       select $1, x->>'ref', x->>'kind', x->>'name', x->'names', array(select jsonb_array_elements_text(x->'born')::int) from jsonb_array_elements($2::jsonb) x`,
      [list, JSON.stringify(unique)],
    )
    await c.query(
      `insert into sanctions_lists (list, entries, source, loaded_at, tried_at) values ($1,$2,$3,now(),now())
       on conflict (list) do update set entries = $2, source = $3, loaded_at = now(), tried_at = now(), error = null`,
      [list, unique.length, source],
    )
  })
  cache.delete(ctx)
  return unique.length
}

/** Nigeria's list, pasted by staff: one name a line, `reference | name | other name; other name | entity`. */
export async function paste(ctx: Ctx, raw: string, staff: string) {
  const entries = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l, i): Entry => {
    const [ref, name, others, kind] = l.split('|').map((x) => x.trim())
    if (!ref || !name) throw bad(`Line ${i + 1} needs a reference and a name: reference | name | other names`)
    return { ref, kind: /^entity$/i.test(kind ?? '') ? 'entity' : 'person', name, names: [{ name }, ...(others ?? '').split(';').map((n) => ({ name: n.trim() })).filter((n) => n.name)], born: [] }
  })
  if (new Set(entries.map((e) => e.ref)).size !== entries.length) throw bad('Two lines share a reference. Each needs its own.')
  try {
    return await save(ctx, 'ng', entries, `pasted by ${staff}`)
  } catch (e) {
    throw bad(`Not saved: ${(e as Error).message}.`)
  }
}

/** Fetches the lists that are due. Returns the ones that were loaded. */
export async function refreshLists(ctx: Ctx, force = false): Promise<ListId[]> {
  const state = new Map((await ctx.db.query('select * from sanctions_lists')).rows.map((r) => [r.list as string, r]))
  const loaded: ListId[] = []
  for (const list of Object.keys(LISTS) as ListId[]) {
    const s = state.get(list)
    const age = (d?: Date | null) => (d ? Date.now() - new Date(d).getTime() : Infinity)
    if (!force && (age(s?.loaded_at) < AGAIN_MS || age(s?.tried_at) < RETRY_MS)) continue
    try {
      if (list === 'un') await save(ctx, 'un', parseUn(await (await get(ctx, ctx.cfg.SANCTIONS_UN_URL)).text()), ctx.cfg.SANCTIONS_UN_URL, ctx.cfg.NODE_ENV === 'production' ? 300 : 1)
      else await save(ctx, 'ng', await fetchNg(ctx), ctx.cfg.SANCTIONS_NG_URL)
      loaded.push(list)
    } catch (e) {
      const why = (e as Error).message.slice(0, 200)
      ctx.log.warn({ list, err: why }, 'sanctions list not refreshed')
      await ctx.db.query('insert into sanctions_lists (list, tried_at, error) values ($1, now(), $2) on conflict (list) do update set tried_at = now(), error = $2', [list, why])
    }
  }
  return loaded
}

const cache = new WeakMap<Ctx, { at: number; all: Listed[] }>()
/** Every listed name. Refuses to answer before the UN list has loaded once: an unchecked order must not go through. */
export async function listed(ctx: Ctx): Promise<Listed[]> {
  const hit = cache.get(ctx)
  if (hit && Date.now() - hit.at < 60_000) return hit.all
  const all = (await ctx.db.query('select list, ref, kind, name, names, born from sanctions_entries')).rows as Listed[]
  if (!all.some((e) => e.list === 'un')) throw unavailable('Naira payments are starting up. Try again in a few minutes.', 'cashout_unavailable')
  cache.set(ctx, { at: Date.now(), all })
  return all
}

export async function listStates(ctx: Ctx) {
  const rows = new Map((await ctx.db.query('select * from sanctions_lists')).rows.map((r) => [r.list as string, r]))
  return (Object.keys(LISTS) as ListId[]).map((id) => {
    const r = rows.get(id)
    return { id, name: LISTS[id], entries: Number(r?.entries ?? 0), source: (r?.source as string | undefined) ?? null, loadedAt: r?.loaded_at ?? null, triedAt: r?.tried_at ?? null, error: (r?.error as string | undefined) ?? null }
  })
}

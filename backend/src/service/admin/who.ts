/** Who a record in the admin console is about, by name: every list and every record says it beside the address. */
import type { Ctx } from '../../configuration/context'

/** What the person called their wallet at sign-up: the label of its first device. Null for the names Klyro fills in itself. `a` is stellar_accounts. */
export const WALLET_NAME = `(select case when d.label in ('My Klyro wallet', 'First device', 'Recovered device', 'Recovered wallet', 'Synced sign-in') or d.label like 'Klyro (%' then null else nullif(trim(d.label), '') end
   from stellar_devices d where d.address = a.address order by d.added_at limit 1)`

export interface Subject {
  address?: unknown
  app_id?: unknown
  app_customer_ref?: unknown
}
const text = (v: unknown) => (typeof v === 'string' && v ? v : null)
const uniq = (v: (string | null)[]) => [...new Set(v.filter((x): x is string => !!x))]

/**
 * A name for each row, in order. An order an app opened belongs to the app's customer: the address on it is only where the app is
 * paid. Otherwise: the name on their NIN check or the one they gave to buy with naira, their Klyro ID, or what they called their wallet.
 */
export async function whoIs(ctx: Ctx, rows: Subject[]): Promise<(string | null)[]> {
  const addresses = uniq(rows.map((r) => text(r.address)))
  const apps = uniq(rows.map((r) => text(r.app_id)))
  if (!addresses.length && !apps.length) return rows.map(() => null)
  const [people, names, customers] = await Promise.all([
    ctx.db.query<{ address: string; who: string }>(
      `select a.address, coalesce(
          (select nullif(trim(concat_ws(' ', k.first_name, k.last_name)), '') from kyc k where k.address = a.address),
          (select nullif(trim(concat_ws(' ', l.first_name, l.last_name)), '') from linq_customers l where l.address = a.address),
          (select '@' || u.name from stellar_usernames u where u.address = a.address order by u.created_at desc limit 1),
          ${WALLET_NAME}, 'Unnamed wallet') as who
         from stellar_accounts a where a.address = any($1)`,
      [addresses],
    ),
    apps.length ? ctx.db.query<{ id: string; name: string }>('select id, name from dev_apps where id = any($1)', [apps]) : { rows: [] },
    apps.length
      ? ctx.db.query<{ app_id: string; customer_ref: string; who: string }>(`select app_id, customer_ref, trim(concat_ws(' ', first_name, last_name)) as who from connect_naira_customers where app_id = any($1) and customer_ref = any($2)`, [apps, uniq(rows.map((r) => text(r.app_customer_ref)))])
      : { rows: [] },
  ])
  const person = new Map(people.rows.map((p) => [p.address, p.who]))
  const app = new Map(names.rows.map((a) => [a.id, a.name]))
  const customer = new Map(customers.rows.map((c) => [`${c.app_id} ${c.customer_ref}`, c.who]))
  return rows.map((r) => {
    const name = app.get(text(r.app_id) ?? '')
    if (name) return `${customer.get(`${r.app_id} ${r.app_customer_ref}`) || (text(r.app_customer_ref) ? `Customer ${r.app_customer_ref}` : 'A customer')}, through ${name}`
    const address = text(r.address)
    return address ? (person.get(address) ?? 'Not a Klyro wallet') : null
  })
}

import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Db } from './db'

// MIGRATIONS_DIR: the Docker image bundles this file, so the folder is not where the source has it.
const DIR = process.env.MIGRATIONS_DIR ?? join(import.meta.dirname, '../../migrations')

/** Applies migrations/NNN_*.sql in order, each in its own transaction, once. */
export async function migrate(db: Db, log: (m: string) => void = () => {}) {
  await db.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())')
  const done = new Set((await db.query<{ name: string }>('select name from schema_migrations')).rows.map((r) => r.name))
  const files = (await readdir(DIR)).filter((f) => /^\d+_.*\.sql$/.test(f)).sort()
  for (const f of files) {
    if (done.has(f)) continue
    const sql = await readFile(join(DIR, f), 'utf8')
    const c = await db.connect()
    try {
      await c.query('BEGIN')
      await c.query(sql)
      await c.query('insert into schema_migrations (name) values ($1)', [f])
      await c.query('COMMIT')
      log(`applied ${f}`)
    } catch (e) {
      await c.query('ROLLBACK')
      throw new Error(`Migration ${f} failed: ${(e as Error).message}`)
    } finally {
      c.release()
    }
  }
}

/** Drops everything. Only for databases whose name ends in _test. */
export async function resetTestDb(db: Db) {
  const { rows } = await db.query<{ db: string }>('select current_database() as db')
  if (!rows[0].db.endsWith('_test')) throw new Error(`Refusing to reset ${rows[0].db}: not a _test database`)
  await db.query('drop schema public cascade; create schema public;')
}

/** The first-party (web app) sponsor, with the configured default caps. */
export async function seedDefaultSponsor(db: Db, caps: { maxFee: number; perUser: number; perApp: number; lamportsPerApp: bigint }) {
  await db.query(
    `insert into sponsors (name, is_default, max_fee_lamports, daily_tx_per_user, daily_tx_per_app, daily_lamports_per_app)
     values ('klyro-web', true, $1, $2, $3, $4) on conflict (name) do nothing`,
    [caps.maxFee, caps.perUser, caps.perApp, caps.lamportsPerApp.toString()],
  )
}

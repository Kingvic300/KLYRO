/**
 * The migrations this build ships with, written into the bundle by scripts/docker-build.mjs. The server compares it with
 * what the database has applied and says so when it is behind (health, the daily summary and a log line at start).
 * Absent when run from source (dev, tests): then nothing is checked.
 */
declare const __MIGRATIONS__: string[] | undefined

export const EXPECTED_MIGRATIONS: string[] | null = typeof __MIGRATIONS__ !== 'undefined' ? __MIGRATIONS__ : null

/** The migrations this build expects that `applied` does not have, oldest first. */
export const missingMigrations = (applied: Iterable<string>, expected: string[] | null = EXPECTED_MIGRATIONS) => {
  if (!expected) return []
  const have = new Set(applied)
  return expected.filter((m) => !have.has(m)).sort()
}

/** Reads what the database has applied and compares. Null when the check is off or the database cannot be read. */
export async function migrationStatus(db: { query: (sql: string) => Promise<{ rows: { name: string }[] }> }) {
  if (!EXPECTED_MIGRATIONS) return null
  try {
    const { rows } = await db.query('select name from schema_migrations')
    const missing = missingMigrations(rows.map((r) => r.name))
    return { expected: EXPECTED_MIGRATIONS.length, missing }
  } catch {
    return null
  }
}

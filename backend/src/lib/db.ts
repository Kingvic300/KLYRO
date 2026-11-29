import pg from 'pg'

// int8 and numeric come back as strings; parse bigint explicitly where needed. Never floats for money.
export type Db = pg.Pool
export type Tx = pg.PoolClient

export function createDb(url: string, max = 10) {
  const pool = new pg.Pool({ connectionString: url, max, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000 })
  pool.on('error', () => {
    /* idle client errors are surfaced by the next query */
  })
  return pool
}

/** Runs `fn` in a transaction. Rolls back on any error. */
export async function tx<T>(db: Db, fn: (c: Tx) => Promise<T>): Promise<T> {
  const c = await db.connect()
  try {
    await c.query('BEGIN')
    const out = await fn(c)
    await c.query('COMMIT')
    return out
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    c.release()
  }
}

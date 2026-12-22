/** Runs once before the Stellar tests: brings the test database up to date, so a new, empty one works. */
import { createDb } from '../../src/data/db'
import { migrate } from '../../src/data/migrate'

export default async function setup() {
  const db = createDb(process.env.TEST_DATABASE_URL ?? 'postgres://localhost/klyro_test')
  try {
    await db.query('select 1')
  } catch (e) {
    // The tests that need no database still run; the others say what they are missing.
    console.warn(`No test database (${(e as Error).message}). Set TEST_DATABASE_URL to run every test.`)
    await db.end()
    return
  }
  try {
    await migrate(db)
  } finally {
    await db.end()
  }
}

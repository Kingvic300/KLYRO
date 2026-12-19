/** Stuck money is found against the real tables, and staff hear about each stuck order once. */
import pg from 'pg'
import { afterAll, describe, expect, it } from 'vitest'
const { findStuck, stuckTick } = await import('../../src/service/admin/stuck')

const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL ?? 'postgres://localhost/klyro_test' })
afterAll(() => db.end())

describe('stuck payments', () => {
  it('reads every table it watches without error', async () => {
    await expect(findStuck({ db } as never)).resolves.toBeInstanceOf(Array)
  })

  it('emails staff once per stuck order', async () => {
    const seen = new Set<string>()
    const sent: unknown[] = []
    const ctx = {
      cfg: { ADMIN_ORIGINS: ['https://admin.test'], APP_URL: 'https://app.test', STAFF_EMAILS: ['ops@test'] },
      db: {
        query: async (sql: string) =>
          /staff_emails/.test(sql) ? { rows: [] } : /from bridge_orders\s+where status in/.test(sql) ? { rows: [{ id: 'brg_1', what: 'Send to sol still processing', since: new Date() }] } : { rows: [] },
      },
      redis: { set: async (k: string) => (seen.has(k) ? null : (seen.add(k), 'OK')), del: async () => 1 },
      email: { send: async (m: unknown) => void sent.push(m) },
      log: { warn() {} },
    } as never
    expect(await stuckTick(ctx)).toEqual({ told: 1 })
    expect(await stuckTick(ctx)).toEqual({ told: 0 })
    expect(sent).toHaveLength(1)
  })
})

/** A wallet's own notes and tags on payments: saved, changed, removed when emptied, and never seen by another wallet. */
import pg from 'pg'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
const { PaymentNotesService, notePut } = await import('../../src/service/payment-notes.service')

const db = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL ?? 'postgres://localhost/klyro_test' })
const svc = new PaymentNotesService({ db } as never)
const A = 'CNOTESA'
const B = 'CNOTESB'

describe('payment notes', () => {
  beforeEach(async () => {
    await db.query('delete from payment_notes where address = any($1)', [[A, B]])
  })
  afterAll(() => db.end())

  it('saves a reference and a tag, and changes them', async () => {
    await svc.put(A, 'evt_1', notePut.parse({ note: 'December rent', tag: 'Rent' }))
    await svc.put(A, 'evt_1', notePut.parse({ note: 'December rent, flat 3', tag: 'Rent' }))
    expect((await svc.list(A)).items).toMatchObject([{ id: 'evt_1', note: 'December rent, flat 3', tag: 'Rent' }])
  })

  it('removes the note when both are emptied', async () => {
    await svc.put(A, 'evt_1', notePut.parse({ note: 'x' }))
    await svc.put(A, 'evt_1', notePut.parse({ note: '', tag: '' }))
    expect((await svc.list(A)).items).toEqual([])
  })

  it('keeps each wallet to its own notes', async () => {
    await svc.put(A, 'evt_1', notePut.parse({ note: 'mine' }))
    expect((await svc.list(B)).items).toEqual([])
  })

  it('refuses a tag with symbols and a reference over 140 characters', () => {
    expect(() => notePut.parse({ tag: '<script>' })).toThrow()
    expect(() => notePut.parse({ note: 'x'.repeat(141) })).toThrow()
  })
})

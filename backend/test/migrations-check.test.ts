import { describe, expect, it } from 'vitest'
import { missingMigrations } from '../src/data/expected-migrations'

describe('missingMigrations', () => {
  const shipped = ['001_a.sql', '002_b.sql', '003_c.sql']
  it('is empty when the database has them all, even with extras', () => {
    expect(missingMigrations(['001_a.sql', '002_b.sql', '003_c.sql', '004_future.sql'], shipped)).toEqual([])
  })
  it('lists what this release ships that the database lacks, in order', () => {
    expect(missingMigrations(['001_a.sql'], shipped)).toEqual(['002_b.sql', '003_c.sql'])
    expect(missingMigrations(['001_a.sql', '003_c.sql'], shipped)).toEqual(['002_b.sql'])
  })
  it('checks nothing when the build did not embed a list (dev and tests)', () => {
    expect(missingMigrations([], null)).toEqual([])
  })
})

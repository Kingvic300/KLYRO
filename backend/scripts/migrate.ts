/** npm run migrate [-- --reset]   (reset only works on *_test databases) */
import { loadConfig } from '../src/config'
import { createDb } from '../src/lib/db'
import { migrate, resetTestDb, seedDefaultSponsor } from '../src/lib/migrate'

const cfg = loadConfig()
const db = createDb(cfg.DATABASE_URL)
if (process.argv.includes('--reset')) await resetTestDb(db)
await migrate(db, console.log)
await seedDefaultSponsor(db, { maxFee: cfg.SPONSOR_MAX_FEE_LAMPORTS, perUser: cfg.SPONSOR_DAILY_TX_PER_USER, perApp: cfg.SPONSOR_DAILY_TX_PER_APP, lamportsPerApp: cfg.SPONSOR_DAILY_LAMPORTS_PER_APP })
console.log('migrations up to date')
await db.end()

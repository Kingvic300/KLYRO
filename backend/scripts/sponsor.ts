/** npm run sponsor -- <name>   Creates a sponsor (default caps) and prints its first admin+relay key ONCE. */
import { loadConfig } from '../src/configuration/config'
import { createDb } from '../src/data/db'
import { createAppKey } from '../src/service/sponsor/appkeys'

const name = process.argv[2]
if (!name || !/^[a-z0-9-]{3,40}$/.test(name)) throw new Error('usage: npm run sponsor -- <name: a-z 0-9 ->')
const cfg = loadConfig()
const db = createDb(cfg.DATABASE_URL)
const { rows } = await db.query(
  `insert into sponsors (name, max_fee_lamports, daily_tx_per_user, daily_tx_per_app, daily_lamports_per_app) values ($1,$2,$3,$4,$5) returning id`,
  [name, cfg.SPONSOR_MAX_FEE_LAMPORTS, cfg.SPONSOR_DAILY_TX_PER_USER, cfg.SPONSOR_DAILY_TX_PER_APP, cfg.SPONSOR_DAILY_LAMPORTS_PER_APP.toString()],
)
const k = await createAppKey(db, Number(rows[0].id), ['relay', 'sponsor:admin'], 'initial')
console.log(`sponsor ${name} created. App key (shown once, store it in your secret manager):\n${k.key}`)
await db.end()

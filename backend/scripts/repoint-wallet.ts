/**
 * Moves a person's off-chain records from an old Stellar wallet to their new one, for the passkey
 * domain move (klyro-w48l.vercel.app -> klyro.usestakesync.xyz). A passkey only works on the domain
 * it was made on and the account contract pins that domain, so each person makes a new wallet on
 * the new domain and sends their funds across; this script then carries their profile over.
 *
 *   npm run repoint -w backend -- <OLD_ADDRESS> <NEW_ADDRESS>            dry run (default)
 *   npm run repoint -w backend -- <OLD_ADDRESS> <NEW_ADDRESS> --apply    one transaction
 *
 * Moved: email, avatar, phone, username (and its orders), KYC, Linq customer, deposit memo,
 * fees owed, developer account/apps/balance, order and payment history, open payment requests.
 * Kept on the old wallet: chain-bound rows (account, devices, security events, incoming
 * transfers, deposits, activations). A one-per-wallet row the new wallet already has is skipped
 * and reported, never overwritten. Refuses while the old wallet has orders still in flight.
 */
import pg from 'pg'

const [OLD, NEW] = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const APPLY = process.argv.includes('--apply')
const isAddr = (a?: string) => !!a && /^C[A-Z2-7]{55}$/.test(a)
if (!isAddr(OLD) || !isAddr(NEW) || OLD === NEW) {
  console.error('usage: repoint-wallet <OLD_C_ADDRESS> <NEW_C_ADDRESS> [--apply]')
  process.exit(2)
}

/** Rows that can only exist once per wallet: move only if the new wallet has none. */
const ONE_PER_WALLET: [table: string, col: string][] = [
  ['stellar_emails', 'address'],
  ['stellar_avatars', 'address'],
  ['stellar_phones', 'address'],
  ['stellar_usernames', 'address'],
  ['kyc', 'address'],
  ['linq_customers', 'address'],
  ['stellar_deposit_memos', 'address'],
  ['stellar_fees_owed', 'address'],
  ['dev_accounts', 'address'],
  ['dev_balances', 'owner'],
]

/** One-per-wallet rows where the new wallet's row may be replaced when it is unverified and the
 * old one is verified. The SQL says when a row (`$row`) counts as verified. */
const UNVERIFIED_REPLACEABLE: [table: string, verified: string][] = [
  ['linq_customers', '$row.verified_at is not null'],
  ['kyc', '($row.nin_hash is not null or $row.nin_at is not null)'],
]

/** Plain references: every row moves. */
const MANY: [table: string, col: string, where?: string][] = [
  ['username_orders', 'address'],
  ['username_orders', 'paid_by'],
  ['dev_apps', 'owner'],
  ['dev_apps', 'settlement_address'],
  ['dev_access_requests', 'redeemed_by'],
  ['cashout_orders', 'address'],
  ['onramp_orders', 'address'],
  ['payment_requests', 'paid_by'],
  ['payment_requests', 'payer_address'],
  // Requests still waiting for money must pay into the new wallet; paid ones stay as history.
  ['payment_requests', 'to_address', `status = 'open'`],
]

/** Orders still moving money for the old wallet: finish or let them expire first. */
const IN_FLIGHT: [table: string, final: string[]][] = [
  ['cashout_orders', ['success', 'refunded', 'failed', 'expired']],
  ['onramp_orders', ['delivered', 'failed', 'expired', 'refunded']],
]

const q = (s: string) => `"${s}"`
const db = new pg.Client({ connectionString: process.env.DATABASE_URL })
await db.connect()
try {
  const accounts = await db.query<{ address: string; network: string; created_at: Date }>(
    'select address, network, created_at from stellar_accounts where address = any($1)',
    [[OLD, NEW]],
  )
  const old = accounts.rows.find((r) => r.address === OLD)
  const neu = accounts.rows.find((r) => r.address === NEW)
  if (!old || !neu) throw new Error(`${!old ? 'old' : 'new'} wallet is not a Klyro account`)
  if (old.network !== neu.network) throw new Error(`networks differ: ${old.network} vs ${neu.network}`)
  if (neu.created_at <= old.created_at) throw new Error('the new wallet is older than the old one: arguments swapped?')

  for (const [t, final] of IN_FLIGHT) {
    const r = await db.query(`select id, status from ${q(t)} where address = $1 and not (status = any($2))`, [OLD, final])
    if (r.rowCount) throw new Error(`${t} still in flight for the old wallet: ${r.rows.map((x) => `${x.id}(${x.status})`).join(', ')}`)
  }

  await db.query('begin')
  const report: string[] = []
  // NIN identity: a failed verification attempt on the new wallet leaves an unverified row behind,
  // and the NIN can never verify the new wallet (Klyro keeps one NIN per wallet; Linq refuses a NIN
  // already on another customer_ref). The verified row wins: it carries the customer_ref Linq knows.
  for (const [t, verified] of UNVERIFIED_REPLACEABLE) {
    const r = await db.query(
      `delete from ${q(t)} n where n.address = $2 and not (${verified.replaceAll('$row', 'n')})
         and exists (select 1 from ${q(t)} o where o.address = $1 and ${verified.replaceAll('$row', 'o')})`,
      [OLD, NEW],
    )
    if (r.rowCount) report.push(`replaced the new wallet's unverified ${t} row with the verified one`)
  }
  for (const [t, c] of ONE_PER_WALLET) {
    const has = await db.query(`select 1 from ${q(t)} where ${q(c)} = $1`, [NEW])
    if (has.rowCount) {
      const left = await db.query(`select 1 from ${q(t)} where ${q(c)} = $1`, [OLD])
      if (left.rowCount) report.push(`SKIPPED ${t}: the new wallet already has one (old row left in place)`)
      continue
    }
    const r = await db.query(`update ${q(t)} set ${q(c)} = $2 where ${q(c)} = $1`, [OLD, NEW])
    if (r.rowCount) report.push(`moved ${t}.${c}: ${r.rowCount}`)
  }
  for (const [t, c, where] of MANY) {
    const r = await db.query(`update ${q(t)} set ${q(c)} = $2 where ${q(c)} = $1${where ? ` and ${where}` : ''}`, [OLD, NEW])
    if (r.rowCount) report.push(`moved ${t}.${c}${where ? ` (${where})` : ''}: ${r.rowCount}`)
  }
  await db.query(APPLY ? 'commit' : 'rollback')
  console.log(`${APPLY ? 'APPLIED' : 'DRY RUN (rolled back; add --apply)'}  ${OLD} -> ${NEW}`)
  console.log(report.length ? report.map((l) => `  ${l}`).join('\n') : '  nothing to move')
} catch (e) {
  await db.query('rollback').catch(() => {})
  console.error(`refused: ${(e as Error).message}`)
  process.exitCode = 1
} finally {
  await db.end()
}

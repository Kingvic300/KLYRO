import type { Db, Tx } from './db'

/** Append-only audit trail (the table rejects UPDATE and DELETE). Never put secrets in `detail`. */
export async function audit(db: Db | Tx, e: { actor: string; action: string; target?: string; network?: string; detail?: Record<string, unknown>; ipHash?: string }) {
  await db.query('insert into audit_log (actor, action, target, network, detail, ip_hash) values ($1,$2,$3,$4,$5,$6)', [
    e.actor,
    e.action,
    e.target ?? null,
    e.network ?? null,
    e.detail ? JSON.stringify(e.detail) : null,
    e.ipHash ?? null,
  ])
}

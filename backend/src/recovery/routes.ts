import { Router } from '../http/router'
import { z } from 'zod'
import type { Ctx, Env } from '../context'
import { assertionSchema, body, limit, requireSession } from '../lib/http'
import { decodeB64, isAddress, sha256 } from '../lib/encoding'
import { ApiError, bad, notFound } from '../lib/errors'
import { toAssertion } from '../auth/routes'
import { readOnchain } from '../accounts/registry'
import { approve, emailGuardianApprove, emailGuardianStart, getRecovery, openRecovery, refresh, view, type RecoveryRow } from './recovery'
import { publicJob, relay, relaySchema } from '../relayer/relayer'
import { rateLimit } from '../lib/ratelimit'

const key33 = z.string().refine((s) => {
  try {
    const b = decodeB64(s)
    return b.length === 33 && (b[0] === 2 || b[0] === 3)
  } catch {
    return false
  }
}, 'must be a 33-byte compressed P-256 key')

export function recoveryRoutes(ctx: Ctx) {
  const r = new Router<Env>()
  const load = async (id: string): Promise<RecoveryRow> => {
    const row = await getRecovery(ctx, id)
    if (!row) throw notFound('No such recovery request.')
    return refresh(ctx, row)
  }

  /** On-chain recovery settings a new device needs to sign the request (all public on-chain data). */
  r.get('/state', limit(ctx, 'recovery-state', 30, 60), async (c) => {
    const account = c.req.query('account') ?? ''
    if (!isAddress(account)) throw bad('account must be an address.', 'invalid_address')
    const chain = ctx.chains[c.get('network')]!
    const o = await readOnchain(chain, account)
    if (!o) throw notFound('No such account on-chain.')
    return c.json({ account, epoch: o.recoveryEpoch, guardians: o.guardians, threshold: o.recoveryThreshold, timelockSecs: o.recoveryTimelockSecs, programId: chain.net.programId, chainId: chain.net.chainId, rpId: ctx.cfg.WEBAUTHN_RP_ID })
  })

  /** Opens a recovery request. No session (the owner lost their device); the new passkey must sign it. */
  r.post('/', limit(ctx, 'recovery-open', 5, 3600), async (c) => {
    const b = await body(c, z.object({ account: z.string().refine(isAddress, 'must be an address'), newSigner: z.object({ publicKey: key33, kind: z.enum(['webauthn', 'browser']), credentialId: z.string().regex(/^[A-Za-z0-9_-]{1,1024}$/) }), expiresAt: z.number().int().positive(), assertion: assertionSchema }))
    await rateLimit(ctx.redis, `recovery-open-acct:${b.account}`, 5, 86_400)
    const out = await openRecovery(ctx, c.get('network'), { ...b, assertion: toAssertion(b.assertion) }, c.get('ipHash'))
    return c.json(await view(ctx, out.row), out.replay ? 200 : 201)
  })

  /** Owner's own requests (alerts land here too). */
  r.get('/', requireSession(ctx), async (c) => {
    const { rows } = await ctx.db.query<RecoveryRow>(`select r.*, a.address from recovery_requests r join accounts a on a.id = r.account_id where r.account_id = $1 order by r.created_at desc limit 20`, [c.get('session').accountId])
    return c.json({ requests: await Promise.all(rows.map(async (x) => view(ctx, await refresh(ctx, x)))) })
  })

  /** Resolves an emailed cancel link. Read-only: cancelling still needs the owner's passkey. */
  r.get('/cancel-link/:token', limit(ctx, 'cancel-link', 30, 60), async (c) => {
    const { rows } = await ctx.db.query('select request_id from cancel_links where token_hash = $1 and expires_at > now()', [Buffer.from(sha256(c.req.param('token')))])
    if (!rows[0]) throw notFound('This link has expired.')
    return c.json(await view(ctx, await load(rows[0].request_id)))
  })

  r.get('/:id', limit(ctx, 'recovery-read', 60, 60), async (c) => c.json(await view(ctx, await load(c.req.param('id')))))

  /** A guardian's wallet signature over the request's approval message. */
  r.post('/:id/approve', limit(ctx, 'recovery-approve', 20, 60), async (c) => {
    const b = await body(c, z.object({ guardian: z.string().refine(isAddress, 'must be an address'), signature: z.string().min(1).max(200) }))
    const row = await load(c.req.param('id'))
    const sig = decodeB64(b.signature)
    return c.json(await view(ctx, await approve(ctx, row, b.guardian, sig, 'wallet')))
  })

  /** Email guardian: send a code to the account's verified address. Same answer whether or not one exists. */
  r.post('/:id/email/start', limit(ctx, 'recovery-email', 5, 3600), async (c) => {
    const row = await load(c.req.param('id'))
    await emailGuardianStart(ctx, row)
    return c.json({ sent: true, note: 'If this account has an email guardian, a code was sent to its verified address.' })
  })
  r.post('/:id/email/approve', limit(ctx, 'recovery-email-approve', 10, 3600), async (c) => {
    const b = await body(c, z.object({ code: z.string().max(12) }))
    const row = await load(c.req.param('id'))
    return c.json(await view(ctx, await emailGuardianApprove(ctx, row, b.code)))
  })

  /** Owner cancellation: a passkey-signed cancel_recovery action, relayed like any other. */
  r.post('/:id/cancel', requireSession(ctx), limit(ctx, 'relay', 30, 60, 'account'), async (c) => {
    const row = await load(c.req.param('id'))
    const s = c.get('session')
    if (Number(row.account_id) !== s.accountId) throw notFound('No such recovery request.')
    const input = await body(c, relaySchema)
    if (input.action.type !== 'cancel_recovery' || input.action.newPublicKey.replace(/=+$/, '') !== row.new_public_key || input.action.epoch !== row.epoch) throw new ApiError(400, 'invalid_request', 'The signed action must cancel this request.')
    const out = await relay(ctx, s, input, undefined, c.get('ipHash'))
    return c.json({ ...publicJob(out.job), replayed: out.replay || undefined }, out.replay ? 200 : 202)
  })
  return r
}

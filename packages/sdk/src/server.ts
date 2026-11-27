/**
 * Server-side helpers for a Klyro relayer (Node 20+ or any runtime with WebCrypto).
 * Re-checks every approval before your server pays a fee to submit it.
 */
import { fromB64 } from './bytes.js'
import { verifyAssertion, type Check, type PasskeyRecord } from './passkey.js'
import type { Approval } from './klyro.js'

export interface VerifyOptions {
  /** Origins your app is served from, e.g. ['https://app.example.com']. */
  origins: string[]
  rpId: string
  /** Signature counter last seen for this credential (0 if the authenticator has none). */
  signCount?: number
}

/** Runs the same seven checks the Klyro program runs on-chain. */
export async function verifyApproval(approval: Approval, opts: VerifyOptions): Promise<{ ok: boolean; checks: Check[]; message: Uint8Array }> {
  const rec: PasskeyRecord = { credentialId: approval.credentialId, publicKey: approval.publicKey, publicKeySpki: '', rpId: opts.rpId, label: '', createdAt: 0, signCount: opts.signCount ?? 0 }
  const message = fromB64(approval.message)
  const assertion = {
    challenge: new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(message))),
    authenticatorData: fromB64(approval.authenticatorData),
    clientDataJSON: fromB64(approval.clientDataJSON),
    signatureRaw: fromB64(approval.signature),
    signatureDer: new Uint8Array(),
    credentialId: approval.credentialId,
  }
  let best: Check[] = []
  for (const origin of opts.origins) {
    const checks = await verifyAssertion(rec, assertion, { origin })
    if (checks.every((c) => c.ok)) return { ok: true, checks, message }
    best = checks
  }
  return { ok: false, checks: best, message }
}

export interface RelayerOptions extends Omit<VerifyOptions, 'signCount'> {
  /** Transactions per account per day you are willing to pay for. */
  dailyTxPerAccount?: number
  /** Build, sign as fee payer and send the Solana transaction. Return its signature. */
  submit: (input: { account: string; message: Uint8Array; approval: Approval }) => Promise<string>
}

/** Minimal relayer: verify, enforce a daily cap per account, then hand off to `submit`. */
export class Relayer {
  private used = new Map<string, { day: string; n: number }>()
  private seen = new Map<string, unknown>()
  constructor(private opts: RelayerOptions) {}

  async relay(body: { account: string; approval: Approval; idempotencyKey: string }) {
    const prior = this.seen.get(body.idempotencyKey)
    if (prior) return prior as { status: 200; body: unknown }
    const v = await verifyApproval(body.approval, this.opts)
    if (!v.ok) return { status: 400, body: { error: 'The approval did not verify.', code: 'signature_mismatch', checks: v.checks } }
    const day = new Date().toISOString().slice(0, 10)
    const u = this.used.get(body.account)
    const n = u?.day === day ? u.n : 0
    if (n >= (this.opts.dailyTxPerAccount ?? 25)) return { status: 429, body: { error: 'Daily sponsored limit reached.', code: 'sponsor_cap_reached' } }
    const signature = await this.opts.submit({ account: body.account, message: v.message, approval: body.approval })
    this.used.set(body.account, { day, n: n + 1 })
    const out = { status: 200 as const, body: { status: 'submitted', signature } }
    this.seen.set(body.idempotencyKey, out)
    return out
  }
}

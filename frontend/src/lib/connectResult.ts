/**
 * Errors Klyro Connect reports to the app that opened it, as { code, message }. Every request gets
 * exactly one klyro:result: a result, or one of these.
 *
 *   cancelled              closed or cancelled before finishing
 *   declined               the person declined: the Decline button, or the passkey prompt
 *   passkey_not_on_phone   a password manager answered instead of the phone (wallet creation)
 *   no_wallet              no Klyro wallet uses the passkey picked to sign in
 *   request_not_found / request_paid / request_expired / request_cancelled   a payment request that can't be paid
 *   payout_refunded / payout_failed     a cash-out was paid for but could not start (Klyro refunded it)
 *   bank_lookup_failed     the bank account could not be verified
 *   anything else          the Klyro server's own error code, or `failed`
 */
import { StellarError } from './stellar'

export interface ConnectProblem {
  code: string
  message: string
}

export function problemOf(e: unknown, fallback = 'failed'): ConnectProblem {
  const err = e as { name?: string; code?: string; message?: string; status?: number } | null
  if (err?.name === 'NotAllowedError') return { code: 'declined', message: 'The fingerprint or face check was declined or timed out.' }
  if (err?.name === 'NotOnPhone') return { code: 'passkey_not_on_phone', message: err.message ?? 'The fingerprint or face sign-in was saved in a password manager, not on a phone.' }
  if (err instanceof StellarError) return { code: err.code || fallback, message: err.message }
  return { code: fallback, message: err?.message || 'Something went wrong in Klyro Connect.' }
}

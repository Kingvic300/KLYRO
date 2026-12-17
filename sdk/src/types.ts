/** Types for the Solana client's account, policy and stored state. */
import type { PasskeyRecord } from './passkey.js'

export interface Account {
  address: string
  vault: string
  bump: number
  signer: PasskeyRecord & { kind: 'webauthn' | 'browser' }
}

export interface Policy {
  perTxUsd: number
  dailyUsd: number
  allowNewRecipients: boolean
}

/** Local mirror of on-chain settings, used for early, readable risk checks. */
export interface WalletState {
  policy: Policy
  sponsored: boolean
  guardians: { address: string; label: string }[]
  threshold: number
  timelockHours: number
  knownRecipients: string[]
  spent: { at: number; usd: number }[]
}

export const DEFAULT_STATE: WalletState = {
  policy: { perTxUsd: 200, dailyUsd: 500, allowNewRecipients: true },
  sponsored: true,
  guardians: [],
  threshold: 2,
  timelockHours: 48,
  knownRecipients: [],
  spent: [],
}

/** Where the SDK keeps account metadata and local state. */
export interface Storage {
  get(key: string): string | null | Promise<string | null>
  set(key: string, value: string): void | Promise<void>
  remove(key: string): void | Promise<void>
}

export const memoryStorage = (): Storage => {
  const m = new Map<string, string>()
  return { get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v), remove: (k) => void m.delete(k) }
}
export const browserStorage = (): Storage => ({
  get: (k) => localStorage.getItem(k),
  set: (k, v) => localStorage.setItem(k, v),
  remove: (k) => localStorage.removeItem(k),
})

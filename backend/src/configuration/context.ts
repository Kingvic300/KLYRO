import type { Config, NetworkName } from './config'
import type { Db } from '../data/db'
import type { RedisClient } from '../data/redis'
import type { Chain } from '../gateway/solana/solana'
import type { Logger } from '../utils/log'
import type { GuardianKeyStore } from '../gateway/solana/signer'
import type { EmailProvider } from '../gateway/email'

/** Everything a module needs, passed explicitly (no globals) so tests can build isolated apps. */
export interface Ctx {
  cfg: Config
  db: Db
  redis: RedisClient
  chains: Partial<Record<NetworkName, Chain>>
  log: Logger
  /** Fetch for third-party providers (Jupiter, name RPC, Groq). Swappable in tests. */
  fetch: typeof fetch
  /** Email-guardian key store, or null when the email guardian is off. */
  guardians: GuardianKeyStore | null
  /** Email delivery, or null when email is off. */
  email: EmailProvider | null
}

export type AppKeyInfo = { id: string; sponsorId: number; scopes: string[] }

export interface SessionInfo {
  sessionId: string
  accountId: number
  address: string
  vault: string
  network: NetworkName
  credentialId: string
}

export type Env = { Variables: { requestId: string; session: SessionInfo; network: NetworkName; ipHash: string; appKey: AppKeyInfo | null } }

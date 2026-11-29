import type { Config, NetworkName } from './config'
import type { Db } from './lib/db'
import type { RedisClient } from './lib/redis'
import type { Chain } from './chain/solana'
import type { Logger } from './lib/log'
import type { GuardianKeyStore } from './chain/signer'
import type { EmailProvider } from './notify/email'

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

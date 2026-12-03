/** Builds the runtime context. Used by the server, the tests and the demo, so all run the same wiring. */
import type { Config } from './config'
import type { Ctx } from './context'
import { createDb } from '../data/db'
import { createRedis } from '../data/redis'
import { log } from '../utils/log'
import { createChain } from '../gateway/solana/solana'
import { AwsKmsGuardianStore, awsKms, LocalDevGuardianStore, type KmsLike } from '../gateway/solana/signer'
import { BrevoProvider, ConsoleProvider, ResendProvider, type EmailProvider } from '../gateway/email'

export async function buildCtx(cfg: Config, o: { fetch?: typeof fetch; kms?: KmsLike; email?: EmailProvider | null } = {}): Promise<Ctx> {
  const db = createDb(cfg.DATABASE_URL, cfg.PG_POOL_MAX ?? (cfg.SERVERLESS ? 3 : 10))
  const redis = createRedis(cfg.REDIS_URL)
  await redis.connect().catch((e) => log.warn({ err: e.message }, 'redis not reachable; routes that need it fail closed'))
  const kms = cfg.PAYMASTER_SIGNER === 'aws-kms' || cfg.GUARDIAN_SIGNER === 'aws-kms' ? (o.kms ?? awsKms(cfg.AWS_REGION)) : undefined
  const chains = Object.fromEntries(await Promise.all(Object.values(cfg.networks).map(async (n) => [n!.name, await createChain(n!, cfg.PAYMASTER_SIGNER, kms)])))
  const guardians = cfg.GUARDIAN_SIGNER === 'aws-kms' ? new AwsKmsGuardianStore(kms!) : cfg.GUARDIAN_SIGNER === 'local' ? new LocalDevGuardianStore(cfg.GUARDIAN_KEY_DIR) : null
  const email = o.email !== undefined ? o.email : cfg.EMAIL_PROVIDER === 'resend' ? new ResendProvider(cfg.EMAIL_API_KEY!, cfg.EMAIL_FROM) : cfg.EMAIL_PROVIDER === 'brevo' ? new BrevoProvider(cfg.EMAIL_API_KEY!, cfg.EMAIL_FROM) : cfg.EMAIL_PROVIDER === 'console' ? new ConsoleProvider() : null
  return { cfg, db, redis, chains, log, fetch: o.fetch ?? globalThis.fetch, guardians, email }
}

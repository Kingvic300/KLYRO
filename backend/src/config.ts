/**
 * Typed, validated configuration. Every network the API serves is defined here by the
 * server; the X-Network header can only pick one of these, never supply an RPC URL,
 * program ID or key.
 */
import { z } from 'zod'
import { CHAIN_IDS } from '@klyro/sdk/protocol'

const bool = z.enum(['0', '1', 'true', 'false']).transform((v) => v === '1' || v === 'true')
const csv = z.string().transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean))
const int = z.coerce.number().int().nonnegative()
const big = z.string().regex(/^\d+$/).transform((s) => BigInt(s))

const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(8787),
  HOST: z.string().default('127.0.0.1'),
  CORS_ALLOWED_ORIGINS: csv.default(['http://localhost:5180']),
  /** Origins accepted inside WebAuthn clientDataJSON. Defaults to CORS_ALLOWED_ORIGINS. */
  WEBAUTHN_ORIGINS: csv.optional(),
  WEBAUTHN_RP_ID: z.string().default('localhost'),
  /** Trust X-Forwarded-For (only behind a proxy you control). */
  TRUST_PROXY: bool.default(false),
  DATABASE_URL: z.string().default('postgres://localhost:5432/klyro_dev'),
  REDIS_URL: z.string().default('redis://127.0.0.1:6391/0'),
  WORKERS: bool.default(true),
  /** Serverless (Vercel): no background loops; workers run per request and from GET /v1/cron/tick. Set automatically when VERCEL is set. */
  SERVERLESS: bool.default(false),
  /** Bearer secret for GET /v1/cron/tick (Vercel Cron sends it). Unset = the route is off. */
  CRON_SECRET: z.string().min(16).optional(),
  /** Postgres pool size per instance. Defaults to 3 when SERVERLESS, else 10. */
  PG_POOL_MAX: z.coerce.number().int().min(1).max(100).optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Secret used to hash IPs in logs and audit records. */
  IP_HASH_SECRET: z.string().min(16).default('dev-only-ip-hash-secret-change-me'),

  DEVNET_RPC_URL: z.string().url().optional(),
  DEVNET_PROGRAM_ID: z.string().optional(),
  /** Chain domain the deployed program was built for: devnet (2) or localnet (3). */
  DEVNET_CHAIN: z.enum(['devnet', 'localnet']).default('devnet'),
  /** Path to a Solana keypair file, or the keypair JSON itself (a 64-number array), e.g. from a hosting secret. */
  DEVNET_PAYMASTER_KEYPAIR: z.string().optional(),
  DEVNET_USDC_MINT: z.string().optional(),
  MAINNET_ENABLED: bool.default(false),
  MAINNET_RPC_URL: z.string().url().optional(),
  MAINNET_PROGRAM_ID: z.string().optional(),
  MAINNET_USDC_MINT: z.string().optional(),

  /** local = development key file (refused in production and on mainnet); aws-kms = AWS KMS Ed25519 key. */
  PAYMASTER_SIGNER: z.enum(['local', 'aws-kms', 'none']).default('local'),
  DEVNET_PAYMASTER_KMS_KEY_ID: z.string().optional(),
  MAINNET_PAYMASTER_KMS_KEY_ID: z.string().optional(),
  AWS_REGION: z.string().optional(),
  /** Email-guardian keys: local = dev key files under GUARDIAN_KEY_DIR; aws-kms = one KMS key per account. */
  GUARDIAN_SIGNER: z.enum(['local', 'aws-kms', 'none']).default('local'),
  GUARDIAN_KEY_DIR: z.string().default('.keys/guardians'),
  /** resend = Resend API; console = print emails to stdout (development only); none = email off. */
  EMAIL_PROVIDER: z.enum(['resend', 'console', 'none']).default('none'),
  EMAIL_FROM: z.string().default('Klyro <alerts@klyro.local>'),
  /** Secret mixed into email-code digests. */
  OTP_PEPPER: z.string().min(16).default('dev-only-otp-pepper-change-me'),
  /** Public URL of the web app, for links in emails. */
  APP_URL: z.string().url().default('http://localhost:5180'),
  /** Bearer token for GET /v1/metrics. Unset = metrics endpoint off. */
  METRICS_TOKEN: z.string().min(16).optional(),
  /** Naira rails. Every live rail stays off unless explicitly enabled AND a verified provider adapter exists. */
  LINQ_ENABLED: bool.default(false),
  LINQ_WEBHOOK_SECRET: z.string().optional(),
  SPONSOR_MAX_FEE_LAMPORTS: int.default(50_000),
  SPONSOR_DAILY_TX_PER_USER: int.default(25),
  SPONSOR_DAILY_TX_PER_APP: int.default(1000),
  SPONSOR_DAILY_LAMPORTS_PER_APP: big.default(500_000_000n),
  /** Refuse to sponsor when the paymaster balance drops below this. */
  PAYMASTER_MIN_BALANCE_LAMPORTS: big.default(50_000_000n),
  /** Log an alert below this (PRD: 1 SOL). */
  PAYMASTER_ALERT_LAMPORTS: big.default(1_000_000_000n),
  MAX_PRIORITY_MICROLAMPORTS: int.default(200_000),
  /** Max rent the paymaster may pay to create one smart account. */
  MAX_CREATE_RENT_LAMPORTS: int.default(10_000_000),
  /** Sponsored account creations allowed per IP per day. */
  CREATE_PER_IP_PER_DAY: int.default(5),

  NAME_RPC_URL: z.string().url().default('https://api.mainnet-beta.solana.com'),
  JUPITER_PRICE_URL: z.string().url().default('https://lite-api.jup.ag/price/v3'),

  GROQ_API_KEY: z.string().optional(),
  GROQ_MODEL: z.string().default('llama-3.3-70b-versatile'),
  GROQ_MODELS: z.string().optional(),
  LINQ_API_KEY: z.string().optional(),
  EMAIL_API_KEY: z.string().optional(),
  MOCK: bool.default(false),
  NAIRA_MOCK: bool.default(false),
})

export type NetworkName = 'devnet' | 'mainnet'

export interface NetworkConfig {
  name: NetworkName
  rpcUrl: string
  programId: string
  chainId: number
  usdcMint?: string
  paymasterKeypair?: string
  paymasterKmsKeyId?: string
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  // Hosts such as Vercel force NODE_ENV=production; KLYRO_ENV states the intended mode explicitly.
  const merged = { ...env, NODE_ENV: env.KLYRO_ENV || env.NODE_ENV, SERVERLESS: env.SERVERLESS || (env.VERCEL ? '1' : '') }
  const parsed = Env.safeParse(Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== '' && v !== undefined)))
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
    throw new Error(`Invalid configuration: ${issues}`)
  }
  const e = parsed.data
  const networks: Partial<Record<NetworkName, NetworkConfig>> = {}
  if (e.DEVNET_RPC_URL && e.DEVNET_PROGRAM_ID) {
    networks.devnet = {
      name: 'devnet',
      rpcUrl: e.DEVNET_RPC_URL,
      programId: e.DEVNET_PROGRAM_ID,
      chainId: CHAIN_IDS[e.DEVNET_CHAIN],
      usdcMint: e.DEVNET_USDC_MINT,
      paymasterKeypair: e.DEVNET_PAYMASTER_KEYPAIR,
    }
  }
  if (e.MAINNET_ENABLED) {
    if (!e.MAINNET_RPC_URL || !e.MAINNET_PROGRAM_ID) throw new Error('MAINNET_ENABLED needs MAINNET_RPC_URL and MAINNET_PROGRAM_ID')
    if (e.PAYMASTER_SIGNER === 'local' || e.GUARDIAN_SIGNER === 'local') throw new Error('Refusing to start: development signers cannot be used on mainnet')
    networks.mainnet = { name: 'mainnet', rpcUrl: e.MAINNET_RPC_URL, programId: e.MAINNET_PROGRAM_ID, chainId: CHAIN_IDS.mainnet, usdcMint: e.MAINNET_USDC_MINT, paymasterKmsKeyId: e.MAINNET_PAYMASTER_KMS_KEY_ID }
  }
  if (networks.devnet) networks.devnet.paymasterKmsKeyId = e.DEVNET_PAYMASTER_KMS_KEY_ID
  if (e.NODE_ENV === 'production') {
    // Production fails closed: no development keys, consoles or default secrets.
    if (e.PAYMASTER_SIGNER === 'local') throw new Error('Refusing to start: PAYMASTER_SIGNER=local is development-only')
    if (e.GUARDIAN_SIGNER === 'local') throw new Error('Refusing to start: GUARDIAN_SIGNER=local is development-only')
    if (e.EMAIL_PROVIDER === 'console') throw new Error('Refusing to start: EMAIL_PROVIDER=console is development-only')
    if (e.IP_HASH_SECRET.startsWith('dev-only')) throw new Error('Set IP_HASH_SECRET in production')
    if (e.OTP_PEPPER.startsWith('dev-only')) throw new Error('Set OTP_PEPPER in production')
  }
  if (e.PAYMASTER_SIGNER === 'aws-kms' && Object.values(networks).some((n) => n && !n.paymasterKmsKeyId)) throw new Error('PAYMASTER_SIGNER=aws-kms needs <NETWORK>_PAYMASTER_KMS_KEY_ID for every enabled network')
  if (e.EMAIL_PROVIDER === 'resend' && !e.EMAIL_API_KEY) throw new Error('EMAIL_PROVIDER=resend needs EMAIL_API_KEY')
  // A serverless filesystem is read-only and per-instance: file-based guardian keys would be lost.
  if (e.SERVERLESS && e.GUARDIAN_SIGNER === 'local') throw new Error('GUARDIAN_SIGNER=local stores keys on disk, which serverless hosts lose. Use GUARDIAN_SIGNER=aws-kms or none.')
  return { ...e, webauthnOrigins: e.WEBAUTHN_ORIGINS ?? e.CORS_ALLOWED_ORIGINS, networks }
}

export type Config = ReturnType<typeof loadConfig>

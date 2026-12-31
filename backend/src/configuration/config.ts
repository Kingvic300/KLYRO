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

/** The debug key that ships in every React Native template. */
const PUBLIC_DEBUG_CERT = 'FA:C6:17:45:DC:09:03:78:6F:B9:ED:E6:2A:96:2B:39:9F:73:48:F0:BB:6F:89:9B:83:32:66:75:91:03:3B:9C'

/** What Android writes as the origin of a passkey signature: the signing certificate's hash, not a web address. iPhones write the domain. */
export const androidOrigin = (cert: string) => `android:apk-key-hash:${Buffer.from(cert.replace(/:/g, ''), 'hex').toString('base64url')}`

const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(8787),
  HOST: z.string().default('127.0.0.1'),
  CORS_ALLOWED_ORIGINS: csv.default(['http://localhost:5180']),
  /** Origins of the separate Klyro Admin app. Allowed by CORS, but never as passkey origins. */
  ADMIN_ORIGINS: csv.default(['http://localhost:5190']),
  /** Origins accepted inside WebAuthn clientDataJSON. Defaults to CORS_ALLOWED_ORIGINS. */
  WEBAUTHN_ORIGINS: csv.optional(),
  WEBAUTHN_RP_ID: z.string().default('localhost'),
  /**
   * Earlier relying-party ids whose wallets still sign in (e.g. klyro-w48l.vercel.app after the move
   * to klyro.usestakesync.xyz). Only PIN (browser-key) wallets can use one on the new domain: they
   * sign with the rpId saved at creation, and the account contract checks that hash, not the origin.
   * New accounts always use WEBAUTHN_RP_ID. Remove an entry once nobody needs it.
   */
  WEBAUTHN_LEGACY_RP_IDS: csv.default([]),
  /** The iPhone app allowed to use this domain's passkeys: TEAMID.bundle.id, comma-separated. Unset = no iPhone app. */
  IOS_APP_IDS: csv.default([]).refine((ids) => ids.every((id) => /^[A-Z0-9]{10}\.[A-Za-z0-9.-]+$/.test(id)), 'IOS_APP_IDS takes TEAMID.bundle.id, comma-separated'),
  /** The Android app's package name. Needs ANDROID_CERT_SHA256 too. */
  ANDROID_PACKAGE: z.string().regex(/^([A-Za-z]\w*\.)+[A-Za-z]\w*$/, 'ANDROID_PACKAGE takes a package name such as com.example.app').optional().or(z.literal('').transform(() => undefined)),
  /**
   * SHA-256 of each certificate that signs the Android app (AA:BB:…, comma-separated): Google Play's own, and the upload key
   * for builds installed directly. Anyone holding one of these keys can ask for Klyro passkeys, so never a debug key.
   */
  ANDROID_CERT_SHA256: csv.default([]).transform((c) => c.map((x) => x.toUpperCase())).refine((c) => c.every((x) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(x)), 'ANDROID_CERT_SHA256 takes SHA-256 fingerprints as AA:BB:…, comma-separated'),
  /** Trust X-Forwarded-For (only behind a proxy you control). */
  /** The hour (UTC) after which the daily summary goes to staff. */
  DIGEST_HOUR_UTC: int.min(0).max(23).default(7),
  TRUST_PROXY: bool.default(false),
  /** How many proxies sit in front (Caddy alone: 1). The client's address is that many entries from the end of X-Forwarded-For. */
  TRUSTED_PROXY_HOPS: int.min(1).max(5).default(1),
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
  EMAIL_PROVIDER: z.enum(['resend', 'brevo', 'console', 'none']).default('none'),
  EMAIL_FROM: z.string().default('Klyro <alerts@klyro.local>'),
  /** Secret mixed into email-code digests. */
  OTP_PEPPER: z.string().min(16).default('dev-only-otp-pepper-change-me'),
  /** Public URL of the web app, for links in emails. */
  APP_URL: z.string().url().default('http://localhost:5180'),
  /** Bearer token for GET /v1/metrics. Unset = metrics endpoint off. */
  METRICS_TOKEN: z.string().min(16).optional(),
  /** Naira rails through Paycrest (mainnet only: every order moves real money), settled in USDC on Base. */
  PAYCREST_ENABLED: bool.default(false),
  PAYCREST_API_URL: z.string().url().default('https://api.paycrest.io'),
  /** Klyro's settlement wallet on Base (0x + 64 hex): receives Paycrest's USDC and pays Paycrest. Holds a little ETH for gas. */
  PAYCREST_BASE_SETTLEMENT_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional(),
  /** Klyro's relayer on Base (0x + 64 hex): completes CCTP transfers into Base (receiveMessage) and pays the gas. Holds ETH only, never USDC. Falls back to PAYCREST_BASE_SETTLEMENT_KEY. */
  BASE_RELAYER_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional(),
  /**
   * Klyro smart wallets on Ethereum, Base and Monad (one Coinbase Smart Wallet per wallet, its passkeys as
   * owners), with gas paid by Klyro's KlyroPaymaster. Off by default; needs EVM_RELAYER_KEY.
   */
  EVM_WALLETS_ENABLED: bool.default(false),
  /**
   * Bitcoin in the wallet: each account registers one native-SegWit address (bc1q…) that its app derives from
   * the passkey. Klyro never holds a Bitcoin key. Buying BTC delivers to that address; mainnet only.
   */
  BTC_WALLETS_ENABLED: bool.default(false),
  /** The most one naira purchase of XLM or Bitcoin may be, while those routes are new (₦). 0 turns the limit off. */
  BUY_NEW_ROUTE_MAX_NGN: int.default(100_000),
  /** An Esplora-compatible API (mempool.space) for Bitcoin balances and delivery checks. */
  BTC_API_URL: z.string().url().default('https://mempool.space/api'),
  /** Klyro's fee on a Bitcoin send, paid to this address (bc1q…) in the same transaction. Unset: no fee. An address only, never a key. */
  BTC_FEE_ADDRESS: z.string().optional(),
  /**
   * SOL, USDC and USDT on Solana in the wallet, at an address the phone works out from the Bitcoin key (so BTC_WALLETS_ENABLED too).
   * People pay Solana's fee with their own SOL: Klyro fronts nothing.
   */
  SOL_WALLETS_ENABLED: bool.default(false),
  SOLANA_WALLET_RPC_URL: z.string().url().default('https://api.mainnet-beta.solana.com'),
  /** Klyro's fee on a Solana send, EVM_FEE_MIN_USD in SOL, paid to this wallet in the same transaction. It must already hold SOL. Unset: no fee. */
  SOL_FEE_ADDRESS: z.string().optional(),
  BTC_FEE_BPS: int.max(100).default(30),
  /** The least of it, in satoshis. The network refuses outputs under 546. */
  BTC_FEE_MIN_SATS: int.min(546).max(5000).default(546),
  /**
   * Klyro's EVM wallet relayer (0x + 64 hex): deploys KlyroPaymaster, signs what it sponsors and submits
   * the operations. Its own key, apart from BASE_RELAYER_KEY, so CCTP keeps its own funded key.
   */
  EVM_RELAYER_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional(),
  /** Which networks the wallets run on, comma-separated (mainnet: ethereum, base, monad). Ethereum is off until its gas float is funded. */
  EVM_WALLET_NETWORKS: z.string().default('base,monad,sepolia,base-sepolia'),
  /** Who owns the paymaster (can withdraw its deposit): 0x address. Part of its CREATE2 address. */
  EVM_PAYMASTER_OWNER: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional(),
  /** Sponsored operations per wallet per day, per chain. */
  EVM_SPONSOR_DAILY_OPS: int.max(1000).default(10),
  /**
   * What a send pays Klyro, in the same transaction and the same asset: the network fee Klyro fronts,
   * marked up by this many basis points (5000 = +50%), and never less than EVM_FEE_MIN_USD.
   */
  EVM_FEE_MARKUP_BPS: int.max(100_000).default(5000),
  EVM_FEE_MIN_USD: z.coerce.number().min(0).max(5).default(0.01),
  /** Where those fees go (0x). Defaults to the relayer, so fees refill the gas it fronts. */
  EVM_FEE_COLLECTOR: z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional(),
  /**
   * The gas treasury: Klyro's gas money on Ethereum, Base, Monad, Sui and Stellar (relayers, paymaster
   * deposits, the Sui sponsor, the Stellar fee account) and the fees users paid there, pooled and
   * shared out by each chain's sponsored transactions over TREASURY_WINDOW_DAYS. Moves run through
   * 1Click (NEAR Intents). Off by default.
   */
  TREASURY_ENABLED: bool.default(false),
  TREASURY_WINDOW_DAYS: int.min(1).max(90).default(7),
  /** Every chain keeps at least this much gas (USD), however quiet it is. */
  TREASURY_MIN_CHAIN_USD: z.coerce.number().min(0).default(1),
  /**
   * A chain that can't pay for this many new users' first sends (they create the wallet, the costliest
   * send) is running low: it is filled first, from fees, before any share by volume.
   */
  TREASURY_LOW_USERS: int.min(1).max(1000).default(10),
  /** Moves smaller than this (USD) are left for later: a cent moved can cost more than a cent, and drains the relayers bit by bit. */
  TREASURY_MIN_MOVE_USD: z.coerce.number().min(0).default(0.25),
  /** Safety caps: the most one move, and all moves in a day, may carry (USD). */
  TREASURY_MAX_MOVE_USD: z.coerce.number().positive().default(100),
  TREASURY_DAILY_MAX_USD: z.coerce.number().positive().default(300),
  /** USDC the Stellar fee account keeps for refunds, bills and bridges (never moved). */
  TREASURY_STELLAR_USDC_FLOAT: z.coerce.number().min(0).default(50),
  /** XLM the Stellar fee account keeps for reserves and new accounts, on top of its target (never moved). */
  TREASURY_STELLAR_XLM_KEEP: z.coerce.number().min(0).default(20),
  /** CCTP destinations switched on, comma-separated (base, ethereum, arbitrum, optimism, polygon, avalanche, unichain, linea, sonic, monad, injective). Fund the relayer's gas on each first. */
  CCTP_CHAINS: z.string().default('base'),
  /** EVM networks whose wallets may burn USDC to Stellar through Circle (comma list, e.g. 'monad'). Empty: off. */
  CCTP_BURN_FROM: z.string().default(''),
  /** Starknet account class hashes (0x…, comma separated) that an `upgrade` may install. Empty: Starknet upgrades are refused. */
  STARKNET_UPGRADE_CLASS_HASHES: z.string().default(''),
  /** Klyro's flat fee on every cross-chain transfer (CCTP, bridge out, bridge in), in USDC; on top of the percentage and gas. */
  CROSS_CHAIN_FLAT_FEE_USDC: z.coerce.number().min(0).max(10).default(0.09),
  /** The least Klyro charges to take a naira purchase to another chain, in USDC (about ₦90); above it, STELLAR_BRIDGE_FEE_BPS. */
  BUY_BRIDGE_FEE_USDC: z.coerce.number().min(0).max(10).default(0.06),
  /** The same least for purchases in Klyro's own app. Apart, because Connect apps are owed 30 days' notice of a fee change. */
  BUY_BRIDGE_FEE_APP_USDC: z.coerce.number().min(0).max(10).default(0.02),
  /** What Linq adds to the bank transfer of a purchase: naira, and basis points of its value. Shown before the order; Linq's own figure is what is paid. */
  LINQ_ONRAMP_FEE_NGN: int.default(80),
  LINQ_ONRAMP_FEE_BPS: int.max(1_000).default(100),
  /** RPCs per chain for CCTP relaying: `ethereum=https://…,arbitrum=https://…`. Public endpoints otherwise. */
  CCTP_RPC_URLS: z.string().optional(),
  /** Cross-chain USDC by Circle CCTP (Stellar → Base). Off by default; needs BASE_RELAYER_KEY with ETH for gas. */
  CCTP_ENABLED: bool.default(false),
  /** Klyro's fee on a CCTP transfer, in basis points of the amount (it covers Base gas). */
  CCTP_FEE_BPS: int.max(500).default(10),
  /** Smallest and largest CCTP transfer, in USDC. Klyro holds a transfer for seconds between the payment and the burn. */
  CCTP_MIN_USDC: z.coerce.number().positive().default(1),
  CCTP_MAX_USDC: z.coerce.number().positive().default(10_000),
  /** Base JSON-RPC URL. Defaults to the public endpoint of the Base network paired with STELLAR_NETWORK. */
  BASE_RPC_URL: z.string().url().optional(),
  /** Warn (health and logs) when the settlement wallet's ETH falls below this, in wei (default 0.0002 ETH). */
  BASE_MIN_ETH_WEI: big.default(200_000_000_000_000n),
  /** Naira rails. Every live rail stays off unless explicitly enabled AND a verified provider adapter exists. */
  LINQ_ENABLED: bool.default(false),
  LINQ_WEBHOOK_SECRET: z.string().optional(),
  /** Linq for Business API (mainnet only, no sandbox). */
  LINQ_API_URL: z.string().url().default('https://confidential-brianna-uselinq-52e2b233.koyeb.app'),
  /** Linq's list of supported Nigerian banks. */
  LINQ_BANKS_URL: z.string().url().default('https://switch.uselinq.xyz/nigerian-banks.json'),
  /** Largest single cash-out, in naira. */
  LINQ_MAX_NGN: int.default(500_000),
  /** Largest naira purchase (buying); LINQ_MAX_NGN still caps cash-outs. */
  LINQ_ONRAMP_MAX_NGN: int.default(5_000_000),
  /** Klyro's cash-out fee in basis points of the USDC sent (50 = 0.5%), paid to the paymaster with the deposit, at most STELLAR_CASHOUT_FEE_MAX_USDC. */
  STELLAR_CASHOUT_FEE_BPS: int.max(500).default(50),
  STELLAR_CASHOUT_FEE_MAX_USDC: z.coerce.number().min(0).default(5),
  /** The least Klyro takes on a cash-out made in the app, in USDC, so a small one covers its network fee. Connect payouts and bills have no minimum. No effect when the percentage is 0. */
  STELLAR_CASHOUT_FEE_MIN_USDC: z.coerce.number().min(0).max(1).default(0.02),
  /** Klyro's fee on payments to a verified merchant (75 = 0.75%), taken from what the merchant receives. */
  MERCHANT_FEE_BPS: int.max(500).default(75),
  /** Fees that can't ride in their own transaction (a wallet PIN payment, a recurring or automated run, a completed recovery): owed, and paid with the next payment approved on the phone. */
  RUN_FEE_USDC: z.coerce.number().min(0).max(1).default(0.01),
  RECOVERY_FEE_USDC: z.coerce.number().min(0).max(1).default(0.05),
  /** Termii (Nigerian SMS) for phone-number verification. Pay-by-phone is off when unset. */
  TERMII_API_KEY: z.string().min(10).optional(),
  /** The base URL shown on the Termii dashboard (it differs per account). */
  TERMII_BASE_URL: z.string().url().default('https://api.ng.termii.com'),
  /** A sender ID approved by Termii. */
  TERMII_SENDER_ID: z.string().max(11).default('Klyro'),
  /**
   * A year of a premium Klyro ID in USDC, paid to the paymaster, 1 to 3 years at a time: three characters, four, or a
   * listed word (service/ids/names.ts). Every other ID is free. A name renews at the price it was bought at.
   */
  ID_PRICE_3_USDC: z.string().regex(/^\d{1,6}(\.\d{1,7})?$/).default('25'),
  ID_PRICE_4_USDC: z.string().regex(/^\d{1,6}(\.\d{1,7})?$/).default('10'),
  ID_PRICE_WORD_USDC: z.string().regex(/^\d{1,6}(\.\d{1,7})?$/).default('15'),
  /** What premium names rented before those prices existed still renew at, for a year. */
  USERNAME_YEARLY_USDC: z.string().regex(/^\d{1,6}(\.\d{1,7})?$/).default('0.99'),
  /** Buying USDC with naira (Linq onramp). Needs cash-out's settings too; set 0 to keep only cash-out. */
  STELLAR_ONRAMP_ENABLED: bool.default(true),
  /** USDC on Sui bought with naira is paid by Linq on Sui (service/sui/buy-direct.ts). 0 sends it through the bridge again. */
  BUY_SUI_DIRECT: bool.default(true),
  /** The shared G account people deposit to with a wallet's memo (holds a USDC trustline; never the paymaster). Off when unset. */
  STELLAR_DEPOSIT_SECRET: z.string().regex(/^S[A-Z2-7]{55}$/).optional(),
  /** Klyro's onramp fee in basis points, taken from the USDC delivered (20 = 0.2%). */
  STELLAR_ONRAMP_FEE_BPS: int.max(500).default(20),
  /** Smallest naira purchase. */
  LINQ_ONRAMP_MIN_NGN: int.default(1_000),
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
  JUPITER_SWAP_URL: z.string().url().default('https://lite-api.jup.ag/swap/v1'),
  JUPITER_PRICE_URL: z.string().url().default('https://lite-api.jup.ag/price/v3'),

  /** Stellar (Soroban). Off unless STELLAR_FACTORY_ID and a paymaster secret are set. */
  STELLAR_NETWORK: z.enum(['testnet', 'mainnet']).default('testnet'),
  STELLAR_RPC_URL: z.string().url().optional(),
  STELLAR_FACTORY_ID: z.string().regex(/^C[A-Z2-7]{55}$/).optional(),
  /** The paymaster's secret seed (S...). Pays every fee and the rent of new accounts. */
  STELLAR_PAYMASTER_SECRET: z.string().regex(/^S[A-Z2-7]{55}$/).optional(),
  /** Issuer of the USDC classic asset (defaults to Circle's on testnet and mainnet). */
  STELLAR_USDC_ISSUER: z.string().regex(/^G[A-Z2-7]{55}$/).optional(),
  /**
   * Email recovery: the secret seed (S...) of an account that can be a guardian of a wallet whose owner asked for it. It
   * approves a recovery only after a code sent to that wallet's email. Unset = off. Hold a few XLM in it for its fees,
   * and keep it apart from the paymaster's key: whoever has it can start (not finish early) a recovery of those wallets.
   */
  STELLAR_EMAIL_GUARDIAN_SECRET: z.string().regex(/^S[A-Z2-7]{55}$/).optional(),
  /** Who at Klyro may approve a new phone as guardian: `email:credentialId:publicKey`, comma-separated. The admin app makes the line; it only counts here. Empty = off. */
  STAFF_RECOVERY_PASSKEYS: csv.default([]),
  /** Encrypts the session keys held for recurring payments (AES-256-GCM, any 32+ char secret). */
  STELLAR_KEY_SECRET: z.string().min(32).default('dev-only-stellar-key-secret-change-me-please'),
  /** Comma-separated addresses refused as recipients or spenders (known drainers). */
  STELLAR_DENYLIST: csv.default([]),
  /** Max fee in stroops the paymaster pays for one transaction. */
  STELLAR_MAX_FEE_STROOPS: int.default(10_000_000),
  /** Transactions per account per day whose fee Klyro pays (account creation, cash-outs and bridges never count). Past that the user pays every fee, in USDC (or XLM without USDC). 0: every send pays. */
  STELLAR_SPONSORED_PER_DAY: int.default(0),
  /** Most network fees a wallet may owe from PIN payments before the next one has to be approved on the phone (USDC). */
  STELLAR_MAX_FEES_OWED_USDC: z.coerce.number().min(0).default(0.25),
  /** Klyro's fee on an XLM ⇄ USDC swap, in basis points of the amount swapped (20 = 0.2%). Taken from the input in the same transaction as the swap. */
  STELLAR_SWAP_FEE_BPS: int.max(500).default(20),
  /** Settings changes per account per day (they cannot carry a fee: it is added to the fees owed; lock and unlock are free). Past this, more are refused until 00:00 UTC; lock and unlock always go through. */
  STELLAR_SETTINGS_PER_DAY: int.default(20),
  // Account WASM hashes (hex, comma-separated) that accept one passkey confirmation for every
  // network (Signature::Joint). Older accounts confirm once per network until they upgrade.
  STELLAR_JOINT_WASMS: z.string().default(''),
  /** NEAR Intents 1Click API, used to bridge XLM and USDC from Stellar to other chains (mainnet only). */
  ONECLICK_URL: z.string().url().default('https://1click.chaindefuser.com'),
  /** USDC to a network's own coin through KyberSwap, made by the person's own EVM wallet, on every network in EVM_WALLET_NETWORKS. They pay the network fee; Klyro spends nothing. */
  KYBERSWAP_ENABLED: bool.default(true),
  /** Swaps between USDC and INJ on Injective, through LI.FI. The key is optional and only raises how often it may be asked. */
  LIFI_ENABLED: bool.default(true),
  LIFI_API_KEY: z.string().optional(),
  /** USDC between chains for any wallet (/v1/bridge). Klyro returns unsigned transactions: it holds no money and pays nothing. Mainnet only. */
  USDC_BRIDGE_ENABLED: bool.default(true),
  /** The MCP server for AI agents (POST /mcp). It never signs or sends anything. */
  MCP_ENABLED: bool.default(true),
  /** Swaps for Connect apps (/v1/connect/swaps), wherever the bridge is on. Klyro holds no money in them and pays nothing. */
  CONNECT_SWAPS_ENABLED: bool.default(true),
  /** Optional 1Click partner JWT (without one, 1Click adds its own fee). */
  ONECLICK_JWT: z.string().optional(),
  /** Off by default. When on (and Stellar is on mainnet), people can bridge out through 1Click. */
  STELLAR_BRIDGE_ENABLED: bool.default(false),
  /** Klyro's fee on a bridge, in basis points of the amount sent (30 = 0.3%). Paid to the paymaster in the same batch as the deposit. */
  STELLAR_BRIDGE_FEE_BPS: int.max(500).default(30),
  /** Web Push (VAPID) keys: a phone gets a notification when a computer asks it to approve. Unset: no notifications. Make with `npx web-push generate-vapid-keys`. */
  WEB_PUSH_PUBLIC_KEY: z.string().min(40).optional(),
  WEB_PUSH_PRIVATE_KEY: z.string().min(20).optional(),
  /** Contact the push services may use: a mailto: or https: URL. */
  WEB_PUSH_SUBJECT: z.string().regex(/^(mailto:|https:\/\/)/).optional(),
  /** Where 1Click returns a failed bridge's funds: a G account holding the trustlines (default: the paymaster). Klyro then pays the user back. */
  STELLAR_BRIDGE_REFUND_TO: z.string().regex(/^G[A-Z2-7]{55}$/).optional(),
  /** Soroswap router to swap through (defaults to Soroswap's deployment on the network). */
  STELLAR_SWAP_ROUTER: z.string().regex(/^C[A-Z2-7]{55}$/).optional(),
  /** Warn when the paymaster holds less XLM than this. Sign-ups are never paused. */
  STELLAR_PAYMASTER_MIN_XLM: int.default(100),
  /** Warn when the paymaster holds less USDC than this (it pays bill and bridge refunds). */
  STELLAR_PAYMASTER_MIN_USDC: int.default(50),
  /** Renew the shared contract code and factory when they have fewer days of rent left than this. */
  STELLAR_RENEW_BELOW_DAYS: int.default(60),
  /** Sponsored Stellar account creations allowed per IP per day. */
  STELLAR_CREATE_PER_IP_PER_DAY: int.default(5),
  PRICE_API_URL: z.string().url().default('https://api.coingecko.com/api/v3'),
  /** CoinGecko paid (Pro API) key; without a working one the public, heavily rate-limited tier is used. */
  COINGECKO_API_KEY: z.string().optional(),
  /** Where the CoinGecko key is sent. Unset: the Pro API when a key is set (the public API is used without one, and as a fallback). */
  COINGECKO_API_BASE_URL: z.string().url().optional(),
  /** GeckoTerminal's own public API: on-chain pools and token prices, no key. */
  GECKOTERMINAL_API_BASE_URL: z.string().url().default('https://api.geckoterminal.com/api/v2'),
  /** Keys the hash of each NIN verified through Linq (the number itself is never stored). */
  KYC_HASH_SECRET: z.string().min(16).default('dev-only-kyc-hash-secret-change-me'),
  /** Airtime, data, electricity and TV on Stellar: linq = Linq B2B bills (airtime for now); vtpass = VTpass API; mock = development only; none = off. Default: mock in development; in production linq when Linq is on, otherwise none. */
  BILLS_PROVIDER: z.enum(['linq', 'vtpass', 'mock', 'none']).optional(),
  VTPASS_BASE_URL: z.string().url().default('https://sandbox.vtpass.com'),
  VTPASS_API_KEY: z.string().optional(),
  VTPASS_SECRET_KEY: z.string().optional(),
  VTPASS_PUBLIC_KEY: z.string().optional(),
  /** Gno gas station (one free top-up for each wallet, GNO_GAS_DAILY_GRANTS a day in total): off unless GNO_SPONSOR_KEY (a funded secp256k1 private key, 64 hex) is set. */
  GNO_SPONSOR_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/).optional(),
  GNO_RPC_URL: z.string().url().default('https://rpc.gno.land:443'),
  /** Klyro's fee on a GNOT send, paid to this address (g1…) in the same transaction: half the network fee, at least EVM_FEE_MIN_USD. Unset: no fee. */
  GNO_FEE_ADDRESS: z.string().optional(),
  /** Sending GNOT to Solana over Gno's official bridge (bridge.gno.world). Off by default. */
  GNO_BRIDGE_ENABLED: bool.default(false),
  /** Swapping GNOT to USDC on Solana (the bridge, then Jupiter). Also needs GNO_BRIDGE_ENABLED. Off: quotes are shown, nothing is signed. */
  GNO_SWAP_ENABLED: bool.default(false),
  /**
   * Buying and selling GNOT from Klyro's own stock: off unless GNO_DESK_KEY (a funded secp256k1 private key, 64 hex,
   * not the gas station's) is set. Selling to Klyro also needs GNO_DESK_BUDGET_USDC, the most the desk may have paid
   * out beyond what buyers paid in.
   */
  GNO_DESK_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/).optional(),
  GNO_DESK_SPREAD_BPS: z.coerce.number().int().min(0).max(2000).default(200),
  GNO_DESK_MAX_USDC: z.coerce.number().min(1).max(1000).default(50),
  GNO_DESK_BUDGET_USDC: z.coerce.number().min(0).max(100_000).default(0),
  GNO_GAS_DAILY_GRANTS: z.coerce.number().int().min(1).max(1000).default(30),
  /** Sui: passkey addresses with Klyro-sponsored gas. Off unless SUI_SPONSOR_SECRET (suiprivkey…) is set. */
  /** Lets a wallet keep its Sui address when its devices change (Sui address aliases). */
  SUI_KEEP_ADDRESS: bool.default(false),
  SUI_NETWORK: z.enum(['devnet', 'testnet', 'mainnet']).default('testnet'),
  SUI_RPC_URL: z.string().url().optional(),
  /** Klyro's fee on a SUI ⇄ USDC swap (DeepBook), in basis points of the amount sold. */
  SUI_SWAP_FEE_BPS: z.coerce.number().int().min(0).max(500).default(20),
  SUI_SPONSOR_SECRET: z.string().regex(/^suiprivkey1[0-9a-z]+$/).optional(),
  /** Where Sui send fees go (0x…). Defaults to the sponsor, so fees refill the gas it fronts. Markup and minimum: EVM_FEE_MARKUP_BPS, EVM_FEE_MIN_USD. */
  SUI_FEE_COLLECTOR: z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional(),
  /**
   * Starknet: every Klyro wallet also has a passkey account on Starknet (contracts/starknet), at an
   * address fixed by its passkey. Off unless the factory, account class and relayer are set.
   */
  /** Off by default: the wallet runs on Stellar only until this is true and the settings below are set. */
  STARKNET_ENABLED: bool.default(false),
  STARKNET_NETWORK: z.enum(['sepolia', 'mainnet']).default('sepolia'),
  STARKNET_RPC_URL: z.string().url().optional(),
  STARKNET_FACTORY: z.string().regex(/^0x[0-9a-fA-F]{1,64}$/).optional(),
  /** The KlyroAccount class hash the factory was deployed with (addresses depend on it). */
  STARKNET_ACCOUNT_CLASS: z.string().regex(/^0x[0-9a-fA-F]{1,64}$/).optional(),
  /** Klyro's relayer: a deployed Starknet account that submits every transaction and pays its STRK fee. */
  STARKNET_RELAYER_ADDRESS: z.string().regex(/^0x[0-9a-fA-F]{1,64}$/).optional(),
  STARKNET_RELAYER_KEY: z.string().regex(/^0x[0-9a-fA-F]{1,64}$/).optional(),
  /** USDC on Starknet (defaults to Circle's native USDC on the network). */
  STARKNET_USDC: z.string().regex(/^0x[0-9a-fA-F]{1,64}$/).optional(),
  /** Transactions per wallet per day whose Starknet fee Klyro pays; past that the user pays in USDC. */
  STARKNET_SPONSORED_PER_DAY: int.default(0),
  /** Settings changes per wallet per day Klyro pays for on Starknet; lock and unlock always go through. */
  STARKNET_SETTINGS_PER_DAY: int.default(20),
  /** Most STRK (in FRI, 1e-18 STRK) the relayer pays for one transaction. */
  STARKNET_MAX_FEE_FRI: big.default(20n * 10n ** 18n),
  /** Warn when the relayer holds less STRK than this. */
  STARKNET_RELAYER_MIN_STRK: int.default(50),
  STARKNET_DENYLIST: csv.default([]),
  /** AVNU, the swap aggregator for STRK, ETH and USDC on Starknet. Defaults follow STARKNET_NETWORK. */
  STARKNET_SWAP_API: z.string().url().optional(),
  /** AVNU's exchange contract: the only contract a swap may call (and approve). */
  STARKNET_SWAP_EXCHANGE: z.string().regex(/^0x[0-9a-fA-F]{1,64}$/).optional(),
  /** Klyro's fee on a Starknet swap, in basis points of the amount sold. Taken in the same transaction. */
  STARKNET_SWAP_FEE_BPS: z.coerce.number().int().min(0).max(500).default(20),
  /** Staff who can sign in to Klyro Admin with an email code (comma-separated). Staff add more from the app. */
  STAFF_EMAILS: csv.default([]),
  /** Where new developer access requests are emailed for review (optional). */
  ADMIN_EMAIL: z.string().email().optional(),
  /** Naira per US dollar, for showing tier limits in naira. */
  NGN_PER_USD: z.coerce.number().positive().default(1550),

  LINQ_API_KEY: z.string().optional(),
  /** The in-app assistant (service/assistant.service.ts): a Groq API key turns it on. */
  GROQ_API_KEY: z.string().optional(),
  GROQ_MODEL: z.string().default('openai/gpt-oss-120b'),
  /** Questions one wallet may ask the assistant per hour. */
  ASSISTANT_PER_HOUR: int.default(30),
  PAYCREST_API_KEY: z.string().optional(),
  PAYCREST_API_SECRET: z.string().optional(),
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
  const prod = parsed.data.NODE_ENV === 'production'
  const e = { ...parsed.data, BILLS_PROVIDER: parsed.data.BILLS_PROVIDER ?? (prod ? (parsed.data.LINQ_ENABLED && parsed.data.LINQ_API_KEY ? 'linq' : 'none') : 'mock') }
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
    if (e.STELLAR_PAYMASTER_SECRET && e.STELLAR_KEY_SECRET.startsWith('dev-only')) throw new Error('Set STELLAR_KEY_SECRET in production')
    if (e.BILLS_PROVIDER === 'mock') throw new Error('Refusing to start: BILLS_PROVIDER=mock is development-only (use linq, vtpass or none)')
  }
  if (e.PAYMASTER_SIGNER === 'aws-kms' && Object.values(networks).some((n) => n && !n.paymasterKmsKeyId)) throw new Error('PAYMASTER_SIGNER=aws-kms needs <NETWORK>_PAYMASTER_KMS_KEY_ID for every enabled network')
  if (e.BILLS_PROVIDER === 'linq' && (!e.LINQ_ENABLED || !e.LINQ_API_KEY)) throw new Error('BILLS_PROVIDER=linq needs LINQ_ENABLED=1 and LINQ_API_KEY')
  if (e.BILLS_PROVIDER === 'vtpass' && (!e.VTPASS_API_KEY || !e.VTPASS_SECRET_KEY || !e.VTPASS_PUBLIC_KEY)) throw new Error('BILLS_PROVIDER=vtpass needs VTPASS_API_KEY, VTPASS_SECRET_KEY and VTPASS_PUBLIC_KEY')
  if ((e.EMAIL_PROVIDER === 'resend' || e.EMAIL_PROVIDER === 'brevo') && !e.EMAIL_API_KEY) throw new Error(`EMAIL_PROVIDER=${e.EMAIL_PROVIDER} needs EMAIL_API_KEY`)
  if (!e.ANDROID_PACKAGE !== !e.ANDROID_CERT_SHA256.length) throw new Error('ANDROID_PACKAGE and ANDROID_CERT_SHA256 go together: set both or neither')
  if (e.NODE_ENV === 'production' && e.ANDROID_CERT_SHA256.includes(PUBLIC_DEBUG_CERT)) throw new Error('ANDROID_CERT_SHA256 holds the public React Native debug key, which anyone can sign with')
  // A serverless filesystem is read-only and per-instance: file-based guardian keys would be lost.
  if (e.SERVERLESS && e.GUARDIAN_SIGNER === 'local') throw new Error('GUARDIAN_SIGNER=local stores keys on disk, which serverless hosts lose. Use GUARDIAN_SIGNER=aws-kms or none.')
  return { ...e, webauthnOrigins: [...(e.WEBAUTHN_ORIGINS ?? e.CORS_ALLOWED_ORIGINS), ...e.ANDROID_CERT_SHA256.map(androidOrigin)], rpIds: [e.WEBAUTHN_RP_ID, ...e.WEBAUTHN_LEGACY_RP_IDS.filter((r) => r !== e.WEBAUTHN_RP_ID)], networks }
}

export type Config = ReturnType<typeof loadConfig>

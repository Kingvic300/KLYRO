/**
 * Shared pieces of the Starknet side of a Klyro wallet: finding (or registering) the wallet's
 * Starknet account, the history, the daily sponsored budget, USDC fees and contract errors in words.
 */
import type { Ctx } from '../../configuration/context'
import { notFound, unavailable } from '../../exception/errors'
import { accountAddress, bytesToBig, point } from '../../gateway/starknet'
import { usdPrice } from '../../gateway/market'
import { rpIdHash, uncompressed, accountAddress as stellarAccountAddress } from '../stellar/core'
import { stellarNet } from '../stellar/net'
import { starknetNet, type StarknetDeployment } from './net'
import { deployCall, isDeployed, send, type Owner } from './core'

export const PREP_TTL = 600

export function net(ctx: Ctx): StarknetDeployment {
  const n = starknetNet(ctx)
  if (!n) throw unavailable('This is not available right now.', 'not_configured')
  return n
}

export interface SnAccount extends Owner {
  address: string
  wallet: string
  rpId: string
  publicKey: Buffer
  deployed: boolean
}

/**
 * The Starknet account of a Klyro wallet, registered on first use. It belongs to the passkey the
 * wallet was created with, bound to the same relying party as the wallet's Stellar account (a wallet
 * made on an earlier domain keeps that domain's rpId).
 */
export async function walletAccount(ctx: Ctx, n: StarknetDeployment, wallet: string): Promise<SnAccount> {
  const row = (await ctx.db.query<{ address: string; public_key: Buffer; rp_id: string; deployed_at: Date | null }>('select address, public_key, rp_id, deployed_at from starknet_accounts where wallet = $1 and network = $2', [wallet, n.name])).rows[0]
  if (row) return owner(n, wallet, row.address, row.public_key, row.rp_id, !!row.deployed_at)
  const st = (await ctx.db.query<{ public_key: Buffer }>('select public_key from stellar_accounts where address = $1', [wallet])).rows[0]
  if (!st) throw notFound('No Klyro wallet at that address.')
  const key = Buffer.from(uncompressed(st.public_key))
  let rp = ctx.cfg.rpIds[0]!
  const sn = stellarNet(ctx)
  if (sn && ctx.cfg.rpIds.length > 1)
    for (const r of ctx.cfg.rpIds) {
      if ((await stellarAccountAddress(sn, key, r).catch(() => null)) === wallet) {
        rp = r
        break
      }
    }
  const a = owner(n, wallet, '', key, rp, false)
  a.address = accountAddress(n.factory, n.accountClass, a.x, a.y, a.rpIdHash)
  await ctx.db.query('insert into starknet_accounts (address, network, wallet, public_key, rp_id) values ($1,$2,$3,$4,$5) on conflict do nothing', [a.address, n.name, wallet, key, rp])
  return a
}

function owner(_n: StarknetDeployment, wallet: string, address: string, publicKey: Buffer, rpId: string, deployed: boolean): SnAccount {
  const p = point(publicKey)
  return { address, wallet, rpId, publicKey, deployed, x: p.x, y: p.y, rpIdHash: bytesToBig(rpIdHash(rpId)) }
}

/**
 * Creating a Klyro wallet creates both accounts: the Stellar one and this one. Klyro deploys the
 * Starknet account right away (the factory is permissionless and needs no signature), so every
 * device and protection added later lands on both from the start. Safe to call again: it registers
 * the account if needed and deploys only what is not deployed yet. Returns the address, or null when
 * Starknet is off.
 */
export async function createStarknetAccount(ctx: Ctx, wallet: string): Promise<string | null> {
  const n = starknetNet(ctx)
  if (!n) return null
  const a = await walletAccount(ctx, n, wallet)
  if (a.deployed) return a.address
  // One deploy per account at a time, across tabs and server instances.
  const lock = await ctx.redis.set(`sn:deploy:${a.address}`, '1', 'EX', 300, 'NX').catch(() => 'OK')
  if (!lock) return a.address
  // On failure the lock stays until it expires: a retry at most every 5 minutes.
  if (!(await isDeployed(n, a.address))) {
    const sent = await send(n, [deployCall(n, a)])
    await event(ctx, { address: a.address, wallet, kind: 'account', title: 'Account created', detail: { feeMode: 'creation' }, txHash: sent.hash })
  }
  await markDeployed(ctx, a.address)
  return a.address
}

export async function markDeployed(ctx: Ctx, address: string) {
  await ctx.db.query('update starknet_accounts set deployed_at = coalesce(deployed_at, now()) where address = $1', [address])
}

/** One line of a wallet's Starknet history. */
export async function event(ctx: Ctx, e: { address: string; wallet: string; kind: string; title: string; detail?: unknown; txHash?: string | null; status?: 'pending' | 'confirmed' | 'failed'; ipHash?: string }) {
  await ctx.db.query('insert into starknet_events (address, wallet, kind, title, detail, tx_hash, status, ip_hash) values ($1,$2,$3,$4,$5,$6,$7,$8)', [
    e.address,
    e.wallet,
    e.kind,
    e.title,
    e.detail === undefined ? null : JSON.stringify(e.detail),
    e.txHash ?? null,
    e.status ?? 'confirmed',
    e.ipHash ?? null,
  ])
}

/**
 * Transactions Klyro paid the fee for today (UTC), on Stellar and Starknet together: one wallet, one
 * daily allowance. Only `feeMode: 'sponsored'` counts.
 */
export async function sponsoredToday(ctx: Ctx, wallet: string) {
  const day = `at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`
  const { rows } = await ctx.db.query(
    `select (select count(*) from stellar_events where address = $1 and tx_hash is not null and kind <> 'account' and coalesce(detail->>'feeMode', 'sponsored') = 'sponsored' and ${day})
          + (select count(*) from starknet_events where wallet = $1 and tx_hash is not null and coalesce(detail->>'feeMode', 'sponsored') = 'sponsored' and ${day}) as n`,
    [wallet],
  )
  return Number(rows[0].n)
}

/** Settings changes on Starknet today whose fee Klyro paid. */
export async function settingsToday(ctx: Ctx, wallet: string) {
  const { rows } = await ctx.db.query(`select count(*)::int as n from starknet_events where wallet = $1 and tx_hash is not null and detail->>'feeMode' = 'settings' and at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`, [wallet])
  return rows[0].n as number
}

/** The fee in USDC for a transaction costing `fri` (1e-18 STRK): at the STRK price, plus 50%, at least 0.001. */
export async function usdcFee(ctx: Ctx, fri: bigint) {
  const strk = (await usdPrice(ctx, 'starknet')) ?? 0.5
  const usd = (Number(fri) / 1e18) * strk * 1.5
  return Math.max(0.001, Math.ceil(usd * 1e4) / 1e4).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')
}

export async function knownRecipients(ctx: Ctx, wallet: string) {
  const { rows } = await ctx.db.query<{ to: string }>(`select distinct jsonb_array_elements_text(detail->'counterparties') as to from starknet_events where wallet = $1 and kind = 'transfer' and status = 'confirmed'`, [wallet])
  return new Set(rows.map((r) => r.to))
}

/** Contract refusals (panic messages) and common token errors, in words. */
const ERRORS: [RegExp, string][] = [
  [/klyro: bad nonce/, 'This was already sent, or another action went first. Review it again.'],
  [/klyro: expired/, 'This review expired before it was sent. Review it again.'],
  [/klyro: bad signature/, 'The passkey signature did not match.'],
  [/klyro: not a signer/, 'That passkey is not on this account.'],
  [/klyro: locked/, 'The account is locked.'],
  [/klyro: per-transfer limit/, 'Over the per-transfer limit.'],
  [/klyro: daily limit/, 'Over the daily limit.'],
  [/klyro: approve limited token/, 'Approvals are refused for tokens with a limit.'],
  [/klyro: unlimited approval/, 'Unlimited approvals are refused.'],
  [/klyro: not on allowlist/, 'The recipient is not on your allowlist.'],
  [/klyro: allowlist full/, 'The allowlist is full (50 addresses).'],
  [/klyro: last passkey/, 'You cannot remove your last passkey.'],
  [/klyro: too many passkeys/, 'An account can have at most 5 passkeys.'],
  [/klyro: passkey already added/, 'That passkey is already on the account.'],
  [/klyro: session expired/, 'The app session has expired.'],
  [/klyro: session voided/, 'The app session was voided by a recovery.'],
  [/klyro: session recipient/, 'The app session may only pay its one recipient.'],
  [/klyro: session limit/, "Over the app session's spending limit."],
  [/klyro: bad batch/, 'That batch is not allowed.'],
  [/klyro: bad recovery config/, 'Those recovery settings are not allowed.'],
  [/insufficient balance|u256_sub Overflow|amount exceeds balance/i, 'Not enough balance.'],
]
export function explainChainError(msg: string) {
  for (const [re, words] of ERRORS) if (re.test(msg)) return words
  return 'The network refused this transaction.'
}

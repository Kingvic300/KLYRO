/**
 * Account registry: credential id → smart account, vault, signer key. Rows are written only
 * after the on-chain account has been read and matches; the chain is the source of truth.
 */
import { PublicKey } from '@solana/web3.js'
import type { OnchainAccount } from '@klyro/sdk/protocol'
import type { Ctx } from '../../configuration/context'
import type { NetworkName } from '../../configuration/config'
import type { Chain } from '../../gateway/solana/solana'
import { readSmartAccount } from '../../gateway/solana/solana'
import { b64url, decodeB64, safeEqual, sha256 } from '../../utils/encoding'
import { ApiError, unauthorized, unavailable } from '../../exception/errors'
import { verifyAssertion, type AssertionInput } from '../auth/webauthn'
import { revokeByCredential } from '../auth/sessions'
import { audit } from '../../data/audit'

export interface SignerRow {
  id: number
  account_id: number
  credential_id: string
  public_key: string
  kind: 'webauthn' | 'browser'
  rp_id: string
  sign_count: string
  address: string
  vault: string
}

export async function candidates(ctx: Ctx, network: NetworkName, credentialId: string): Promise<SignerRow[]> {
  const { rows } = await ctx.db.query<SignerRow>(
    `select g.id, g.account_id, g.credential_id, g.public_key, g.kind, g.rp_id, g.sign_count, a.address, a.vault
       from signers g join accounts a on a.id = g.account_id
      where g.network = $1 and g.credential_id = $2 and g.removed_at is null`,
    [network, credentialId],
  )
  return rows
}

export async function readOnchain(chain: Chain, address: string) {
  try {
    return await readSmartAccount(chain, address)
  } catch {
    throw unavailable('Could not read the account from Solana. Try again shortly.', 'provider_unreachable')
  }
}

/**
 * Marks registry signers that are no longer on-chain as removed and ends their sessions.
 * Returns the active on-chain keys (base64url).
 */
export async function syncSigners(ctx: Ctx, network: NetworkName, accountId: number, onchain: OnchainAccount) {
  const live = new Set(onchain.signers.map((s) => b64url(s.publicKey)))
  const { rows } = await ctx.db.query<{ id: number; credential_id: string; public_key: string }>(
    `select id, credential_id, public_key from signers where account_id = $1 and removed_at is null`,
    [accountId],
  )
  for (const r of rows) {
    if (live.has(r.public_key)) continue
    await ctx.db.query('update signers set removed_at = now() where id = $1 and removed_at is null', [r.id])
    const n = await revokeByCredential(ctx.db, network, r.credential_id, 'signer_removed')
    await audit(ctx.db, { actor: 'system', action: 'signer.removed_detected', target: `account:${accountId}`, network, detail: { sessionsRevoked: n } })
  }
  return live
}

/**
 * Verifies an assertion for a credential against every registered key for that credential id
 * and returns the one that verifies. Unknown credential and bad signature look identical.
 */
export async function signInWith(ctx: Ctx, network: NetworkName, a: AssertionInput, challenge: Uint8Array) {
  const chain = ctx.chains[network]!
  for (const s of await candidates(ctx, network, a.credentialId)) {
    const v = verifyAssertion(a, { publicKey: decodeB64(s.public_key), challenge, origins: ctx.cfg.webauthnOrigins, rpId: s.rp_id, storedSignCount: Number(s.sign_count) })
    if (!v.ok) {
      if (v.reason === 'counter_regression') await audit(ctx.db, { actor: `account:${s.account_id}`, action: 'signer.counter_regression', network, detail: { credential: s.credential_id } })
      continue
    }
    // The signer must still be on-chain right now, not just in our mirror.
    const onchain = await readOnchain(chain, s.address)
    if (!onchain) continue
    const live = await syncSigners(ctx, network, s.account_id, onchain)
    if (!live.has(s.public_key)) continue
    await ctx.db.query('update signers set sign_count = $2 where id = $1 and sign_count < $2', [s.id, v.signCount])
    await ctx.db.query('update accounts set verified_at = now() where id = $1', [s.account_id])
    return s
  }
  throw unauthorized('Could not verify this passkey for any Klyro account on this network.')
}

/**
 * Records an account after reading it on-chain. The registering key must be one of its
 * signers, with the same kind and relying party. Safe under concurrent calls.
 */
export async function recordAccount(ctx: Ctx, network: NetworkName, address: string, reg: { publicKey: Uint8Array; credentialId: string; kind: 'webauthn' | 'browser'; rpId: string }) {
  const chain = ctx.chains[network]!
  const onchain = await readOnchain(chain, address)
  if (!onchain) throw new ApiError(409, 'not_found', 'The smart account does not exist on-chain yet.')
  const s = onchain.signers.find((x) => safeEqual(x.publicKey, reg.publicKey))
  if (!s) throw new ApiError(403, 'signature_mismatch', 'This key is not a signer of that account.')
  if (s.kind !== reg.kind || !safeEqual(s.rpIdHash, sha256(reg.rpId))) throw new ApiError(403, 'signature_mismatch', 'The on-chain signer has a different kind or relying party.')
  const [vault] = PublicKey.findProgramAddressSync([Buffer.from('vault'), new PublicKey(address).toBuffer()], new PublicKey(chain.net.programId))
  const { rows } = await ctx.db.query<{ id: string }>(
    `insert into accounts (network, address, vault, bump, program_id, verified_at) values ($1,$2,$3,$4,$5, now())
     on conflict (network, address) do update set verified_at = now() returning id`,
    [network, address, vault.toBase58(), onchain.bump, chain.net.programId],
  )
  const accountId = Number(rows[0].id)
  await ctx.db.query(
    `insert into signers (account_id, network, credential_id, public_key, kind, rp_id) values ($1,$2,$3,$4,$5,$6)
     on conflict (account_id, public_key) do update
       set removed_at = null, credential_id = excluded.credential_id, kind = excluded.kind, rp_id = excluded.rp_id`,
    [accountId, network, reg.credentialId, b64url(reg.publicKey), reg.kind, reg.rpId],
  )
  await syncSigners(ctx, network, accountId, onchain)
  return { accountId, address, vault: vault.toBase58(), onchain }
}

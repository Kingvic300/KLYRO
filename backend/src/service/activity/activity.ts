/**
 * Activity feed and indexer.
 *
 * Coverage: successful transactions only, at "confirmed" commitment. Klyro instructions on the
 * account (create, SOL/token transfers out, signer add/remove, policy changes), SOL received by
 * the vault, and tokens received by token accounts the vault owns. Guardian, session-key and
 * recovery events do not exist in the program yet, so none are produced.
 *
 * Dedup: one row per (account, signature, instruction index). The relayer and the indexer use
 * the same key, so an event seen by both is stored once. Receipts use negative indexes.
 */
import { PublicKey, type VersionedTransactionResponse } from '@solana/web3.js'
import { associatedTokenAddress, decodeKlyroIx } from '@klyro/sdk/protocol'
import type { Ctx } from '../../configuration/context'
import type { Chain } from '../../gateway/solana/solana'
import { readOnchain, syncSigners } from '../accounts/registry'
import { b64url, jsonSafe } from '../../utils/encoding'
import { tx, type Tx } from '../../data/db'
import { withTimeout } from '../../gateway/solana/solana'
import type { JobRow } from '../relayer/relayer'

interface Event {
  kind: string
  ixIndex: number
  detail: Record<string, unknown>
}

export function klyroEvents(t: VersionedTransactionResponse, programId: string, account: { address: string; vault: string }): Event[] {
  if (t.meta?.err) return []
  const keys = t.transaction.message.getAccountKeys({ accountKeysFromLookups: t.meta?.loadedAddresses })
  const at = (i: number) => keys.get(i)?.toBase58()
  const out: Event[] = []
  t.transaction.message.compiledInstructions.forEach((ix, i) => {
    if (at(ix.programIdIndex) !== programId) return
    const d0 = decodeKlyroIx(ix.data)
    const acctIdx = d0 && (d0.name === 'approve_recovery' || d0.name === 'execute_recovery') ? 0 : 1
    if (at(ix.accountKeyIndexes[acctIdx]) !== account.address) return
    const d = decodeKlyroIx(ix.data)
    if (!d) return
    switch (d.name) {
      case 'create_account':
        return out.push({ kind: 'account_created', ixIndex: i, detail: { publicKey: b64url(d.publicKey), kind: d.kind } })
      case 'transfer_sol':
        return out.push({ kind: 'transfer_sol', ixIndex: i, detail: { recipient: d.recipient, lamports: d.lamports.toString(), nonce: d.nonce.toString() } })
      case 'transfer_token':
        return out.push({ kind: 'transfer_token', ixIndex: i, detail: { recipient: d.recipient, amount: d.amount.toString(), mint: at(ix.accountKeyIndexes[4]), nonce: d.nonce.toString() } })
      case 'add_signer':
        return out.push({ kind: 'signer_added', ixIndex: i, detail: { publicKey: b64url(d.publicKey), kind: d.kind, nonce: d.nonce.toString() } })
      case 'remove_signer':
        return out.push({ kind: 'signer_removed', ixIndex: i, detail: { publicKey: b64url(d.publicKey), nonce: d.nonce.toString() } })
      case 'set_policy':
        return out.push({ kind: 'policy_changed', ixIndex: i, detail: { policy: jsonSafe(d.policy), nonce: d.nonce.toString() } })
      case 'set_recovery':
        return out.push({ kind: 'guardians_changed', ixIndex: i, detail: { guardians: d.guardians, threshold: d.threshold, timelockSecs: d.timelockSecs, nonce: d.nonce.toString() } })
      case 'cancel_recovery':
        return out.push({ kind: 'recovery_cancelled', ixIndex: i, detail: { nonce: d.nonce.toString() } })
      case 'initiate_recovery':
        return out.push({ kind: 'recovery_started', ixIndex: i, detail: { newPublicKey: b64url(d.newPublicKey), kind: d.kind } })
      case 'approve_recovery':
        return out.push({ kind: 'recovery_approved', ixIndex: i, detail: { guardianIndex: d.guardianIndex } })
      case 'execute_recovery':
        return out.push({ kind: 'recovery_executed', ixIndex: i, detail: {} })
    }
  })
  // Receipts into the vault.
  for (let k = 0; k < keys.length; k++) {
    if (at(k) !== account.vault) continue
    const delta = BigInt(t.meta!.postBalances[k]) - BigInt(t.meta!.preBalances[k])
    const outgoing = out.some((e) => e.kind === 'transfer_sol')
    if (delta > 0n && !outgoing) out.push({ kind: 'sol_received', ixIndex: -1, detail: { lamports: delta.toString() } })
  }
  const pre = new Map((t.meta?.preTokenBalances ?? []).map((b) => [b.accountIndex, b]))
  for (const b of t.meta?.postTokenBalances ?? []) {
    if (b.owner !== account.vault) continue
    const before = BigInt(pre.get(b.accountIndex)?.uiTokenAmount.amount ?? '0')
    const delta = BigInt(b.uiTokenAmount.amount) - before
    if (delta > 0n) out.push({ kind: 'token_received', ixIndex: -2 - b.accountIndex, detail: { mint: b.mint, amount: delta.toString(), decimals: b.uiTokenAmount.decimals } })
  }
  return out
}

async function insert(c: Tx | Ctx['db'], accountId: number, network: string, e: Event, signature: string, slot: number, blockTime: number | null, source: 'relayer' | 'indexer') {
  await c.query(
    `insert into activity (account_id, network, kind, signature, ix_index, slot, block_time, status, detail, source)
     values ($1,$2,$3,$4,$5,$6, to_timestamp($7), 'confirmed', $8, $9)
     on conflict (account_id, signature, ix_index) do nothing`,
    [accountId, network, e.kind, signature, e.ixIndex, slot, blockTime, JSON.stringify(e.detail), source],
  )
}

const KIND: Record<string, string> = { transfer_sol: 'transfer_sol', transfer_token: 'transfer_token', add_signer: 'signer_added', remove_signer: 'signer_removed', set_policy: 'policy_changed', set_recovery: 'guardians_changed', cancel_recovery: 'recovery_cancelled' }

/** Called by the relayer when its own transaction confirms. ixIndex is the Klyro instruction's position. */
export async function recordRelayActivity(c: Tx, j: JobRow & { signature: string }, slot: number, blockTime: number | null, fee: bigint, ixIndex: number) {
  const a = j.action.action as Record<string, unknown>
  const detail: Record<string, unknown> = { ...a, nonce: j.nonce, fee: fee.toString(), feeMode: j.fee_mode, relayJob: j.id }
  delete detail.type
  await insert(c, Number(j.account_id), j.network, { kind: KIND[j.action_type] ?? j.action_type, ixIndex, detail }, j.signature, slot, blockTime, 'relayer')
}

/** Index of the first Klyro instruction in a transaction (the relayer builds exactly one). */
export function klyroIxIndex(t: VersionedTransactionResponse, programId: string) {
  const keys = t.transaction.message.getAccountKeys({ accountKeysFromLookups: t.meta?.loadedAddresses })
  return t.transaction.message.compiledInstructions.findIndex((ix) => keys.get(ix.programIdIndex)?.toBase58() === programId)
}

const PAGE = 200

/** Indexes one address from its checkpoint forward, oldest first. Each signature commits with its checkpoint. */
async function indexAddress(ctx: Ctx, chain: Chain, acct: { id: number; address: string; vault: string }, address: string) {
  const net = chain.net.name
  const { rows } = await ctx.db.query<{ last_signature: string | null }>('select last_signature from indexer_checkpoints where network = $1 and address = $2', [net, address])
  const until = rows[0]?.last_signature ?? undefined
  const sigs: { signature: string; err: unknown; slot: number }[] = []
  let before: string | undefined
  for (;;) {
    const page = await withTimeout(chain.conn.getSignaturesForAddress(new PublicKey(address), { until, before, limit: PAGE }, 'confirmed'), 10_000, 'signatures')
    sigs.push(...page)
    if (page.length < PAGE) break
    before = page[page.length - 1].signature
  }
  let signersChanged = false
  for (const s of sigs.reverse()) {
    const events: Event[] = []
    let slot = s.slot
    let blockTime: number | null = null
    if (!s.err) {
      const t = await withTimeout(chain.conn.getTransaction(s.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }), 10_000, 'transaction')
      if (!t) return // not available yet; resume from the checkpoint next tick
      slot = t.slot
      blockTime = t.blockTime ?? null
      events.push(...klyroEvents(t, chain.net.programId, acct))
    }
    await tx(ctx.db, async (c) => {
      for (const e of events) await insert(c, acct.id, net, e, s.signature, slot, blockTime, 'indexer')
      await c.query(
        `insert into indexer_checkpoints (network, address, last_signature, last_slot, updated_at) values ($1,$2,$3,$4, now())
         on conflict (network, address) do update set last_signature = excluded.last_signature, last_slot = excluded.last_slot, updated_at = now()`,
        [net, address, s.signature, slot],
      )
    })
    if (events.some((e) => e.kind === 'signer_removed' || e.kind === 'signer_added' || e.kind === 'recovery_executed')) signersChanged = true
  }
  if (signersChanged) {
    const onchain = await readOnchain(chain, acct.address)
    if (onchain) await syncSigners(ctx, net, acct.id, onchain)
  }
  return sigs.length
}

export async function indexTick(ctx: Ctx, onlyAccountId?: number) {
  let n = 0
  for (const chain of Object.values(ctx.chains)) {
    if (!chain) continue
    const { rows } = await ctx.db.query<{ id: string; address: string; vault: string }>(
      `select id, address, vault from accounts where network = $1 ${onlyAccountId ? 'and id = $2' : ''} order by id`,
      onlyAccountId ? [chain.net.name, onlyAccountId] : [chain.net.name],
    )
    for (const r of rows) {
      const acct = { id: Number(r.id), address: r.address, vault: r.vault }
      const watch = [acct.address, acct.vault]
      if (chain.net.usdcMint) watch.push(associatedTokenAddress(acct.vault, chain.net.usdcMint))
      for (const a of watch) {
        try {
          n += (await indexAddress(ctx, chain, acct, a)) ?? 0
        } catch (e) {
          ctx.log.warn({ address: a, err: (e as Error).message }, 'indexing failed; will retry from checkpoint')
        }
      }
    }
  }
  return n
}

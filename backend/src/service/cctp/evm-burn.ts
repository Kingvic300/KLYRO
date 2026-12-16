/**
 * USDC from a person's own EVM wallet (Monad) to their Klyro account on Stellar, through Circle CCTP: no bridge fee.
 *
 *   1. The wallet's passkey signs one operation: approve exactly the amount, burn it for the person's own Stellar account
 *      through Circle's forwarder, pay Klyro's fee. The phone refuses anything else (@klyro/sdk/verify/evm checkEvmBurn).
 *   2. After the burn is sent, it is recorded here (the transaction hash is what Circle's attestation is looked up by).
 *   3. burnTick waits for Circle's attestation, checks the message is exactly this burn, and submits the mint; Circle's
 *      forwarder mints and credits the Stellar account in one step. Klyro holds none of the money at any point.
 */
import { CCTP_EVM } from '@klyro/sdk/verify/evm'
import type { Ctx } from '../../configuration/context'
import { randomToken } from '../../utils/encoding'
import { event } from '../stellar/events'
import { stellarNet } from '../stellar/net'
import { fromUnits } from '../stellar/actions'
import { completeEvmBurn, DOMAIN } from './cctp'

/** Networks (by Klyro's EVM network id) that can burn to Stellar on this deployment. */
export const burnChains = (ctx: Ctx) => new Set(ctx.cfg.CCTP_BURN_FROM.split(',').map((x) => x.trim()).filter(Boolean))

/** Why a burn from this EVM network cannot run here, or null. Mainnet only: Circle's addresses in the SDK are mainnet. */
export function burnOff(ctx: Ctx, network: string, chainId: number): string | null {
  if (!burnChains(ctx).has(network)) return 'Sending to Stellar through Circle is not switched on for this network.'
  if (ctx.cfg.STELLAR_NETWORK !== 'mainnet') return 'Sending to Stellar through Circle runs on mainnet only.'
  if (!CCTP_EVM[chainId]) return 'Circle is not set up for this network in Klyro.'
  if (!stellarNet(ctx)) return 'Stellar is not on.'
  return null
}

const SOURCE_DOMAIN: Record<string, number> = { monad: DOMAIN.monad }
const MAX_ATTEMPTS = 8

export async function recordBurn(ctx: Ctx, o: { address: string; network: string; amount: string; burnTx: string }) {
  const id = `cb_${randomToken(8)}`
  await ctx.db.query(`insert into cctp_burns (id, address, network, amount, burn_tx) values ($1,$2,$3,$4,$5) on conflict (burn_tx) do nothing`, [id, o.address, o.network, o.amount, o.burnTx])
  await event(ctx, { address: o.address, kind: 'bridge', title: `Sending ${o.amount} USDC from ${o.network === 'monad' ? 'Monad' : o.network} to your Stellar account`, detail: { burnTx: o.burnTx, via: 'circle' } }).catch(() => null)
}

export function publicBurn(o: Record<string, any>) {
  return {
    id: o.id,
    network: o.network,
    amount: o.amount,
    status: o.status as 'burning' | 'minting' | 'minted' | 'failed',
    burnTx: o.burn_tx,
    mintTx: o.mint_tx ?? null,
    received: o.minted_units ? fromUnits(BigInt(o.minted_units)) : null,
    note: o.status === 'failed' ? 'This needs a person at Klyro to finish. Your USDC was burned and is safe with Circle.' : null,
    createdAt: o.created_at,
  }
}

export async function burnsOf(ctx: Ctx, address: string) {
  const { rows } = await ctx.db.query('select * from cctp_burns where address = $1 order by created_at desc limit 30', [address])
  return rows.map(publicBurn)
}

const toCctpUnits = (usdc: string) => {
  const [w, f = ''] = usdc.split('.')
  return BigInt(w || '0') * 1_000_000n + BigInt((f + '000000').slice(0, 6) || '0')
}

/** Follows open burns (worker): waits for Circle, then mints once. */
export async function burnTick(ctx: Ctx) {
  const n = stellarNet(ctx)
  if (!n || burnChains(ctx).size === 0) return
  // Burns the send path could not record: try again until they are in.
  for (let k = 0; k < 20; k++) {
    const raw = await ctx.redis.lpop('cctp:unrecorded').catch(() => null)
    if (!raw) break
    try {
      await recordBurn(ctx, JSON.parse(raw))
    } catch (e) {
      await ctx.redis.rpush('cctp:unrecorded', raw).catch(() => {})
      ctx.log.warn({ err: (e as Error).message }, 'cctp: recording a saved burn failed again')
      break
    }
  }
  const { rows } = await ctx.db.query(`select * from cctp_burns where status = 'burning' and created_at > now() - interval '7 days' order by created_at limit 20`)
  for (const o of rows) {
    const domain = SOURCE_DOMAIN[o.network]
    if (domain === undefined) continue
    try {
      // Claim it first: two workers must never both submit the mint.
      const claimed = await ctx.db.query(`update cctp_burns set status = 'minting', attempts = attempts + 1, updated_at = now() where id = $1 and status = 'burning' returning *`, [o.id])
      if (!claimed.rows[0]) continue
      const done = await completeEvmBurn(ctx, n, domain, o.burn_tx, { cctpUnits: toCctpUnits(o.amount), recipient: o.address })
      if (!done) {
        // Circle has not attested yet: back to waiting (not counted as a failure).
        await ctx.db.query(`update cctp_burns set status = 'burning', attempts = attempts - 1, updated_at = now() where id = $1`, [o.id])
        continue
      }
      await ctx.db.query(`update cctp_burns set status = 'minted', mint_tx = $2, minted_units = $3, error = null, updated_at = now() where id = $1`, [o.id, done.hash, done.stellarUnits.toString()])
      await event(ctx, { address: o.address, kind: 'bridge', title: `Received ${fromUnits(done.stellarUnits)} USDC from ${o.network === 'monad' ? 'Monad' : o.network}`, detail: { burnTx: o.burn_tx, mintTx: done.hash, via: 'circle' } }).catch(() => null)
    } catch (e) {
      const msg = (e as Error).message.slice(0, 220)
      const tries = Number(o.attempts ?? 0) + 1
      // A mismatched message never gets better: stop at once. Anything else is retried a few times, then left for a person.
      const final = /is not a transfer|different amount|different Stellar account/.test(msg) || tries >= MAX_ATTEMPTS
      await ctx.db.query(`update cctp_burns set status = $2, error = $3, updated_at = now() where id = $1`, [o.id, final ? 'failed' : 'burning', msg])
      ctx.log.error({ burn: o.id, err: msg, final }, 'cctp: finishing a burn to Stellar failed')
    }
  }
}

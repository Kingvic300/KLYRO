/**
 * USDC on Sui bought with naira, without a bridge: Linq pays the USDC on Sui, Klyro takes its buy fee and forwards the rest
 * to the buyer's Sui account.
 *
 * Linq pays an address made for that one order, whose key comes from the Sui sponsor's key and the order ID. So it only
 * ever holds that order's money: nothing to match, nothing the treasury can sweep, and a repeated forward finds it empty.
 * Changing SUI_SPONSOR_SECRET changes these addresses: finish open orders first.
 */
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519'
import { decodeSuiPrivateKey } from '@mysten/sui/cryptography'
import { Transaction } from '@mysten/sui/transactions'
import { blake2b } from '@noble/hashes/blake2.js'
import type { Ctx } from '../../configuration/context'
import { buildTransfer, fromUnits, sameType, suiNet, toUnits, type SuiNet } from '../../gateway/sui'

/** Linq refuses a Sui order above $1000. */
const MOST = 1_000

/** The Sui network Linq can pay on for this token and amount (in USDC), or null: then the purchase goes through the bridge as before. */
export function suiDirect(ctx: Ctx, d: { chain: string; token: string | null }, usdc: number): SuiNet | null {
  if (!ctx.cfg.BUY_SUI_DIRECT || usdc > MOST || d.chain !== 'sui' || !d.token) return null
  const n = suiNet(ctx)
  return n && n.name === 'mainnet' && sameType(d.token, n.usdc) ? n : null
}

/** The order's own keypair. */
export const orderKey = (n: Pick<SuiNet, 'sponsor'>, orderId: string) =>
  Ed25519Keypair.fromSecretKey(blake2b(new TextEncoder().encode(`klyro:sui-buy:v1:${orderId}`), { key: decodeSuiPrivateKey(n.sponsor.getSecretKey()).secretKey, dkLen: 32 }))

/** After a forward was sent and not seen to work, how long before another is built. Sui settles in seconds; a failing one costs gas. */
const RETRY_MS = 10 * 60_000
const LATE_MS = 2 * 3600_000

type Row = Record<string, any>

/** What the chain says about a digest: 'ok', 'failed', or null when it is not there. */
async function outcome(n: SuiNet, digest: string) {
  const r = await n.client.getTransaction({ digest }).catch(() => null)
  if (!r) return null
  return r.$kind === 'Transaction' && r.Transaction.status.success ? 'ok' : 'failed'
}

/** Linq says the order is paid: once its USDC is at the order's address, sends it on. Safe to call again at any time. */
export async function deliverSui(ctx: Ctx, o: Row): Promise<Row> {
  const n = suiNet(ctx)
  if (!n || o.delivered_tx) return o
  const set = async (sql: string, args: unknown[] = []) => (await ctx.db.query(`update onramp_orders set ${sql}, updated_at = now() where id = $1 returning *`, [o.id, ...args])).rows[0] ?? o
  const done = (digest: string) => set(`status = 'delivered', delivered_tx = $2, delivered_amount = deliver_usdc, error = null`, [digest])

  // An earlier try may have landed without Klyro hearing back.
  if (o.settle_tx) {
    const was = await outcome(n, o.settle_tx)
    if (was === 'ok') return done(o.settle_tx)
    if (Date.now() - new Date(o.updated_at).getTime() < RETRY_MS) return o
  }
  const total = toUnits(o.amount_usdc, 6)
  const deliver = toUnits(o.deliver_usdc, 6)
  const { balance } = await n.client.getBalance({ owner: o.settle_address, coinType: n.usdc })
  if (BigInt(balance.balance) < total) {
    if (!o.error && Date.now() - new Date(o.updated_at).getTime() > LATE_MS) {
      const { rows } = await ctx.db.query('update onramp_orders set error = $2 where id = $1 and error is null returning *', [o.id, 'Your naira was received, but the USDC has not reached Klyro on Sui yet. Klyro support is checking it by hand; your money is safe.'])
      return rows[0] ?? o
    }
    return o
  }

  // One worker at a time. A crash here is freed by healBuys after 15 minutes.
  const { rows } = await ctx.db.query(
    `update onramp_orders set delivered_tx = 'bridging', received_tx = settle_address, updated_at = now() where id = $1 and status = 'received' and delivered_tx is null returning *`,
    [o.id],
  )
  if (!rows[0]) return o
  let sent = false
  try {
    const key = orderKey(n, o.id)
    if (key.toSuiAddress() !== o.settle_address) throw new Error('the order address does not match the Sui key: was SUI_SPONSOR_SECRET changed?')
    const bytes = await buildTransfer(n, o.settle_address, o.dest_recipient, 'USDC', deliver, { fee: { to: n.sponsor.toSuiAddress(), amount: total - deliver } })
    const digest = await Transaction.from(bytes).getDigest()
    const signatures = [(await key.signTransaction(bytes)).signature, (await n.sponsor.signTransaction(bytes)).signature]
    await set('settle_tx = $2', [digest])
    sent = true
    const r = await n.client.executeTransaction({ transaction: bytes, signatures })
    if (r.$kind !== 'Transaction' || !r.Transaction.status.success) throw new Error('Sui ran the transfer but it failed')
    return await done(digest)
  } catch (e) {
    const err = (e as Error).message.slice(0, 160)
    ctx.log.error({ order: o.id, err, sent }, 'buy: forwarding USDC on Sui failed; it is tried again')
    // Free it either way. After a send, settle_tx makes the next pass ask the chain before building another.
    return set(`delivered_tx = null, error = $2`, [`Sending your USDC on Sui did not finish (${fromUnits(deliver, 6)} USDC). Klyro is trying again; your money is safe.`])
  }
}

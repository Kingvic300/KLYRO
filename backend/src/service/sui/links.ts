/**
 * Claim links on Sui: who made each, what is in it, and claiming it once. Sui is the truth about whether a link is open; the row here
 * is the label. Klyro never has a link's key: whoever claims signs with it on their own device.
 */
import { verifyTransactionSignature } from '@mysten/sui/verify'
import { TransactionDataBuilder } from '@mysten/sui/transactions'
import { normalizeSuiAddress, toBase64 } from '@mysten/sui/utils'
import type { Ctx } from '../../configuration/context'
import { ApiError, bad, notFound } from '../../exception/errors'
import type { SuiNet } from '../../gateway/sui'
import { buildClaim, readLink, type LinkBag } from '../../gateway/sui-links'
import { decodeB64, randomToken } from '../../utils/encoding'
import { live } from '../ids/registry'
import { pushTo } from '../stellar/push'

export interface SuiLink {
  key: string
  wallet: string
  sender: string
  network: string
  asset: 'SUI' | 'USDC'
  amount: string
  note: string | null
  status: 'preparing' | 'open' | 'claimed' | 'cancelled'
  claim_tx: string | null
  created_at: Date
}

const TAKEN = () => new ApiError(409, 'claimed', 'Someone already took this money. A link works only once.')
const CANCELLED = () => new ApiError(410, 'cancelled', 'The sender took this money back.')

export async function findLink(ctx: Ctx, n: SuiNet, key: string) {
  const { rows } = await ctx.db.query<SuiLink>('select * from sui_links where key = $1 and network = $2', [normalizeSuiAddress(key), n.name])
  return rows[0] ?? null
}

/** Kept before the passkey signs, so a link that was made is never unknown here. */
export async function keepLink(ctx: Ctx, l: Pick<SuiLink, 'key' | 'wallet' | 'sender' | 'network' | 'asset' | 'amount' | 'note'>) {
  const { rowCount } = await ctx.db.query(
    `insert into sui_links (key, wallet, sender, network, asset, amount, note) values ($1,$2,$3,$4,$5,$6,$7)
     on conflict (key) do update set asset = excluded.asset, amount = excluded.amount, note = excluded.note, sender = excluded.sender, updated_at = now()
       where sui_links.wallet = excluded.wallet and sui_links.status = 'preparing'`,
    [normalizeSuiAddress(l.key), l.wallet, normalizeSuiAddress(l.sender), l.network, l.asset, l.amount, l.note],
  )
  if (!rowCount) throw bad('That link was already used. Make a new one.', 'link_used')
}

const mark = (ctx: Ctx, key: string, status: SuiLink['status'], from: SuiLink['status'][], more: { to?: string; tx?: string } = {}) =>
  ctx.db.query(`update sui_links set status = $2, claimed_to = coalesce($4, claimed_to), claim_tx = coalesce($5, claim_tx), updated_at = now() where key = $1 and status = any($3) and (status <> 'claimed' or claim_tx is null) returning wallet`, [key, status, from, more.to ?? null, more.tx ?? null])

export const linkMade = (ctx: Ctx, key: string) => mark(ctx, normalizeSuiAddress(key), 'open', ['preparing'])
export const linkCancelled = (ctx: Ctx, key: string, tx: string) => mark(ctx, normalizeSuiAddress(key), 'cancelled', ['preparing', 'open', 'claimed'], { tx })

/** The link as Sui has it now, with the row brought up to date. A gone bag means claimed, unless it was cancelled here. */
export async function settleLink(ctx: Ctx, n: SuiNet, l: SuiLink): Promise<{ link: SuiLink; bag: LinkBag | null }> {
  if (l.status === 'claimed' || l.status === 'cancelled') return { link: l, bag: null }
  const bag = await readLink(n, l.key)
  // Someone could make a bag for the same address with other money: only the one this account made counts.
  const ours = bag && bag.owner === l.sender
  if (ours && l.status === 'preparing') await linkMade(ctx, l.key)
  if (!ours && l.status === 'open') await mark(ctx, l.key, 'claimed', ['open'])
  return { link: { ...l, status: ours ? 'open' : l.status === 'open' ? 'claimed' : l.status }, bag: ours ? bag : null }
}

/** For the person who opens the link: what it is and who sent it. */
export async function publicLink(ctx: Ctx, n: SuiNet, key: string) {
  const row = await findLink(ctx, n, key)
  if (!row) throw notFound('Klyro did not make this link.')
  const { link } = await settleLink(ctx, n, row)
  if (link.status === 'preparing') throw notFound('This link has no money in it yet.')
  const name = (await ctx.db.query<{ name: string }>(`select name from stellar_usernames where address = $1 and ${live()} limit 1`, [link.wallet])).rows[0]?.name
  return { state: link.status, asset: link.asset, amount: link.amount, note: link.note, from: name ? `${name}@klyro` : null }
}

/** The person's own links, newest first. */
export async function linksOf(ctx: Ctx, n: SuiNet, wallet: string) {
  const { rows } = await ctx.db.query<SuiLink>(`select * from sui_links where wallet = $1 and network = $2 and (status <> 'preparing' or created_at > now() - interval '1 day') order by created_at desc limit 30`, [wallet, n.name])
  const items = await Promise.all(rows.map((l) => settleLink(ctx, n, l).then((s) => ({ ...s.link, unsure: false }), () => ({ ...l, unsure: true }))))
  return { items: items.filter((l) => l.status !== 'preparing').map((l) => ({ key: l.key, asset: l.asset, amount: l.amount, note: l.note, state: l.unsure ? ('unknown' as const) : l.status, at: l.created_at.toISOString() })) }
}

/** Opens a link for claiming, or says plainly why it can't be. */
async function openFor(ctx: Ctx, n: SuiNet, key: string) {
  const row = await findLink(ctx, n, key)
  if (!row) throw notFound('Klyro did not make this link.')
  const { link, bag } = await settleLink(ctx, n, row)
  if (link.status === 'claimed') throw TAKEN()
  if (link.status === 'cancelled') throw CANCELLED()
  if (!bag?.coins.length) throw notFound('This link has no money in it yet.')
  return { link, bag }
}

/** The claim to sign with the link's key: everything in it to `to`, gas paid by Klyro. */
export async function prepareClaim(ctx: Ctx, n: SuiNet, key: string, toIn: string) {
  const { link, bag } = await openFor(ctx, n, key)
  const to = normalizeSuiAddress(toIn)
  if (to === link.key || /^0x0+[0-9a-f]?$/.test(to)) throw bad('That is not an address that can hold money.')
  let bytes: Uint8Array
  try {
    bytes = await buildClaim(n, link.key, bag, to)
  } catch (e) {
    // The build runs the claim on Sui's node: if someone was faster, it fails there. Say which it was.
    await openFor(ctx, n, key)
    throw e
  }
  const id = randomToken(16)
  await ctx.redis.set(`sui:claim:${id}`, JSON.stringify({ key: link.key, to, bytes: toBase64(bytes) }), 'EX', 120)
  return { id, txBytes: toBase64(bytes) }
}

/**
 * Sends a signed claim. Two people at once: Sui takes one, and the other is told it is gone. Sending the same claim again is harmless: it
 * is the same transaction, so it pays the same person once and answers the same.
 */
export async function submitClaim(ctx: Ctx, n: SuiNet, key: string, id: string, signature: string) {
  const raw = await ctx.redis.get(`sui:claim:${id}`)
  const prep = raw ? (JSON.parse(raw) as { key: string; to: string; bytes: string }) : null
  if (!prep || prep.key !== normalizeSuiAddress(key)) throw bad('That took too long. Claim it again.', 'claim_timeout')
  const bytes = decodeB64(prep.bytes)
  await verifyTransactionSignature(bytes, signature, { address: prep.key, offline: true }).catch(() => {
    throw new ApiError(401, 'unauthorized', 'That is not this link’s key.')
  })
  let digest: string
  try {
    const res = await n.client.executeTransaction({ transaction: bytes, signatures: [signature, (await n.sponsor.signTransaction(bytes)).signature] })
    const t = res.Transaction ?? res.FailedTransaction!
    if (res.$kind !== 'Transaction' || !t.status.success) throw new Error(t.status.success ? 'refused' : t.status.error.message)
    digest = t.digest
  } catch (e) {
    ctx.log.warn({ link: prep.key, err: (e as Error).message }, 'sui link claim failed')
    // The answer may be lost and the money paid: look for this very transaction before saying someone else took it.
    const sent = TransactionDataBuilder.getDigestFromBytes(bytes)
    const landed = await n.client.getTransaction({ digest: sent }).then((r) => r.$kind === 'Transaction' && r.Transaction.status.success, () => false)
    if (!landed) {
      await openFor(ctx, n, key)
      throw new ApiError(422, 'refused', 'Sui refused this claim. The money is still in the link: try again.')
    }
    digest = sent
  }
  await n.client.waitForTransaction({ digest }).catch(() => {})
  const { rows } = await mark(ctx, prep.key, 'claimed', ['open', 'preparing', 'claimed'], { to: prep.to, tx: digest })
  const link = await findLink(ctx, n, prep.key)
  if (rows[0] && link) await pushTo(ctx, link.wallet, { title: 'Your link was claimed', body: `${link.amount} ${link.asset} was picked up.`, url: '/app/pay?mode=link', tag: `link-${prep.key.slice(2, 18)}`, ttl: 86_400 }).catch(() => {})
  return { digest, explorer: `https://suiscan.xyz/${n.name}/tx/${digest}`, to: prep.to }
}

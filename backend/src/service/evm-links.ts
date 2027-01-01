/**
 * Claim links on Base, Monad and the other EVM networks: who made each, what is in it, and claiming it once. The money waits in a smart
 * wallet of the link's own (evmLinkAddress in @klyro/sdk/verify/evm); the network is the truth about whether it is still there, and the
 * row here is the label. Klyro never has a link's key: whoever claims signs with it on their own device.
 */
import { formatUnits, getAddress, isAddress, parseUnits, recoverAddress, type Address, type Hex } from 'viem'
import { evmLinkOwners, evmLinkPayout } from '@klyro/sdk/verify/evm'
import { assertChainEnabled } from '../chains/switches'
import type { Ctx } from '../configuration/context'
import { ApiError, bad, notFound, unavailable } from '../exception/errors'
import { addressSignature, balancesOn, buildOperation, evmNet, landed, opIn, opOut, publicClient, submitOperation, type EvmNet, type Op06, type Sponsor } from '../gateway/evm-wallet'
import { randomToken } from '../utils/encoding'
import { live } from './ids/registry'
import { pushTo } from './stellar/push'
import { countOp } from './treasury/volume'

export interface EvmLink {
  key: string
  address: string
  wallet: string
  sender: string
  network: string
  asset: 'native' | 'USDC'
  amount: string
  note: string | null
  status: 'preparing' | 'open' | 'claimed' | 'cancelled'
  claimed_to: string | null
  claim_tx: string | null
  tries: number
  created_at: Date
}

/** Claims Klyro pays gas for on one link. One is enough; the rest are for a transaction that failed. */
const MAX_TRIES = 4
const TAKEN = () => new ApiError(409, 'claimed', 'Someone already took this money. A link works only once.')
const CANCELLED = () => new ApiError(410, 'cancelled', 'The sender took this money back.')
const EMPTY = () => notFound('This link has no money in it yet. If it was just made, try again in a moment.')

const symbolOf = (n: EvmNet, l: Pick<EvmLink, 'asset'>) => (l.asset === 'native' ? n.native.symbol : 'USDC')

export async function findLink(ctx: Ctx, key: string) {
  if (!isAddress(key, { strict: false })) throw bad('That is not a claim link.')
  const { rows } = await ctx.db.query<EvmLink>('select * from evm_links where key = $1', [key.toLowerCase()])
  return rows[0] ?? null
}

/** Kept before the passkey signs, so a link that was made is never unknown here. */
export async function keepLink(ctx: Ctx, l: Pick<EvmLink, 'key' | 'address' | 'wallet' | 'sender' | 'network' | 'asset' | 'amount' | 'note'>) {
  const { rowCount } = await ctx.db.query(
    `insert into evm_links (key, address, wallet, sender, network, asset, amount, note) values ($1,$2,$3,$4,$5,$6,$7,$8)
     on conflict (key) do update set network = excluded.network, asset = excluded.asset, amount = excluded.amount, note = excluded.note, updated_at = now()
       where evm_links.wallet = excluded.wallet and evm_links.address = excluded.address and evm_links.status = 'preparing'`,
    [l.key, l.address, l.wallet, l.sender, l.network, l.asset, l.amount, l.note],
  )
  if (!rowCount) throw bad('That link was already used. Make a new one.', 'link_used')
}

export const linkMade = (ctx: Ctx, key: string) => ctx.db.query(`update evm_links set status = 'open', updated_at = now() where key = $1 and status = 'preparing'`, [key])

/**
 * The link was emptied to `to`: cancelled when that is the wallet that made it. While the transaction is still pending only where it was
 * going is kept, so the label is right once it lands.
 */
export const linkClosed = (ctx: Ctx, key: string, e: { to: string; tx: string; pending?: boolean }) =>
  ctx.db.query<{ status: string }>(
    `update evm_links set claimed_to = $2, claim_tx = $3, updated_at = now(), status = case when $4 then status when $2 = sender then 'cancelled' else 'claimed' end
      where key = $1 and (status in ('preparing', 'open') or claim_tx is null) returning status`,
    [key, e.to.toLowerCase(), e.tx, !!e.pending],
  )

/**
 * The link as the network has it now, with the row brought up to date. A link's wallet only exists once it has been emptied, so an empty
 * address without one is money that has not been seen yet (a node may be a block behind), never a claim.
 */
export async function settleLink(ctx: Ctx, n: EvmNet, l: EvmLink): Promise<{ link: EvmLink; held: boolean; deployed: boolean }> {
  if (l.status === 'claimed' || l.status === 'cancelled') return { link: l, held: false, deployed: true }
  const address = l.address as Address
  const [bal, code] = await Promise.all([balancesOn(n, address), publicClient(n).getCode({ address })])
  const deployed = !!code && code !== '0x'
  const held = l.asset === 'native' ? bal.native >= parseUnits(l.amount, 18) : bal.usdc >= parseUnits(l.amount, 6)
  const status = held ? 'open' : deployed ? (l.claimed_to === l.sender ? 'cancelled' : 'claimed') : l.status
  if (status !== l.status) await ctx.db.query(`update evm_links set status = $2, updated_at = now() where key = $1 and status = $3`, [l.key, status, l.status])
  return { link: { ...l, status }, held, deployed }
}

async function netOf(ctx: Ctx, l: EvmLink) {
  const n = evmNet(ctx, l.network)
  if (!n) throw unavailable('That network is not available right now. The money is still in the link.', 'network_mismatch')
  return n
}

async function known(ctx: Ctx, key: string) {
  const row = await findLink(ctx, key)
  if (!row) throw notFound('Klyro did not make this link.')
  return row
}

/** For the person who opens the link: what it is, who sent it, and what their device needs to check the claim. */
export async function publicLink(ctx: Ctx, key: string) {
  const row = await known(ctx, key)
  const n = await netOf(ctx, row)
  const { link } = await settleLink(ctx, n, row)
  if (link.status === 'preparing') throw EMPTY()
  const name = (await ctx.db.query<{ name: string }>(`select name from stellar_usernames where address = $1 and ${live()} limit 1`, [link.wallet])).rows[0]?.name
  return { state: link.status, network: n.id, networkName: n.name, chainId: n.chain.id, asset: link.asset, symbol: symbolOf(n, link), amount: link.amount, usdc: n.usdc, owner: link.sender, note: link.note, from: name ? `${name}@klyro` : null }
}

/** The person's own links, newest first. */
export async function linksOf(ctx: Ctx, wallet: string) {
  const { rows } = await ctx.db.query<EvmLink>(`select * from evm_links where wallet = $1 and (status <> 'preparing' or created_at > now() - interval '1 day') order by created_at desc limit 30`, [wallet])
  const items = await Promise.all(
    rows.map(async (l) => {
      const n = evmNet(ctx, l.network)
      if (!n) return null
      const now = await settleLink(ctx, n, l).then((s) => s.link.status, () => 'unknown' as const)
      return now === 'preparing' ? null : { key: l.key, network: n.id, networkName: n.name, chainId: n.chain.id, usdc: n.usdc, owner: l.sender, asset: l.asset, symbol: symbolOf(n, l), amount: l.amount, note: l.note, state: now, at: l.created_at.toISOString() }
    }),
  )
  return { items: items.filter((l) => l !== null) }
}

/** Opens a link for claiming, or says plainly why it can't be. */
async function openFor(ctx: Ctx, key: string) {
  const row = await known(ctx, key)
  const n = await netOf(ctx, row)
  const { link, held, deployed } = await settleLink(ctx, n, row)
  if (link.status === 'claimed') throw TAKEN()
  if (link.status === 'cancelled') throw CANCELLED()
  if (!held) throw EMPTY()
  return { n, link, deployed }
}

/** The claim to sign with the link's key: everything in it to `to`, gas paid by Klyro. */
export async function prepareClaim(ctx: Ctx, sp: Sponsor, key: string, to: Address, canPay: (n: EvmNet, op: Op06) => Promise<void>) {
  const { n, link, deployed } = await openFor(ctx, key)
  if (n.userGas) throw unavailable(`Links on ${n.name} can't be opened right now. The money is still in the link.`, 'unsupported')
  await assertChainEnabled(ctx, 'evm', n.id)
  if (link.tries >= MAX_TRIES) throw new ApiError(429, 'limit', 'This link has failed too many times. Ask the sender to cancel it and make a new one.')
  const lower = to.toLowerCase()
  if (lower === link.address || lower === n.usdc.toLowerCase() || /^0x0{38}/.test(lower)) throw bad('That is not an address that can hold money.')
  const pay = evmLinkPayout({ key: link.key, owner: link.sender, asset: link.asset, amount: link.amount, usdc: n.usdc }, to)
  // A payment that would fail is still paid for by Klyro, so it is tried on the network first.
  await publicClient(n).estimateGas({ account: link.address as Address, to: pay.target, value: pay.value, data: pay.data }).catch((e: Error) => {
    if (!/revert/i.test(e.message)) throw unavailable(`${n.name} did not answer. The money is still in the link: try again.`, 'network')
    throw bad(`That address can’t receive ${symbolOf(n, link)} on ${n.name}. Use another one.`, 'recipient')
  })
  const { op, hash } = await buildOperation(n, sp, link.address as Address, evmLinkOwners(link.key, link.sender), deployed, [{ to: pay.target, value: pay.value, data: pay.data }])
  await canPay(n, op)
  const id = randomToken(16)
  await ctx.redis.set(`evm:claim:${id}`, JSON.stringify({ key: link.key, to: lower, hash, op: opOut(op) }), 'EX', 240)
  return { id, op: opOut(op), challenge: hash }
}

/**
 * Sends a signed claim. One at a time for each link, so two people at once can't both be sent: the network takes one, and the other is told
 * it is gone. Sending the same claim again is harmless: it is the same operation, so it pays once and answers the same.
 */
export async function submitClaim(ctx: Ctx, keyIn: string, id: string, signature: Hex) {
  const key = keyIn.toLowerCase()
  const raw = await ctx.redis.get(`evm:claim:${id}`)
  const prep = raw ? (JSON.parse(raw) as { key: string; to: string; hash: Hex; op: Record<keyof Op06, string> }) : null
  if (!prep || prep.key !== key) throw bad('That took too long. Claim it again.', 'claim_timeout')
  const by = await recoverAddress({ hash: prep.hash, signature }).catch(() => null)
  if (by?.toLowerCase() !== key) throw new ApiError(401, 'unauthorized', 'That is not this link’s key.')
  const row = await known(ctx, key)
  const n = await netOf(ctx, row)
  await assertChainEnabled(ctx, 'evm', n.id)
  const lock = `evm:claiming:${key}`
  if (!(await ctx.redis.set(lock, id, 'EX', 180, 'NX'))) throw new ApiError(409, 'busy', 'This link is being claimed right now. Try again in a moment.')
  const done = (hash: string, pending = false) => ({ hash, explorer: `${n.explorer}/tx/${hash}`, to: getAddress(prep.to), ...(pending ? { pending: true } : {}) })
  try {
    // The same claim sent again after its answer was lost.
    if (row.status === 'claimed' && row.claimed_to === prep.to && row.claim_tx) return done(row.claim_tx)
    const { rowCount } = await ctx.db.query('update evm_links set tries = tries + 1, updated_at = now() where key = $1 and tries < $2', [key, MAX_TRIES])
    if (!rowCount) throw new ApiError(429, 'limit', 'This link has failed too many times. Ask the sender to cancel it and make a new one.')
    let hash: string
    let pending = false
    try {
      const res = await submitOperation(ctx, n, { ...opIn(prep.op), signature: addressSignature(0, signature) }).catch(async (e: Error) => {
        // Refused before it was sent, so no gas was paid: the try is given back.
        await ctx.db.query('update evm_links set tries = tries - 1 where key = $1', [key])
        throw e
      })
      await countOp(ctx, n.id)
      if (!res.success && !res.pending) throw new Error(`the payment inside ${res.hash} failed`)
      hash = res.hash
      pending = res.pending
    } catch (e) {
      ctx.log.warn({ link: key, network: n.id, err: (e as Error).message }, 'evm link claim failed')
      // The answer may be lost and the money paid: look for this very operation before saying someone else took it.
      const tx = await landed(n, prep.hash)
      if (!tx) {
        await openFor(ctx, key)
        throw new ApiError(422, 'refused', `${n.name} refused this claim. The money is still in the link: try again.`)
      }
      hash = tx
    }
    const { rows } = await linkClosed(ctx, key, { to: prep.to, tx: hash, pending })
    if (rows[0]?.status === 'claimed') await pushTo(ctx, row.wallet, { title: 'Your link was claimed', body: `${trimmed(row.amount)} ${symbolOf(n, row)} on ${n.name} was picked up.`, url: '/app/pay?mode=link', tag: `link-${key.slice(2, 18)}`, ttl: 86_400 }).catch(() => {})
    return done(hash, pending)
  } finally {
    await ctx.redis.del(lock).catch(() => {})
  }
}

const trimmed = (a: string) => formatUnits(parseUnits(a, 18), 18)

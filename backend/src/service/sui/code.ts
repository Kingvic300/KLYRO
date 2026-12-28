/**
 * The recovery code on Sui. Nothing there can make anyone wait, so the code is the way back: its own Sui address is named,
 * with the owner's approval, as one that may sign for the wallet's address. With every device lost it puts the wallet's
 * recovered devices back in charge of the same address, or moves the money out. Off unless SUI_KEEP_ADDRESS.
 */
import { ed25519 } from '@noble/curves/ed25519.js'
import { Transaction } from '@mysten/sui/transactions'
import { fromBase64, normalizeSuiAddress, toBase64 } from '@mysten/sui/utils'
import { Ed25519PublicKey } from '@mysten/sui/keypairs/ed25519'
import type { Ctx } from '../../configuration/context'
import { ApiError, bad, unavailable } from '../../exception/errors'
import { usdPrice } from '../../gateway/market'
import { aliasesOf } from '../../gateway/sui-alias'
import { balances, buildTransfer, challengeFor, fromUnits, toUnits, type SuiNet } from '../../gateway/sui'
import { b64url, randomToken } from '../../utils/encoding'
import { event } from '../stellar/events'
import { countOp } from '../treasury/volume'
import { suiHome } from './home'
import { prepareSigners } from './keep'

type Home = NonNullable<Awaited<ReturnType<typeof suiHome>>>
const PREP_SECS = 240

/** The code named on the wallet's address (`current`: the code it has now). Null: not covered. */
export const codeOn = (h: Home) => h.kept.find((k) => k.address === h.address)?.code ?? null

/** Names the code (`owner`) on the wallet's Sui address, or takes every code off it (null). One step at a time; null when there is nothing to do. */
export async function prepareCode(ctx: Ctx, n: SuiNet, h: Home, owner: string | null) {
  if (!ctx.cfg.SUI_KEEP_ADDRESS) throw unavailable('Covering Sui with your recovery code is not switched on yet.', 'not_configured')
  const at = h.kept.find((k) => k.address === h.address)
  if ((at?.code ?? null) === owner) return null
  // Its devices must be right first: naming the account of the wallet's keys now would otherwise change them unasked.
  if (h.account !== h.address && !at?.current) throw new ApiError(409, 'devices_stale', 'Update your devices on Sui first, then cover it.')
  const ready = !!at?.aliases
  const signers = ready ? [h.account, ...(owner ? [owner] : [])] : null
  const r = await prepareSigners(ctx, n, h.wallet, h.address, signers, {
    title: !ready ? 'Protect Sui (1 of 2)' : owner ? 'Protect Sui' : 'Remove the code from Sui',
    what: !ready
      ? 'Gets your Sui address ready for your recovery code. One more approval finishes it.'
      : owner
        ? 'Your recovery code will be able to open your Sui account. Your address stays the same.'
        : 'Your recovery code will no longer open your Sui account.',
  })
  return r.blocked ? r : { ...r, address: h.address, signer: ready ? h.account : null, code: ready ? owner : null, plan: h.plan }
}

/** The wallet's Sui addresses this code may sign for now, and what they hold. */
export async function byCode(ctx: Ctx, n: SuiNet, wallet: string, owner: string) {
  const { rows } = await ctx.db.query<{ address: string }>('select address from sui_homes where wallet = $1 and network = $2', [wallet, n.name])
  const h = await suiHome(ctx, n, wallet)
  const all = await Promise.all(rows.map(async ({ address }) => ({ address, aliases: await aliasesOf(n, address) })))
  return Promise.all(
    all
      .filter((x) => x.aliases?.includes(owner))
      .map(async (x) => ({ address: x.address, balances: await balances(n, x.address), inSync: !!h?.kept.find((k) => k.address === x.address)?.current })),
  )
}

interface Prep {
  bytes: string
  challenge: string
  owner: string
  wallet: string
  to: string | null
}

/** Prepared for the code to sign: the wallet's devices now put in charge of `address`, or everything of one coin sent to `to`. */
export async function prepareByCode(ctx: Ctx, n: SuiNet, v: { wallet: string; owner: string }, i: { address: string; to?: string; asset: 'SUI' | 'USDC' }) {
  const mine = await byCode(ctx, n, v.wallet, v.owner)
  const from = mine.find((x) => x.address === i.address)
  if (!from) throw new ApiError(409, 'not_owner', 'This code was not set up for that Sui address.')
  const keep = async (bytes: Uint8Array, rest: object) => {
    const id = randomToken(16)
    const challenge = b64url(challengeFor(bytes))
    const prep: Prep = { bytes: toBase64(bytes), challenge, owner: v.owner, wallet: v.wallet, to: i.to ?? null }
    await ctx.redis.set(`sui:code:${id}`, JSON.stringify(prep), 'EX', PREP_SECS)
    return { id, challenge, txBytes: toBase64(bytes), blocked: false as const, ...rest }
  }
  if (!i.to) {
    const h = await suiHome(ctx, n, v.wallet)
    if (!h) throw bad('That wallet has no passkeys on Stellar.')
    if (from.inSync) return { done: true as const, id: null, blocked: false as const }
    const r = await prepareSigners(ctx, n, v.wallet, i.address, [h.account, v.owner], { title: 'Restore Sui', what: 'Your current Klyro devices will control your Sui account, and the lost ones are removed. Your address stays the same.' })
    if (r.blocked) return { id: null, ...r }
    return keep(r.bytes, { preview: r.preview, signer: h.account, fee: { to: r.fee.to, units: r.fee.amount.toString() }, asset: r.fee.asset })
  }
  if (i.to.toLowerCase() === i.address) throw bad('Enter a different address: that is the one you are moving money out of.')
  const places = i.asset === 'SUI' ? 9 : 6
  const suiUsd = await usdPrice(ctx, 'sui')
  if (suiUsd === null) throw unavailable('Prices are unavailable, so the Sui fee can’t be worked out. Try again in a minute.', 'no_price')
  const usd = ctx.cfg.EVM_FEE_MIN_USD
  const fee = { to: ctx.cfg.SUI_FEE_COLLECTOR ?? n.sponsor.toSuiAddress(), amount: i.asset === 'SUI' ? toUnits((usd / suiUsd).toFixed(9), 9) : toUnits(usd.toFixed(6), 6) }
  const units = toUnits(from.balances[i.asset] ?? '0', places) - fee.amount
  if (units <= 0n) throw bad(`The ${i.asset} there is less than the fee to move it.`, 'balance')
  const bytes = await buildTransfer(n, i.address, i.to, i.asset, units, { fee })
  const dry = await n.client.simulateTransaction({ transaction: bytes })
  if (dry.$kind !== 'Transaction' || !dry.Transaction.status.success) throw bad('The network would refuse this transfer. Try again later.', 'simulation')
  const amount = fromUnits(units, places)
  return keep(bytes, { preview: { title: `Move ${amount} ${i.asset}`, fee: { amount: fromUnits(fee.amount, places), asset: i.asset } }, amount, fee: { to: fee.to, units: fee.amount.toString() }, asset: i.asset })
}

/** Sends what the code signed. The signature must be by the code's own key, over exactly what was prepared. */
export async function submitByCode(ctx: Ctx, n: SuiNet, id: string, signature: string) {
  const raw = await ctx.redis.getdel(`sui:code:${id}`)
  if (!raw) throw bad('This request expired. Review it again.', 'expired')
  const prep = JSON.parse(raw) as Prep
  const sig = fromBase64(signature)
  if (sig.length !== 97 || sig[0] !== 0) throw bad('That is not a Sui signature.')
  const key = sig.slice(65)
  const bytes = fromBase64(prep.bytes)
  if (new Ed25519PublicKey(key).toSuiAddress() !== prep.owner || !ed25519.verify(sig.slice(1, 65), challengeFor(bytes), key)) throw new ApiError(401, 'unauthorized', 'That recovery code does not open this account.')
  // Klyro pays the gas, unless its sponsor was empty and the account's own SUI does.
  const sponsored = normalizeSuiAddress(Transaction.from(bytes).getData().gasData.owner ?? '') === normalizeSuiAddress(n.sponsor.toSuiAddress())
  const res = await n.client.executeTransaction({ transaction: bytes, signatures: sponsored ? [signature, (await n.sponsor.signTransaction(bytes)).signature] : [signature] })
  const t = res.Transaction ?? res.FailedTransaction!
  const ok = res.$kind === 'Transaction' && t.status.success
  await event(ctx, { address: prep.wallet, kind: 'recovery', title: prep.to ? 'Sui money moved with your recovery code' : 'Sui restored with your recovery code', txHash: t.digest, status: ok ? 'confirmed' : 'failed' }).catch(() => {})
  if (!ok) throw new ApiError(422, 'refused', !t.status.success ? t.status.error.message : 'Sui refused the transaction.')
  await n.client.waitForTransaction({ digest: t.digest })
  if (sponsored) await countOp(ctx, 'sui')
  return { digest: t.digest, explorer: `https://suiscan.xyz/${n.name}/tx/${t.digest}` }
}

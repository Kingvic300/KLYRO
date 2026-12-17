/** Plain GNOT transfers on Gno.land: signing one without sending it, broadcasting, and reading what a transaction really moved. */
import { createHash } from 'node:crypto'
import { decodeTxMessages, GnoJSONRPCProvider, GnoWallet, MsgSend } from '@gnolang/gno-js-client'
import { Tx } from '@gnolang/tm2-js-client'
import type { Ctx } from '../configuration/context'

/** Gno charges all of the fee offered: just above what a transfer costs. */
export const SEND_FEE = 5_000n

async function rpc<T>(ctx: Ctx, method: string, params: Record<string, unknown>): Promise<{ result?: T; error?: { data?: string } }> {
  const r = await ctx.fetch(ctx.cfg.GNO_RPC_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(20_000) })
  return (await r.json()) as { result?: T; error?: { data?: string } }
}

export interface GnoTransfer {
  from: string
  to: string
  ugnot: bigint
  memo: string
  at: Date
}

/** The one transfer a transaction made. 'unknown': Gno has no such transaction. 'refused': it moved nothing, or is something else. */
export async function readTransfer(ctx: Ctx, hash: string): Promise<GnoTransfer | 'unknown' | 'refused'> {
  const j = await rpc<{ height: string; tx: string; tx_result: { ResponseBase: { Error: unknown } } }>(ctx, 'tx', { hash })
  if (/could not find tx result/i.test(j.error?.data ?? '')) return 'unknown'
  if (!j.result?.tx_result?.ResponseBase) throw new Error('Gno did not answer.')
  if (j.result.tx_result.ResponseBase.Error) return 'refused'
  const t = Tx.decode(Buffer.from(j.result.tx, 'base64'))
  if (t.messages.length !== 1 || t.messages[0].type_url !== '/bank.MsgSend') return 'refused'
  const m = MsgSend.decode(t.messages[0].value)
  const amount = /^(\d+)ugnot$/.exec(m.amount)?.[1]
  if (!amount) return 'refused'
  const b = await rpc<{ block_meta: { header: { time: string } } }>(ctx, 'block', { height: j.result.height })
  if (!b.result) throw new Error('Gno did not answer.')
  return { from: m.from_address, to: m.to_address, ugnot: BigInt(amount), memo: t.memo, at: new Date(b.result.block_meta.header.time) }
}

const provider = (ctx: Ctx) => GnoJSONRPCProvider.create(ctx.cfg.GNO_RPC_URL)
const walletOf = (key: string) => GnoWallet.fromPrivateKey(Uint8Array.from(Buffer.from(key, 'hex')), { addressPrefix: 'g' })

export const addressOf = async (key: string) => (await walletOf(key)).getAddress()
export const ugnotOf = async (ctx: Ctx, address: string) => BigInt(await (await provider(ctx)).getBalance(address, 'ugnot'))
export const sequenceOf = async (ctx: Ctx, address: string) => BigInt(await (await provider(ctx)).getAccountSequence(address))

/** Signs a transfer and sends nothing. The same bytes may be broadcast any number of times and can only be included once. */
export async function signTransfer(ctx: Ctx, key: string, to: string, ugnot: bigint, memo: string) {
  const w = await walletOf(key)
  w.connect(await provider(ctx))
  const from = await w.getAddress()
  const sequence = await sequenceOf(ctx, from)
  const value = MsgSend.encode({ from_address: from, to_address: to, amount: `${ugnot}ugnot` }).finish()
  const signed = await w.signTransaction(
    { messages: [{ type_url: '/bank.MsgSend', value }], fee: { gas_wanted: 3_000_000n, gas_fee: `${SEND_FEE}ugnot` }, memo, signatures: [] },
    decodeTxMessages,
    { sequence: sequence.toString() },
  )
  const raw = Buffer.from(Tx.encode(signed).finish())
  return { raw: raw.toString('base64'), hash: createHash('sha256').update(raw).digest('base64'), sequence }
}

/** Hands a signed transaction to Gno. Returns what the node complained about, if anything; the truth is read with `readTransfer`. */
export async function broadcast(ctx: Ctx, raw: string): Promise<string | null> {
  try {
    await (await provider(ctx)).sendTransaction(raw, 'broadcast_tx_sync' as never)
    return null
  } catch (e) {
    return (e as Error).message.slice(0, 160)
  }
}

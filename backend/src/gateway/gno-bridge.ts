/**
 * Gno's official bridge to Solana (https://github.com/gnolang/bridges), read from the two chains themselves. The
 * send is an event in the Gno transaction; the delivery is a record the bridge's mailbox writes on Solana at an
 * address derived from the message id. The bridge's own website is not trusted for either.
 */
import { PublicKey } from '@solana/web3.js'
import type { Ctx } from '../configuration/context'
import { solanaRpc } from './solana-portfolio'

export const GNOT_ROUTE = 'gno.land/r/g1zdaz6sypk5tdsjc2fzsqrrn4ttn8qzmnl4waqp/hlgnot'
export const SOLANA_DOMAIN = '1399811149'
export const MAILBOX = new PublicKey('B5G79wBkQgW9CbBgsKDMRb3CTHeJaqYsbiHr44uEdVL4')

export interface GnoSend {
  id: string
  recipient: string
  amount: string
  fee: string
}
interface TxEvent {
  '@type': string
  type?: string
  pkg_path?: string
  attrs?: { key: string; value: string }[]
}

/** The bridge send a Gno transaction made: 'unknown' when Gno has no such transaction, 'refused' when it made no send. */
export async function readGnoSend(ctx: Ctx, hash: string): Promise<GnoSend | 'unknown' | 'refused'> {
  const r = await ctx.fetch(ctx.cfg.GNO_RPC_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tx', params: { hash } }), signal: AbortSignal.timeout(20_000) })
  const j = (await r.json()) as { error?: { data?: string }; result?: { tx_result?: { ResponseBase?: { Error: unknown; Events: TxEvent[] | null } } } }
  if (/could not find tx result/i.test(j.error?.data ?? '')) return 'unknown'
  const base = j.result?.tx_result?.ResponseBase
  if (!base) throw new Error('Gno did not answer.')
  if (base.Error) return 'refused'
  const sent = base.Events?.find((e) => e.type === 'SentTransferRemote' && e.pkg_path === GNOT_ROUTE)
  const v = Object.fromEntries((sent?.attrs ?? []).map((a) => [a.key, a.value]))
  if (v.destination !== SOLANA_DOMAIN || !/^[0-9a-f]{64}$/.test(v.id ?? '') || !/^[0-9a-f]{64}$/.test(v.recipient ?? '')) return 'refused'
  return { id: v.id, recipient: new PublicKey(Buffer.from(v.recipient, 'hex')).toBase58(), amount: v.amount, fee: v.fee }
}

export function deliveryAccount(id: string): string {
  const seeds = ['hyperlane', '-', 'processed_message', '-'].map((s) => Buffer.from(s))
  return PublicKey.findProgramAddressSync([...seeds, Buffer.from(id, 'hex')], MAILBOX)[0].toBase58()
}

/** Whether Solana has finalized the delivery of this message. The mailbox writes the record as it mints the GNOT. */
export async function delivered(ctx: Ctx, id: string): Promise<boolean> {
  const { value } = await solanaRpc<{ value: { owner: string; data: [string, string] } | null }>(ctx, 'getAccountInfo', [deliveryAccount(id), { encoding: 'base64', commitment: 'finalized' }])
  return value?.owner === MAILBOX.toBase58() && Buffer.from(value.data[0], 'base64').includes(Buffer.from(id, 'hex'))
}

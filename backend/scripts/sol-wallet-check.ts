/**
 * Runs the app's SOL and USDC payments on Solana mainnet in simulation, spending nothing: the bytes the phone would sign, with a
 * well-funded public wallet put in place of the test one (signatures are not checked in a simulation).
 *
 *   npx tsx scripts/sol-wallet-check.ts [funded address]
 */
import { Keypair, PublicKey } from '@solana/web3.js'
import { buildSol, networkFee, planSol, usdcAccount } from '../../frontend/src/lib/solTx'
import { solSendInfo, solStatus } from '../src/gateway/solana-wallet'
import type { Ctx } from '../src/configuration/context'

const ctx = { fetch, cfg: { SOLANA_WALLET_RPC_URL: process.env.SOLANA_WALLET_RPC_URL ?? 'https://api.mainnet-beta.solana.com' } } as unknown as Ctx
const rich = process.argv[2] ?? 'H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS'
const seed = crypto.getRandomValues(new Uint8Array(32))
const me = Keypair.fromSeed(seed).publicKey.toBase58()
const fresh = Keypair.generate().publicKey.toBase58()
const swap = (b: Buffer, from: string, to: string) => {
  const [f, t] = [Buffer.from(new PublicKey(from).toBytes()), Buffer.from(new PublicKey(to).toBytes())]
  for (let i = b.indexOf(f); i >= 0; i = b.indexOf(f, i + 32)) t.copy(b, i)
}
const live = await solSendInfo(ctx, rich, fresh)
console.log(`${rich} holds ${live.lamports} lamports and ${live.usdc} USDC units; rent ${live.rent.account} and ${live.rent.token}`)
for (const asset of ['SOL', 'USDC'] as const) {
  const info = { ...live, address: me, klyroFee: null }
  const plan = planSol(info, asset, 1_000_000n)
  const b = Buffer.from(buildSol(seed, info, plan, fresh).tx, 'base64')
  swap(b, me, rich)
  swap(b, usdcAccount(me), usdcAccount(rich))
  const r = (await (await fetch(ctx.cfg.SOLANA_WALLET_RPC_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'simulateTransaction', params: [b.toString('base64'), { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }] }) })).json()) as { result?: { value: { err: unknown; unitsConsumed: number; fee?: number; logs: string[] } }; error?: unknown }
  const v = r.result?.value
  const ok = !!v && v.err === null
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${asset} to a new address: work ${v?.unitsConsumed}, fee ${v?.fee ?? '?'} (planned ${networkFee(asset)}), opening ${plan.opening}`, ok ? '' : JSON.stringify(r).slice(0, 900))
  if (!ok) process.exitCode = 1
}
console.log('status of an unknown transaction, long past:', await solStatus(ctx, '5'.repeat(88), 1).catch((e: Error) => e.message))

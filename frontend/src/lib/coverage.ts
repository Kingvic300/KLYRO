/** What brings a wallet's money back after every device is lost, read network by network (lib/unprotected.ts says what is missing). */
import { recoveryCode } from './recoveryCode'
import { btc, evmWallet, gnoWallet, sol, stellar, sui } from './stellar'

export async function readCoverage(wallet: string) {
  const [saved, account, cfg, coin, gno, onSui, solana] = await Promise.all([recoveryCode.get(wallet), stellar.state(wallet).catch(() => null), evmWallet.config(), btc.get(wallet).catch(() => null), gnoWallet.get(wallet).catch(() => null), sui.config().then((c) => (c.enabled ? sui.home(wallet, true) : null)).catch(() => null), sol.get(wallet).catch(() => null)])
  const networks = cfg.enabled ? (cfg.networks ?? []) : []
  // Unread counts as guarded: no warning without knowing.
  const guarded = !account || !!account.recoveryConfig?.guardians.length
  return { code: saved.code, guarded, networks, evm: networks.length ? await evmWallet.home(wallet) : null, btc: coin?.address ?? null, sats: coin?.balanceKnown === false ? 0 : (coin?.sats ?? 0), gno: gno?.address ?? null, sui: onSui?.code === undefined ? null : onSui, stellar: account?.balances ?? null, solana: solana?.address ? { SOL: Number(solana.sol) / 1e9, USDC: Number(solana.usdc) / 1e6, USDT: Number(solana.usdt ?? 0) / 1e6 } : null }
}
export type Coverage = Awaited<ReturnType<typeof readCoverage>>

/** Home asks each time it opens and the answer rarely changes, so one is kept for a while. Security always reads again. */
const FRESH = 10 * 60_000
let last: { wallet: string; at: number; p: Promise<Coverage> } | null = null
export function coverage(wallet: string, fresh = false): Promise<Coverage> {
  if (!fresh && last?.wallet === wallet && Date.now() - last.at < FRESH) return last.p
  const p = readCoverage(wallet)
  last = { wallet, at: Date.now(), p }
  p.catch(() => last?.p === p && (last = null))
  return p
}

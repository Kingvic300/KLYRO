/**
 * Live facts for the assistant, read from this server's own config and chain registry on every
 * question, so a fee, limit, chain or switch the team changes is what the assistant says at once.
 */
import { adapters } from '../../chains/adapters'
import { switches } from '../../chains/switches'
import type { Ctx } from '../../configuration/context'

const pct = (bps: number) => `${(bps / 100).toFixed(2).replace(/\.?0+$/, '')}%`
const ngn = (n: number) => `₦${n.toLocaleString('en-NG')}`
const onOff = (on: boolean) => (on ? 'available' : 'not available on this server right now')

/** One line per chain: whether people can use it, and how much of it they can. */
async function chainLines(ctx: Ctx) {
  const sw = await switches(ctx).catch(() => null)
  return adapters(ctx).map((a) => {
    const p = a.profile
    const s = sw?.get(`${a.chain}:${a.network}`)
    if (s && !s.enabled) return `- ${p.name} (${p.network}): paused by Klyro${s.reason ? `: ${s.reason}` : ''}.`
    if (p.controller === 'watch_only') return `- ${p.name} (${p.network}): watch-only. Klyro shows balances but cannot send from it.`
    const can = (k: string) => p.capabilities[k as keyof typeof p.capabilities] && p.capabilities[k as keyof typeof p.capabilities] !== 'none'
    const parts = [
      can('send') ? 'send and receive' : 'receive and view balances only',
      can('limits') && 'spending limits',
      can('allowlist') && 'allowlist',
      can('lock') && 'emergency lock',
      can('recovery') && 'guardian recovery',
      can('sessions') && 'automations',
    ].filter(Boolean)
    return `- ${p.name} (${p.network}): ${parts.join(', ')}.`
  })
}

export async function liveFacts(ctx: Ctx): Promise<string> {
  const c = ctx.cfg
  const bills = c.BILLS_PROVIDER && c.BILLS_PROVIDER !== 'none'
  return [
    '## Live facts (from the running server, today)',
    '',
    '### Networks',
    ...(await chainLines(ctx)),
    '',
    '### Features',
    `- Buying USDC with naira by bank transfer: ${onOff(c.LINQ_ENABLED)}.`,
    `- Cash out to a Nigerian bank: ${onOff(c.LINQ_ENABLED)}.`,
    `- Bills (airtime, data, power, TV): ${onOff(!!bills)}.`,
    `- Sending USDC to EVM networks over Circle CCTP: ${onOff(c.CCTP_ENABLED)}${c.CCTP_ENABLED ? ` (networks: ${c.CCTP_CHAINS})` : ''}.`,
    `- Receiving money from other networks into Klyro (NEAR Intents): ${onOff(c.STELLAR_BRIDGE_ENABLED)}.`,
    `- Starknet accounts: ${onOff(c.STARKNET_ENABLED)}.`,
    '',
    '### Fees and limits',
    `- Buying with naira: Klyro fee ${pct(c.STELLAR_ONRAMP_FEE_BPS)}; from ${ngn(c.LINQ_ONRAMP_MIN_NGN)} to ${ngn(c.LINQ_ONRAMP_MAX_NGN)} per purchase. The bank may add a small transfer fee.`,
    `- Cash out: Klyro fee ${pct(c.STELLAR_CASHOUT_FEE_BPS)}, at least ${c.STELLAR_CASHOUT_FEE_BPS ? c.STELLAR_CASHOUT_FEE_MIN_USDC : 0} and at most ${c.STELLAR_CASHOUT_FEE_MAX_USDC} USDC; up to ${ngn(c.LINQ_MAX_NGN)} per cash-out.`,
    `- Swaps on Stellar: ${pct(c.STELLAR_SWAP_FEE_BPS)}.`,
    `- Moving money between networks: a flat ${c.CROSS_CHAIN_FLAT_FEE_USDC} USDC on every cross-chain transfer, plus ${pct(c.CCTP_FEE_BPS)} over CCTP or ${pct(c.STELLAR_BRIDGE_FEE_BPS)} over NEAR Intents, plus network gas.`,
    `- Klyro ID (name@klyro): free for most names, for good. Premium names cost, for a year: 3 characters ${c.ID_PRICE_3_USDC} USDC, 4 characters ${c.ID_PRICE_4_USDC} USDC, a listed word (shop, vault, money…) ${c.ID_PRICE_WORD_USDC} USDC, paid 1 to 3 years at a time. A premium name renews at the price it was bought at.`,
    `- Verified businesses that accept Klyro pay ${pct(c.MERCHANT_FEE_BPS)} of what they receive; the person paying pays no Klyro fee.`,
    c.STELLAR_SPONSORED_PER_DAY > 0
      ? `- Klyro pays the network fee for your first ${c.STELLAR_SPONSORED_PER_DAY} transactions each day; after that it is paid in USDC.`
      : '- Network fees are paid in USDC from your balance (a fraction of a cent on Stellar).',
  ].join('\n')
}

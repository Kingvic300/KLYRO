/**
 * Deleting a Klyro account. The wallet first sends everything it holds to an address the owner
 * picks (a normal, reviewed transfer); this route then refuses while money is still in the wallet
 * or in flight, and erases what Klyro keeps about the account. Records of completed naira, bill
 * and bridge orders stay, because the law requires payment records to be kept.
 * The wallet contract itself lives on the blockchain and cannot be removed.
 */
import type { Ctx } from '../../configuration/context'
import { stellarNet } from './net'
import { readAccount } from './state'
import { fromUnits } from './actions'
import { starknetNet, tokenOf as snToken } from '../starknet/net'
import { readAccount as readStarknet } from '../starknet/state'
import { fromUnits as snFromUnits } from '../starknet/actions'
import { suiNet } from '../../gateway/sui'
import { suiHomeView } from '../sui/home'
import { balancesOn, evmNets, walletAddressOf } from '../../gateway/evm-wallet'
import { btcBalance, btcOff } from '../../gateway/btc'
import { solBalance, solOff } from '../../gateway/solana-wallet'
import { solAddressOf } from '../sol-wallet.service'
import { SEND_FEE, ugnotOf } from '../../gateway/gno-transfer'
import { gnoAddressOf } from '../gno-wallet.service'
import { identityOf } from '../identity.service'
import { formatUnits } from 'viem'

/** Anything under this is dust: it can't be worth sending and doesn't block deletion. */
const DUST = 0.0001

/**
 * What the wallet still holds, one entry per asset and network, so each can be sent to its own address:
 * `left` (Stellar, by symbol, as before) and `holdings` (every asset, with the network it is on).
 */
export async function blockersFor(ctx: Ctx, address: string) {
  const n = stellarNet(ctx)
  const why: string[] = []
  const left: Record<string, string> = {}
  const holdings: { network: 'stellar' | 'starknet'; asset: string; amount: string; from: string }[] = []
  if (n) {
    const s = await readAccount(n, address)
    for (const [k, v] of Object.entries(s.balances)) {
      const amt = fromUnits(v)
      if (Number(amt) > DUST) {
        left[k] = amt
        holdings.push({ network: 'stellar', asset: k, amount: amt, from: address })
      }
    }
  }
  const sn = starknetNet(ctx)
  if (sn) {
    const row = (await ctx.db.query<{ address: string }>('select address from starknet_accounts where wallet = $1 and network = $2', [address, sn.name])).rows[0]
    if (row) {
      const s = await readStarknet(sn, row.address)
      for (const [k, v] of Object.entries(s.balances)) {
        const amt = snFromUnits(v, snToken(sn, k).decimals)
        if (Number(amt) > DUST) holdings.push({ network: 'starknet', asset: k, amount: amt, from: row.address })
      }
    }
  }
  // Every other chain the account can hold money on. A balance that cannot be read blocks deletion: erasing the
  // account while money may sit on a chain Klyro could not check would strand it.
  const unread: string[] = []
  const found: string[] = []
  const sui = suiNet(ctx)
  if (sui) {
    try {
      const v = await suiHomeView(ctx, sui, address)
      if (v) {
        for (const [k, a] of Object.entries(v.balances as Record<string, string>)) if (Number(a) > DUST) found.push(`${a} ${k} on Sui`)
        for (const e of v.earlier) for (const [k, a] of Object.entries(e.balances as Record<string, string>)) if (Number(a) > DUST) found.push(`${a} ${k} on Sui (an earlier account)`)
      }
    } catch {
      unread.push('Sui')
    }
  }
  const who = await identityOf(ctx, address).catch(() => null)
  if (who && ctx.cfg.EVM_WALLETS_ENABLED) {
    const home = walletAddressOf(new Uint8Array(who.publicKey))
    for (const e of evmNets(ctx)) {
      try {
        const b = await balancesOn(e, home)
        const nat = formatUnits(b.native, 18)
        const usdc = formatUnits(b.usdc, 6)
        if (Number(nat) > DUST) found.push(`${nat} ${e.native.symbol} on ${e.name}`)
        if (Number(usdc) > DUST) found.push(`${usdc} USDC on ${e.name}`)
        if (b.usdt > 0n && Number(formatUnits(b.usdt, 6)) > DUST) found.push(`${formatUnits(b.usdt, 6)} USDT on ${e.name}`)
      } catch {
        unread.push(e.name)
      }
    }
  }
  if (who && !btcOff(ctx)) {
    const a = (await ctx.db.query<{ address: string }>('select address from btc_wallets where identity_id = $1', [who.id])).rows[0]?.address
    if (a) {
      try {
        const b = await btcBalance(ctx, a)
        if (b.sats > 0 || b.pendingSats > 0) found.push(`${(Math.max(b.sats, 0) + Math.max(b.pendingSats, 0)) / 1e8} BTC on Bitcoin`)
      } catch {
        unread.push('Bitcoin')
      }
    }
  }
  const onSolana = who && !solOff(ctx) && (await solAddressOf(ctx, who.id))
  if (onSolana) {
    try {
      const b = await solBalance(ctx, onSolana)
      // Less than the network's own fee can never be sent.
      if (BigInt(b.lamports) > 5_100n) found.push(`${formatUnits(BigInt(b.lamports), 9)} SOL on Solana`)
      if (BigInt(b.usdc) > 0n) found.push(`${formatUnits(BigInt(b.usdc), 6)} USDC on Solana`)
      if (BigInt(b.usdt) > 0n) found.push(`${formatUnits(BigInt(b.usdt), 6)} USDT on Solana`)
    } catch {
      unread.push('Solana')
    }
  }
  const gno = who && (await gnoAddressOf(ctx, who.id))
  if (gno) {
    try {
      const ugnot = await ugnotOf(ctx, gno)
      // Less than a send costs cannot be moved, so it does not hold the account open.
      if (ugnot > SEND_FEE) found.push(`${Number(ugnot) / 1e6} GNOT on Gno.land`)
    } catch {
      unread.push('Gno.land')
    }
  }
  if (found.length) why.push(`Your wallet still holds ${found.join(' and ')}. Send it to another address first.`)
  if (unread.length) why.push(`Klyro could not check your balance on ${unread.join(', ')} just now. Try again in a moment.`)
  if (holdings.length) why.push(`Your wallet still holds ${holdings.map((h) => `${h.amount} ${h.asset}`).join(' and ')}. Send it to another address first.`)
  const q = async (sql: string) => Number((await ctx.db.query(sql, [address])).rows[0]?.n ?? 0)
  const inFlight =
    (await q(`select count(*)::int as n from cashout_orders where address = $1 and (status in ('deposited', 'processing', 'refund_due', 'refunding') or (status = 'awaiting_deposit' and converting_at is not null))`)) +
    (await q(`select count(*)::int as n from onramp_orders where address = $1 and status in ('processing', 'received', 'refunding')`)) +
    (await q(`select count(*)::int as n from bill_orders where (address = $1 or paid_by = $1) and status = 'paid'`)) +
    (await q(`select count(*)::int as n from bridge_orders where address = $1 and status in ('deposited', 'processing', 'refunding')`)) +
    (await q(`select count(*)::int as n from cctp_transfers where address = $1 and status in ('paid', 'burned', 'attested', 'requires_attention')`))
  if (inFlight) why.push(`${inFlight} order${inFlight === 1 ? ' is' : 's are'} still moving money (cash-out, naira purchase, bill or bridge). Wait for ${inFlight === 1 ? 'it' : 'them'} to finish.`)
  const apps = await q(`select count(*)::int as n from dev_apps where owner = $1 and revoked_at is null`)
  if (apps) why.push(`You own ${apps} Klyro Connect app${apps === 1 ? '' : 's'}. Delete ${apps === 1 ? 'it' : 'them'} in the developer console first.`)
  return { ok: why.length === 0, why, left, holdings }
}


/** In-process background loops: relay reconciliation (2 s) and indexing (10 s). Stop waits for the current tick. */
import type { Ctx } from '../configuration/context'
import { relayTick } from './relayer/relayer'
import { indexTick } from './activity/activity'
import { recoveriesTick } from './admin/recoveries'
import { recoveryTick } from './recovery/recovery'
import { notifyTick } from './notify/notify'
import { nightTick } from './stellar/night-guard'
import { recurringTick } from './stellar/recurring'
import { automationTick } from './stellar/automations'
import { receiptTick } from './stellar/receipts'
import { webhookTick } from './stellar/webhooks'
import { unpaidTick } from './connect/problems'
import { bridgeTick } from './stellar/bridge'
import { treasuryTick } from './treasury/treasury'
import { moveTick } from './wallet/move'
import { cashoutTick, ratesTick } from './stellar/cashout'
import { arrivedTick, onrampTick } from './stellar/onramp'
import { buyVerifyTick } from './stellar/buy'
import { billsTick } from './stellar/bills'
import { healTick } from './stellar/payouts'
import { depositTick } from './stellar/deposits'
import { upkeepTick } from './stellar/upkeep'
import { ledgerTick, reconcileTick } from './ledger/ledger'
import { paymentsTick } from './payments/payments'
import { cctpTick } from './cctp/transfers'
import { burnTick } from './cctp/evm-burn'
import { injectiveInTick } from './cctp/injective-in'
import { gnoBridgeTick } from './gno-bridge.service'
import { gnoDeskTick } from './gno-desk.service'
import { providerStatusTick } from './provider-status'
import { bridgeInTick, routesTick } from './stellar/bridge-in'
import { receivesTick } from './connect/receives'
import { swapsTick } from './connect/swaps'
import { digestTick } from './admin/digest'
import { stuckTick } from './admin/stuck'
import { giveawayTick } from './stellar/giveaways'
import { evmWatchTick } from './admin/evm-watch'
import { monitorTick, sanctionsTick } from './aml/monitor'
import { eraseOldRecords } from './aml/closed'

/** Expired challenges and long-dead sessions. */
export const cleanupTick = (ctx: Ctx) =>
  ctx.db.query(`delete from auth_challenges where expires_at < now() - interval '1 day'; delete from sessions_auth where refresh_expires_at < now() - interval '30 days'; delete from email_codes where expires_at < now() - interval '1 day'; delete from cancel_links where expires_at < now(); delete from idempotency_keys where created_at < now() - interval '24 hours'`)

/** One pass of every worker, for hosts without background processes (GET /v1/cron/tick). */
export async function tickAll(ctx: Ctx) {
  const out: Record<string, string> = {}
  for (const [name, fn] of [['relay', relayTick], ['gno-bridge', gnoBridgeTick], ['gno-desk', gnoDeskTick], ['recovery', recoveryTick], ['notify', notifyTick], ['indexer', indexTick], ['recurring', recurringTick], ['automations', automationTick], ['night-guard', nightTick], ['receipts', receiptTick], ['webhooks', webhookTick], ['unpaid-payouts', unpaidTick], ['bridge', bridgeTick], ['moves', moveTick], ['cashout', cashoutTick], ['onramp', onrampTick], ['buy-verify', buyVerifyTick], ['bills', billsTick], ['heal', healTick], ['deposits', depositTick], ['ledger', ledgerTick], ['payments', paymentsTick], ['cctp', cctpTick], ['injective-in', injectiveInTick], ['bridge-in', bridgeInTick], ['app-swaps', swapsTick], ['app-receives', receivesTick], ['stellar-upkeep', upkeepTick], ['treasury', treasuryTick], ['daily-summary', digestTick], ['giveaways', giveawayTick], ['account-recoveries', recoveriesTick], ['stuck', stuckTick], ['evm-watch', evmWatchTick], ['sanctions', sanctionsTick], ['aml', monitorTick], ['closed-records', eraseOldRecords], ['cleanup', cleanupTick]] as const) {
    try {
      await (fn as (c: Ctx) => Promise<unknown>)(ctx)
      out[name] = 'ok'
    } catch (e) {
      ctx.log.warn({ worker: name, err: (e as Error).message }, 'cron tick failed')
      out[name] = 'failed'
    }
  }
  return out
}

export function startWorkers(ctx: Ctx, opts: { relayMs?: number; indexMs?: number; recoveryMs?: number; notifyMs?: number } = {}) {
  let stopped = false
  const running: Promise<unknown>[] = []
  const loop = (name: string, ms: number, fn: () => Promise<unknown>) => {
    const p = (async () => {
      while (!stopped) {
        try {
          await fn()
        } catch (e) {
          ctx.log.warn({ worker: name, err: (e as Error).message }, 'worker tick failed')
        }
        await new Promise((r) => setTimeout(r, ms))
      }
    })()
    running.push(p)
  }
  loop('relay', opts.relayMs ?? 2_000, () => relayTick(ctx))
  loop('indexer', opts.indexMs ?? 10_000, () => indexTick(ctx))
  loop('recovery', opts.recoveryMs ?? 3_000, () => recoveryTick(ctx))
  loop('notify', opts.notifyMs ?? 5_000, () => notifyTick(ctx))
  loop('recurring', 15_000, () => recurringTick(ctx))
  loop('automations', 20_000, () => automationTick(ctx))
  // Reminders only: a payment put off to the morning is sent by its owner.
  loop('night-guard', 60_000, () => nightTick(ctx))
  loop('receipts', 30_000, () => receiptTick(ctx))
  loop('webhooks', 5_000, () => webhookTick(ctx))
  // Emails only: a developer whose payouts keep expiring unpaid.
  loop('unpaid-payouts', 300_000, () => unpaidTick(ctx))
  loop('rates', 15_000, () => ratesTick(ctx))
  loop('bridge', 5_000, () => bridgeTick(ctx))
  loop('moves', 15_000, () => moveTick(ctx))
  loop('cashout', 10_000, () => cashoutTick(ctx))
  loop('onramp', 10_000, () => onrampTick(ctx))
  loop('onramp-arrived', 3_000, () => arrivedTick(ctx))
  loop('buy-verify', 4_000, () => buyVerifyTick(ctx))
  loop('bills', 10_000, () => billsTick(ctx))
  loop('heal', 30_000, () => healTick(ctx))
  loop('deposits', 5_000, () => depositTick(ctx))
  loop('ledger', 10_000, () => ledgerTick(ctx))
  loop('payments', 5_000, () => paymentsTick(ctx))
  loop('cctp', 3_000, () => cctpTick(ctx, 10))
  loop('cctp-burns', 5_000, () => burnTick(ctx))
  loop('injective-in', 10_000, () => injectiveInTick(ctx))
  loop('bridge-in', 10_000, () => bridgeInTick(ctx))
  // Prices only: which coins the bridge takes now, and its minimums.
  loop('bridge-routes', 900_000, () => routesTick(ctx))
  // Which providers are answering, for the status page. Reads only.
  loop('provider-status', 60_000, () => providerStatusTick(ctx))
  loop('app-swaps', 5_000, () => swapsTick(ctx))
  // Reads chains only: whether a payment an app named is final.
  loop('app-receives', 5_000, () => receivesTick(ctx))
  loop('gno-bridge', 30_000, () => gnoBridgeTick(ctx))
  loop('gno-desk', 5_000, () => gnoDeskTick(ctx))
  // Daily: the books against the orders and against Linq. Logged; staff see it at /v1/admin/ledger/reconcile.
  loop('ledger-reconcile', 86_400_000, () => reconcileTick(ctx))
  loop('stellar-upkeep', 3_600_000, () => upkeepTick(ctx))
  loop('daily-summary', 600_000, () => digestTick(ctx))
  loop('giveaways', 300_000, () => giveawayTick(ctx))
  // Emails only: the owner finishes a recovery on the new phone.
  loop('account-recoveries', 300_000, () => recoveriesTick(ctx))
  loop('stuck', 300_000, () => stuckTick(ctx))
  loop('evm-watch', 900_000, () => evmWatchTick(ctx))
  // Hourly: Klyro's gas money shared across chains by their use (off unless TREASURY_ENABLED).
  loop('treasury', 3_600_000, () => treasuryTick(ctx))
  loop('sanctions', 3_600_000, () => sanctionsTick(ctx))
  loop('aml', 600_000, () => monitorTick(ctx))
  loop('closed-records', 86_400_000, () => eraseOldRecords(ctx))
  loop('cleanup', 3_600_000, () => cleanupTick(ctx))
  return async () => {
    stopped = true
    await Promise.race([Promise.all(running), new Promise((r) => setTimeout(r, 15_000))])
  }
}

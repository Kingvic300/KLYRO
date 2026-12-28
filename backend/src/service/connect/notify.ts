/**
 * Sends one of an app's webhooks: `event` with `data`, to the address the app has now. Pass the transaction that made the change
 * as `db`, so neither exists without the other. A deleted or revoked app still hears about the orders it had open: its key no
 * longer works, but the money it asked for may still be moving.
 */
import type { Ctx } from '../../configuration/context'
import { enqueueWebhook } from '../stellar/webhooks'

export async function tellApp(ctx: Ctx, db: Pick<Ctx['db'], 'query'>, appId: string, event: string, data: Record<string, unknown>) {
  const app = (await db.query('select webhook_url, webhook_secret from dev_apps where id = $1', [appId])).rows[0]
  if (app?.webhook_url) await enqueueWebhook({ ...ctx, db } as unknown as Ctx, app.webhook_url, app.webhook_secret, event, data, appId)
}

/**
 * Vercel function entry (Build Output API, Node runtime). Builds the context once per warm
 * instance; there are no background loops on serverless hosts (see config SERVERLESS).
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { getRequestListener } from '@hono/node-server'
import { loadConfig } from '../src/config'
import { buildCtx } from '../src/bootstrap'
import { createApp } from '../src/app'

type Listener = ReturnType<typeof getRequestListener>
let ready: Promise<Listener> | null = null

function init() {
  ready ??= (async () => getRequestListener(createApp(await buildCtx(loadConfig())).fetch))().catch((e) => {
    ready = null // retry on the next request instead of caching a failed boot
    throw e
  })
  return ready
}

/** The route rewrite passes the original path as ?__klyro_path=…; restore it before Hono routes the request. */
function restorePath(req: IncomingMessage) {
  const u = new URL(req.url ?? '/', 'http://x')
  const p = u.searchParams.get('__klyro_path')
  if (p === null) return
  u.searchParams.delete('__klyro_path')
  req.url = `/${p.replace(/^\/+/, '')}${u.search}`
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  restorePath(req)
  let listen: Listener
  try {
    listen = await init()
  } catch (e) {
    console.error('klyro boot failed:', (e as Error).message)
    res.statusCode = 503
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ error: 'The Klyro server is not configured correctly. Check its environment variables.', code: 'not_configured' }))
    return
  }
  await listen(req, res)
}

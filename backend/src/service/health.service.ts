/** What this deployment can serve now: features, networks, providers and migrations. */
import { migrationStatus } from '../data/expected-migrations'
import { Injectable } from '@nestjs/common'
import { PublicKey } from '@solana/web3.js'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { legacyFlags } from './legacy/legacy'
import { cashoutOff } from './stellar/cashout'
import { paymasterBalance } from './sponsor/sponsor'
import { stellarNet } from './stellar/net'
import { providerStatus } from './provider-status'

interface NetReady {
  rpc: boolean
  program: boolean
  paymaster: { configured: boolean; kind: string | null; address: string | null; lamports: string | null; ok: boolean }
  relay: boolean
}
let readyCache: { at: number; value: Record<string, NetReady> } | null = null

export async function networkReadiness(ctx: Ctx, force = false) {
  if (!force && readyCache && Date.now() - readyCache.at < 30_000) return readyCache.value
  const out: Record<string, NetReady> = {}
  for (const chain of Object.values(ctx.chains)) {
    if (!chain) continue
    let rpc = false
    let program = false
    try {
      const info = await chain.conn.getAccountInfo(new PublicKey(chain.net.programId), 'confirmed')
      rpc = true
      program = !!info?.executable
    } catch {
      /* rpc down */
    }
    const lamports = rpc ? await paymasterBalance(ctx, chain.net.name) : null
    const ok = lamports !== null && lamports >= ctx.cfg.PAYMASTER_MIN_BALANCE_LAMPORTS
    out[chain.net.name] = {
      rpc,
      program,
      paymaster: { configured: !!chain.paymaster, kind: chain.paymaster?.kind ?? null, address: chain.paymaster?.publicKey.toBase58() ?? null, lamports: lamports?.toString() ?? null, ok },
      relay: rpc && program && ok,
    }
  }
  readyCache = { at: Date.now(), value: out }
  return out
}

async function deps(ctx: Ctx) {
  const db = await ctx.db.query('select 1 from schema_migrations limit 1').then(() => true, () => false)
  const redis = await ctx.redis.ping().then((r) => r === 'PONG', () => false)
  return { db, redis }
}


@Injectable()
export class HealthService {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  /** Which features this deployment can actually serve right now (not merely which routes exist). */
  async health() {
    const ctx = this.ctx
    const f = legacyFlags(ctx)
    const nets = await networkReadiness(ctx)
    const relayReady = Object.values(nets).some((n) => n.relay)
    const d = await deps(ctx)
    const migrations = await migrationStatus(ctx.db)
    return {
      ok: true,
      migrations: migrations ? { upToDate: migrations.missing.length === 0, missing: migrations.missing } : null,
      features: { linq: f.naira || cashoutOff(ctx) === null, email: !!ctx.email && d.db, emailGuardian: !!ctx.email && !!ctx.guardians, relay: relayReady && d.db && d.redis, swap: false, accounts: d.db && d.redis && relayReady, contacts: d.db && d.redis, recovery: relayReady && d.db && d.redis, assistant: !!ctx.cfg.GROQ_API_KEY },
      mock: { naira: f.naira, email: false, relay: false, swap: false },
      providers: { email: ctx.email?.name ?? null, keyStore: ctx.guardians?.kind ?? null, paymasterSigner: Object.values(nets)[0]?.paymaster.kind ?? null },
      networks: Object.fromEntries(Object.entries(nets).map(([k, v]) => [k, { relay: v.relay, program: v.program }])),
      stellar: stellarNet(ctx) ? { network: stellarNet(ctx)!.name, enabled: d.db && d.redis } : null,
    }
  }

  /** The services Klyro depends on, for the public status page. */
  status() {
    return providerStatus(this.ctx)
  }

  /** 200 when the database and Redis answer, else 503. */
  async ready() {
    const d = await deps(this.ctx)
    const nets = await networkReadiness(this.ctx, true)
    const ok = d.db && d.redis
    return { status: ok ? 200 : 503, body: { ok, ...d, networks: nets } }
  }
}

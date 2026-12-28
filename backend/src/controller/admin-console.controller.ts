import { Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, UseGuards, UseInterceptors } from '@nestjs/common'
import { z } from 'zod'
import { ZBody, ZQuery } from '../decorators/params.decorator'
import { StaffGuard } from '../guards/auth.guards'
import { StaffAuditInterceptor } from '../interceptors/staff-audit.interceptor'
import { AdminConsoleService } from '../service/admin-console.service'
import { staffOf } from '../service/admin/admin'
import { chains, health, metrics, search } from '../service/admin/ops'
import { findAccounts, recentRecoveries, sendRecoveryLink } from '../service/admin/recoveries'
import { finishApproval, staffPasskey, startApproval } from '../service/admin/staff-recovery'
import { developers } from '../service/admin/developers'
import { customerBalance, stellarBalance } from '../service/admin/wallet-balances'
import { errorGroup, errorGroups, logStats, logs, setErrorStatus } from '../service/admin/logs'
import { STATES, TYPES, type TxType, linkedAccounts, transaction, transactions } from '../service/admin/transactions'
import { earnings } from '../service/admin/earnings'
import { evmGas, holdings, treasuryActivity } from '../service/admin/treasury'
import { lastUpkeep } from '../service/stellar/upkeep'
import { AdminService } from '../service/admin.service'
import { CasesService, caseNoteSchema, triageSchema } from '../service/cases.service'
import { StaffUsersService, lockSchema, noteSchema } from '../service/staff-users.service'
import { ChainsService, switchBody } from '../service/chains.service'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'

const browseQuery = z.object({
  q: z.string().max(200).optional(),
  address: z.string().max(120).optional(),
  id: z.string().max(200).optional(),
  from: z.string().max(40).optional(),
  to: z.string().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).max(1_000_000).optional(),
  sort: z.enum(['asc', 'desc']).optional(),
})
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const txQuery = z.object({
  types: z.string().max(100).default('').transform((s) => s.split(',').filter((t): t is TxType => (TYPES as readonly string[]).includes(t))),
  state: z.enum(STATES).optional(),
  asset: z.string().max(12).optional(),
  chain: z.string().max(30).optional(),
  q: z.string().max(200).optional(),
  address: z.string().max(100).optional(),
  from: day.optional(),
  to: day.optional(),
  stuck: z.enum(['1']).optional().transform(Boolean),
  app: z.string().max(40).optional(),
  customer: z.string().max(64).optional(),
  sort: z.enum(['asc', 'desc']).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(2000).default(25),
})
const logQuery = z.object({ kind: z.string().max(10).optional(), level: z.string().max(5).optional(), q: z.string().max(200).optional(), request: z.string().max(40).optional(), before: z.coerce.number().int().positive().optional() })
const errorQuery = z.object({ status: z.string().max(10).default('open') })
const errorStatusBody = z.object({ resolved: z.boolean(), note: z.string().trim().max(500).default('') })
const metricsQuery = z.object({ days: z.coerce.number().int().min(1).max(180).default(30), kind: z.string().max(20).default(''), from: day.optional(), to: day.optional(), chain: z.string().max(30).default('') })
const healthQuery = z.object({ fresh: z.enum(['1']).optional().transform(Boolean) })
const searchQuery = z.object({ q: z.string().max(200).default('') })
const b64 = z.string().min(1).max(4096)
const approvalBody = z.object({ code: z.string().trim().min(8).max(12), reason: z.string().trim().min(10).max(500) })
const approvalDone = z.object({ id: z.string().min(10).max(64), assertion: z.object({ credentialId: z.string().max(1024), authenticatorData: b64, clientDataJSON: b64, signature: b64 }) })
const customerQuery = z.object({ app: z.string().min(1).max(40), customer: z.string().min(1).max(64) })
const statsQuery = z.object({ days: z.coerce.number().int().min(7).max(180).default(30) })

/** The separate Klyro Admin app: browse everything, a user's whole picture, stats, system, staff. */
@Controller('v1/admin')
@UseGuards(StaffGuard)
@UseInterceptors(StaffAuditInterceptor)
export class AdminConsoleController {
  constructor(
    @Inject(AdminConsoleService) private readonly svc: AdminConsoleService,
    @Inject(StaffUsersService) private readonly staffUsers: StaffUsersService,
    @Inject(CasesService) private readonly cases: CasesService,
    @Inject(AdminService) private readonly admin: AdminService,
    @Inject(ChainsService) private readonly chains: ChainsService,
    @InjectCtx() private readonly ctx: Ctx,
  ) {}

  @Get('catalog')
  catalog() {
    return this.svc.catalog()
  }

  /** Filters other than the fixed ones come as f.<name>=value. */
  @Get('browse/:resource')
  browse(@Param('resource') resource: string, @ZQuery(browseQuery) q: z.infer<typeof browseQuery>, @Query() raw: Record<string, unknown>) {
    const filters = Object.fromEntries(Object.entries(raw).filter(([k, v]) => k.startsWith('f.') && typeof v === 'string').map(([k, v]) => [k.slice(2), v as string]))
    return this.svc.browse(resource, { ...q, filters })
  }

  @Get('facets/:resource')
  facets(@Param('resource') resource: string) {
    return this.svc.facets(resource)
  }

  @Get('users/:address')
  user(@Param('address') address: string) {
    return this.svc.user(address)
  }

  @Get('users/:address/notes')
  notes(@Param('address') address: string) {
    return this.staffUsers.notes(address)
  }

  @Post('users/:address/notes')
  @HttpCode(200)
  async addNote(@Param('address') address: string, @ZBody(noteSchema) b: z.infer<typeof noteSchema>, @Headers('authorization') auth: string | undefined) {
    const who = await staffOf(this.ctx, auth)
    return this.staffUsers.addNote(address, b.note, who!.email)
  }

  @Post('users/:address/lock')
  @HttpCode(200)
  async setLock(@Param('address') address: string, @ZBody(lockSchema) b: z.infer<typeof lockSchema>, @Headers('authorization') auth: string | undefined) {
    const who = await staffOf(this.ctx, auth)
    return this.staffUsers.setLock(address, b, who!.email)
  }

  @Get('metrics')
  metrics(@ZQuery(metricsQuery) q: z.infer<typeof metricsQuery>) {
    return metrics(this.ctx, q.days, q.kind, q.from, q.to, q.chain)
  }

  @Get('health')
  health(@ZQuery(healthQuery) q: z.infer<typeof healthQuery>) {
    return health(this.ctx, q.fresh)
  }

  @Get('search')
  search(@ZQuery(searchQuery) q: z.infer<typeof searchQuery>) {
    return search(this.ctx, q.q)
  }

  @Get('transactions')
  transactions(@ZQuery(txQuery) q: z.infer<typeof txQuery>) {
    return transactions(this.ctx, q)
  }

  @Get('transactions/:type/:id')
  transaction(@Param('type') type: string, @Param('id') id: string) {
    return transaction(this.ctx, type, id)
  }

  @Get('users/:address/accounts')
  accounts(@Param('address') address: string) {
    return linkedAccounts(this.ctx, address)
  }

  @Get('treasury/activity')
  async treasury() {
    const { accounts } = await this.admin.overview()
    return treasuryActivity(this.ctx, Object.entries(accounts).flatMap(([name, a]) => (a ? [{ name, address: (a as { address: string }).address }] : [])))
  }

  @Get('treasury/earnings')
  earned(@Query('days') days?: string) {
    return earnings(this.ctx, Number(days) || 30)
  }

  @Get('treasury/stellar-upkeep')
  stellarUpkeep() {
    return lastUpkeep(this.ctx).then((u) => u ?? { at: null })
  }

  @Get('treasury/evm-gas')
  evmGas() {
    return evmGas(this.ctx)
  }

  @Get('treasury/holdings')
  async holdings() {
    const { accounts } = await this.admin.overview()
    return holdings(this.ctx, Object.entries(accounts).flatMap(([name, a]) => (a ? [{ name, address: (a as { address: string }).address }] : [])))
  }

  @Get('disputes/:id/case')
  caseOf(@Param('id') id: string) {
    return this.cases.get(id)
  }

  @Post('disputes/:id/notes')
  @HttpCode(200)
  async caseNote(@Param('id') id: string, @ZBody(caseNoteSchema) b: z.infer<typeof caseNoteSchema>, @Headers('authorization') auth: string | undefined) {
    return this.cases.note(id, b.note, (await staffOf(this.ctx, auth))!.email)
  }

  @Post('disputes/:id/triage')
  @HttpCode(200)
  async triage(@Param('id') id: string, @ZBody(triageSchema) b: z.infer<typeof triageSchema>, @Headers('authorization') auth: string | undefined) {
    return this.cases.triage(id, b, (await staffOf(this.ctx, auth))!.email)
  }

  @Get('logs')
  logs(@ZQuery(logQuery) q: z.infer<typeof logQuery>) {
    return logs(this.ctx, q)
  }

  @Get('logs/stats')
  logStats() {
    return logStats(this.ctx)
  }

  @Get('errors')
  errors(@ZQuery(errorQuery) q: z.infer<typeof errorQuery>) {
    return errorGroups(this.ctx, q.status)
  }

  @Get('errors/:id')
  errorOne(@Param('id') id: string) {
    return errorGroup(this.ctx, id)
  }

  @Post('errors/:id/status')
  @HttpCode(200)
  async errorStatus(@Param('id') id: string, @ZBody(errorStatusBody) b: z.infer<typeof errorStatusBody>, @Headers('authorization') auth: string | undefined) {
    return setErrorStatus(this.ctx, id, b.resolved, b.note, (await staffOf(this.ctx, auth))!.email)
  }

  /** Lost devices: find the account, then send its owner the link. Staff never choose the email. */
  @Get('recoveries')
  recoveries(@ZQuery(searchQuery) q: z.infer<typeof searchQuery>) {
    return q.q.trim() ? findAccounts(this.ctx, q.q) : recentRecoveries(this.ctx)
  }

  @Post('recoveries/:address/link')
  @HttpCode(200)
  async recoveryLink(@Param('address') address: string, @Headers('authorization') auth: string | undefined) {
    return sendRecoveryLink(this.ctx, address, (await staffOf(this.ctx, auth))!.email)
  }

  /** Whether the person signed in may approve a new phone: their passkey is in the server's settings. */
  @Get('recovery-passkey')
  async recoveryPasskey(@Headers('authorization') auth: string | undefined) {
    const who = (await staffOf(this.ctx, auth))!
    return { ready: who.role === 'owner' && !!staffPasskey(this.ctx, who.email) }
  }

  /** Klyro as guardian approves the phone behind a code. Owners only, each time with their own passkey. */
  @Post('recoveries/:address/approve/start')
  @HttpCode(200)
  async approveStart(@Param('address') address: string, @ZBody(approvalBody) b: z.infer<typeof approvalBody>, @Headers('authorization') auth: string | undefined) {
    return startApproval(this.ctx, (await staffOf(this.ctx, auth))!, address, b)
  }

  @Post('recoveries/:address/approve')
  @HttpCode(200)
  async approve(@Param('address') address: string, @ZBody(approvalDone) b: z.infer<typeof approvalDone>, @Headers('authorization') auth: string | undefined) {
    return finishApproval(this.ctx, (await staffOf(this.ctx, auth))!, address, b)
  }

  @Get('developers')
  developers() {
    return developers(this.ctx)
  }

  /** One customer of a developer's app: their own Klyro wallet if they have one, and where their purchases went. */
  @Get('developers/customer-balance')
  customerBalance(@ZQuery(customerQuery) q: z.infer<typeof customerQuery>) {
    return customerBalance(this.ctx, q.app, q.customer)
  }

  /** What one Stellar account holds now: a wallet made in an app, or the account an app is paid at. */
  @Get('balance/:address')
  balance(@Param('address') address: string) {
    return stellarBalance(this.ctx, address)
  }

  @Get('chains')
  chainList() {
    return chains(this.ctx)
  }

  @Get('owed')
  owed() {
    return this.staffUsers.owed()
  }

  @Get('stats')
  stats(@ZQuery(statsQuery) q: z.infer<typeof statsQuery>) {
    return this.svc.stats(q.days)
  }

  @Get('analytics')
  analytics() {
    return this.svc.analytics()
  }

  @Get('system')
  system() {
    return this.svc.system()
  }

  @Post('webhooks/:id/retry')
  @HttpCode(200)
  retryWebhook(@Param('id') id: string) {
    return this.svc.retryWebhook(id)
  }

  @Post('recurring/:id/stop')
  @HttpCode(200)
  stopRecurring(@Param('id') id: string) {
    return this.svc.stopRecurring(id)
  }

  /** Kill switch: pause or resume one chain and network (migration 054). */
  @Post('chains/:chain/:network')
  @HttpCode(200)
  async setChain(@Param('chain') chain: string, @Param('network') network: string, @ZBody(switchBody) b: z.infer<typeof switchBody>, @Headers('authorization') auth: string | undefined) {
    const who = await staffOf(this.ctx, auth)
    return this.chains.setSwitch(chain, network, b, `staff:${who?.email ?? 'unknown'}`)
  }
}

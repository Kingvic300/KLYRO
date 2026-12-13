import { Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, UseGuards, UseInterceptors } from '@nestjs/common'
import { z } from 'zod'
import { ZBody, ZQuery } from '../decorators/params.decorator'
import { StaffGuard } from '../guards/auth.guards'
import { StaffAuditInterceptor } from '../interceptors/staff-audit.interceptor'
import { AdminConsoleService } from '../service/admin-console.service'
import { staffOf } from '../service/admin/admin'
import { health, metrics, search } from '../service/admin/ops'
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
const metricsQuery = z.object({ days: z.coerce.number().int().min(1).max(180).default(30), kind: z.string().max(20).default('') })
const searchQuery = z.object({ q: z.string().max(200).default('') })
const statsQuery = z.object({ days: z.coerce.number().int().min(7).max(180).default(30) })

/** The separate Klyro Admin app: browse everything, a user's whole picture, stats, system, staff. */
@Controller('v1/admin')
@UseGuards(StaffGuard)
@UseInterceptors(StaffAuditInterceptor)
export class AdminConsoleController {
  constructor(
    @Inject(AdminConsoleService) private readonly svc: AdminConsoleService,
    @Inject(StaffUsersService) private readonly staffUsers: StaffUsersService,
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
    return metrics(this.ctx, q.days, q.kind)
  }

  @Get('health')
  health() {
    return health(this.ctx)
  }

  @Get('search')
  search(@ZQuery(searchQuery) q: z.infer<typeof searchQuery>) {
    return search(this.ctx, q.q)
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

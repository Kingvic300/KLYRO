import { Controller, Get, HttpCode, Inject, Param, Post, Query, UseGuards, UseInterceptors } from '@nestjs/common'
import { z } from 'zod'
import { ZQuery } from '../decorators/params.decorator'
import { StaffGuard } from '../guards/auth.guards'
import { StaffAuditInterceptor } from '../interceptors/staff-audit.interceptor'
import { AdminConsoleService } from '../service/admin-console.service'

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
const statsQuery = z.object({ days: z.coerce.number().int().min(7).max(180).default(30) })

/** The separate Klyro Admin app: browse everything, a user's whole picture, stats, system, staff. */
@Controller('v1/admin')
@UseGuards(StaffGuard)
@UseInterceptors(StaffAuditInterceptor)
export class AdminConsoleController {
  constructor(@Inject(AdminConsoleService) private readonly svc: AdminConsoleService) {}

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

  @Get('stats')
  stats(@ZQuery(statsQuery) q: z.infer<typeof statsQuery>) {
    return this.svc.stats(q.days)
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
}

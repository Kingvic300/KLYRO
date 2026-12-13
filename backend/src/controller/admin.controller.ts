import { Controller, Delete, Get, Headers, HttpCode, Inject, Param, Post, Req, UseGuards, UseInterceptors } from '@nestjs/common'
import { StaffAuditInterceptor } from '../interceptors/staff-audit.interceptor'
import type { Request } from 'express'
import { z } from 'zod'
import { IpHash, ZBody, ZQuery } from '../decorators/params.decorator'
import { StaffGuard } from '../guards/auth.guards'
import { ROLES } from '../service/admin/roles'
import { AdminService, depositsQuery, paymentsQuery, ledgerReconcileQuery, ledgerTrailParams, merchantsQuery, ordersQuery, resolveSchema } from '../service/admin.service'

const emailSchema = z.object({ email: z.string().trim().email().max(200) })
const staffSchema = emailSchema.extend({ role: z.enum(ROLES).default('analyst') })
const verifySchema = z.object({ email: z.string().trim().email().max(200), code: z.string().trim().regex(/^\d{6}$/, 'The code is 6 digits.') })

/** Signing in: outside the staff guard. Rate limited per IP and per email. */
@Controller('v1/admin')
export class AdminLoginController {
  constructor(@Inject(AdminService) private readonly admin: AdminService) {}

  @Post('login')
  @HttpCode(200)
  login(@ZBody(emailSchema) b: z.infer<typeof emailSchema>, @IpHash() ip: string) {
    return this.admin.login(b.email, ip)
  }

  @Post('login/verify')
  @HttpCode(200)
  verify(@ZBody(verifySchema) b: z.infer<typeof verifySchema>, @IpHash() ip: string) {
    return this.admin.verify(b.email, b.code, ip)
  }

  @Post('logout')
  @HttpCode(200)
  logout(@Headers('authorization') auth?: string) {
    return this.admin.logout(auth)
  }
}

/** Staff routes: Bearer <staff session token from the email-code sign-in>. */
@Controller('v1/admin')
@UseGuards(StaffGuard)
@UseInterceptors(StaffAuditInterceptor)
export class AdminController {
  constructor(@Inject(AdminService) private readonly admin: AdminService) {}

  @Get('me')
  me(@Headers('authorization') auth?: string) {
    return this.admin.me(auth)
  }

  @Get('staff')
  staff() {
    return this.admin.staff()
  }

  @Post('staff')
  @HttpCode(200)
  addStaff(@ZBody(staffSchema) b: z.infer<typeof staffSchema>, @Headers('authorization') auth?: string) {
    return this.admin.addStaff(b.email, auth, b.role)
  }

  @Delete('staff/:email')
  removeStaff(@Param('email') email: string, @Headers('authorization') auth?: string) {
    return this.admin.removeStaff(email, auth)
  }

  @Get('overview')
  overview() {
    return this.admin.overview()
  }

  @Get('merchants')
  merchants(@ZQuery(merchantsQuery) q: z.infer<typeof merchantsQuery>) {
    return this.admin.merchants(q)
  }

  @Get('deposits')
  deposits(@ZQuery(depositsQuery) q: z.infer<typeof depositsQuery>) {
    return this.admin.deposits(q)
  }

  @Post('deposits/:opId/forward')
  @HttpCode(200)
  forward(@Param('opId') opId: string, @Req() req: Request) {
    return this.admin.forward(opId, req)
  }

  @Post('deposits/:opId/resolve')
  @HttpCode(200)
  resolve(@Param('opId') opId: string, @ZBody(resolveSchema) b: z.infer<typeof resolveSchema>) {
    return this.admin.resolve(opId, b)
  }

  /** Payments across accounts; ?status=requires_attention is the queue of unresolved ones. */
  @Get('payments')
  payments(@ZQuery(paymentsQuery) q: z.infer<typeof paymentsQuery>) {
    return this.admin.payments(q)
  }

  /** One payment: legs, status history and its ledger journals. */
  @Get('payments/:id')
  payment(@Param('id') id: string) {
    return this.admin.payment(id)
  }

  /** The books: balance of every ledger account. */
  @Get('ledger/balances')
  ledgerBalances() {
    return this.admin.ledgerBalances()
  }

  /** The books against the orders; with linq=1 also against Linq (slow: reads each recent order back). */
  @Get('ledger/reconcile')
  ledgerReconcile(@ZQuery(ledgerReconcileQuery) q: z.infer<typeof ledgerReconcileQuery>) {
    return this.admin.ledgerReconcile(q)
  }

  /** One order's journals: its audit trail. */
  @Get('ledger/:source/:id')
  ledgerTrail(@Param('source') source: string, @Param('id') id: string) {
    return this.admin.ledgerTrail(ledgerTrailParams.parse({ source, id }))
  }

  @Get('orders')
  orders(@ZQuery(ordersQuery) q: z.infer<typeof ordersQuery>) {
    return this.admin.orders(q)
  }

  @Get('apps')
  apps() {
    return this.admin.apps()
  }

  @Post('apps/:id/revoke')
  @HttpCode(200)
  revokeApp(@Param('id') id: string) {
    return this.admin.revokeApp(id)
  }
}

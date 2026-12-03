import { Controller, Get, Headers, HttpCode, Inject, Param, Post, Req, UseGuards } from '@nestjs/common'
import type { Request } from 'express'
import type { z } from 'zod'
import { ZBody, ZQuery } from '../../common/decorators/params'
import { StaffGuard } from '../../common/guards/auth.guards'
import { AdminService, depositsQuery, kycQuery, merchantsQuery, ordersQuery, resolveSchema } from './admin.service'

/** Adding the first staff wallet needs the ADMIN_TOKEN itself, so it sits outside the staff guard. */
@Controller('v1/admin')
export class AdminSetupController {
  constructor(@Inject(AdminService) private readonly admin: AdminService) {}

  @Post('staff')
  @HttpCode(200)
  addStaff(@Headers('authorization') auth: string | undefined, @Req() req: Request) {
    return this.admin.addStaff(auth, req)
  }
}

/** Staff routes: Bearer ADMIN_TOKEN, or a staff wallet signed in with its passkey. */
@Controller('v1/admin')
@UseGuards(StaffGuard)
export class AdminController {
  constructor(@Inject(AdminService) private readonly admin: AdminService) {}

  @Get('me')
  me(@Headers('authorization') auth?: string) {
    return this.admin.me(auth)
  }

  @Get('overview')
  overview() {
    return this.admin.overview()
  }

  @Get('merchants')
  merchants(@ZQuery(merchantsQuery) q: z.infer<typeof merchantsQuery>) {
    return this.admin.merchants(q)
  }

  @Get('kyc')
  kyc(@ZQuery(kycQuery) q: z.infer<typeof kycQuery>) {
    return this.admin.kyc(q)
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

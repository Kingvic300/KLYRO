/** Developer access requests: apply for Klyro Connect, and staff approve or reject. */
import { Controller, Get, HttpCode, Inject, Param, Post, UseGuards, UseInterceptors } from '@nestjs/common'
import { StaffAuditInterceptor } from '../interceptors/staff-audit.interceptor'
import { BodyReader, IpHash, QueryReader, type Reader } from '../decorators/params.decorator'
import { StaffGuard } from '../guards/auth.guards'
import { AccessService } from '../service/access.service'

@Controller('v1/connect')
export class AccessController {
  constructor(@Inject(AccessService) private readonly svc: AccessService) {}

  @Post('access-requests')
  postAccessRequests(@IpHash() ipHash: string, @BodyReader() body: Reader) {
    return this.svc.postAccessRequests(ipHash, body)
  }

  @Get('admin/access-requests')
  @UseGuards(StaffGuard)
  @UseInterceptors(StaffAuditInterceptor)
  getAdminAccessRequests(@QueryReader() query: Reader) {
    return this.svc.getAdminAccessRequests(query)
  }

  @Post('admin/access-requests/:id/approve')
  @HttpCode(200)
  @UseGuards(StaffGuard)
  @UseInterceptors(StaffAuditInterceptor)
  postAdminAccessRequestsByIdApprove(@Param('id') id: string, @BodyReader() body: Reader) {
    return this.svc.postAdminAccessRequestsByIdApprove(id, body)
  }

  @Post('admin/access-requests/:id/reject')
  @HttpCode(200)
  @UseGuards(StaffGuard)
  @UseInterceptors(StaffAuditInterceptor)
  postAdminAccessRequestsByIdReject(@Param('id') id: string, @BodyReader() body: Reader) {
    return this.svc.postAdminAccessRequestsByIdReject(id, body)
  }
}

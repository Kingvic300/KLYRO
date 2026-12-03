import { Controller, Get, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common'
import { BodyReader, IpHash, QueryReader, type Reader } from '../../common/decorators/params'
import { StaffGuard } from '../../common/guards/auth.guards'
import { AccessService } from './access.service'

@Controller('v1/connect')
export class AccessController {
  constructor(@Inject(AccessService) private readonly svc: AccessService) {}

  @Post('access-requests')
  postAccessRequests(@IpHash() ipHash: string, @BodyReader() body: Reader) {
    return this.svc.postAccessRequests(ipHash, body)
  }

  @Get('admin/access-requests')
  @UseGuards(StaffGuard)
  getAdminAccessRequests(@QueryReader() query: Reader) {
    return this.svc.getAdminAccessRequests(query)
  }

  @Post('admin/access-requests/:id/approve')
  @HttpCode(200)
  @UseGuards(StaffGuard)
  postAdminAccessRequestsByIdApprove(@Param('id') id: string, @BodyReader() body: Reader) {
    return this.svc.postAdminAccessRequestsByIdApprove(id, body)
  }

  @Post('admin/access-requests/:id/reject')
  @HttpCode(200)
  @UseGuards(StaffGuard)
  postAdminAccessRequestsByIdReject(@Param('id') id: string, @BodyReader() body: Reader) {
    return this.svc.postAdminAccessRequestsByIdReject(id, body)
  }
}

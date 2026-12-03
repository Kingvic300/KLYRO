import { Controller, Delete, Get, Header, HttpCode, Inject, Query, UseGuards } from '@nestjs/common'
import type { SessionInfo } from '../../context'
import { CurrentSession } from '../../common/decorators/params'
import { NetworkGuard, RateLimit, SessionGuard } from '../../common/guards/auth.guards'
import { PrivacyService } from './privacy.service'

@Controller('v1/account')
@UseGuards(NetworkGuard, SessionGuard)
export class PrivacyController {
  constructor(@Inject(PrivacyService) private readonly privacy: PrivacyService) {}

  @Get('export')
  @Header('Content-Disposition', 'attachment; filename="klyro-export.json"')
  @UseGuards(RateLimit('export', 10, 3600, 'account'))
  export(@CurrentSession() s: SessionInfo) {
    return this.privacy.export(s)
  }

  @Delete('data')
  @HttpCode(200)
  @UseGuards(RateLimit('delete-data', 5, 3600, 'account'))
  deleteData(@CurrentSession() s: SessionInfo, @Query('confirm') confirm?: unknown) {
    return this.privacy.deleteData(s, typeof confirm === 'string' ? confirm : undefined)
  }
}

/** Staff routes for compliance alerts, under /v1/admin/aml. Each one checks the Owner or Compliance role itself. */
import { Controller, Get, Headers, HttpCode, Inject, Param, Post, UseGuards } from '@nestjs/common'
import type { z } from 'zod'
import { ZBody, ZQuery } from '../decorators/params.decorator'
import { StaffGuard } from '../guards/auth.guards'
import { AmlService, alertsQuery, closedQuery, decideSchema, openSchema, pasteSchema } from '../service/aml.service'
import { caseNoteSchema } from '../service/cases.service'

@Controller('v1/admin/aml')
@UseGuards(StaffGuard)
export class AmlController {
  constructor(@Inject(AmlService) private readonly aml: AmlService) {}

  @Get('alerts')
  async list(@ZQuery(alertsQuery) q: z.infer<typeof alertsQuery>, @Headers('authorization') auth: string | undefined) {
    await this.aml.staff(auth)
    return this.aml.list(q)
  }

  @Get('alerts/:id')
  async get(@Param('id') id: string, @Headers('authorization') auth: string | undefined) {
    return this.aml.get(id, await this.aml.staff(auth))
  }

  @Post('alerts/:id/notes')
  @HttpCode(200)
  async note(@Param('id') id: string, @ZBody(caseNoteSchema) b: z.infer<typeof caseNoteSchema>, @Headers('authorization') auth: string | undefined) {
    return this.aml.note(id, b.note, await this.aml.staff(auth))
  }

  @Post('alerts/:id/decide')
  @HttpCode(200)
  async decide(@Param('id') id: string, @ZBody(decideSchema) b: z.infer<typeof decideSchema>, @Headers('authorization') auth: string | undefined) {
    return this.aml.decide(id, b, await this.aml.staff(auth))
  }

  @Post('lists/nigeria')
  @HttpCode(200)
  async paste(@ZBody(pasteSchema) b: z.infer<typeof pasteSchema>, @Headers('authorization') auth: string | undefined) {
    return this.aml.pasteList(b.text, await this.aml.staff(auth))
  }

  @Get('closed')
  async closed(@ZQuery(closedQuery) q: z.infer<typeof closedQuery>, @Headers('authorization') auth: string | undefined) {
    await this.aml.staff(auth)
    return this.aml.closed(q.address)
  }

  @Post('closed/:id/open')
  @HttpCode(200)
  async open(@Param('id') id: string, @ZBody(openSchema) b: z.infer<typeof openSchema>, @Headers('authorization') auth: string | undefined) {
    return this.aml.openClosed(id, b.reason, await this.aml.staff(auth))
  }
}

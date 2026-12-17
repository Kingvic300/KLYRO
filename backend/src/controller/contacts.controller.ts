/** Contacts of a Solana-account session, with cursor sync. Saved recipients for that older sign-in. */
import { Controller, Delete, Get, Header, HttpCode, Inject, Param, Put, Query, Res, UseGuards } from '@nestjs/common'
import type { Response } from 'express'
import type { z } from 'zod'
import type { SessionInfo } from '../configuration/context'
import { CurrentSession, ZBody, ZQuery } from '../decorators/params.decorator'
import { NetworkGuard, RateLimit, SessionGuard } from '../guards/auth.guards'
import { ContactsService, listQuery, putSchema } from '../service/contacts.service'

@Controller('v1/contacts')
@UseGuards(NetworkGuard, SessionGuard, RateLimit('contacts', 120, 60, 'account'))
export class ContactsController {
  constructor(@Inject(ContactsService) private readonly contacts: ContactsService) {}

  @Get()
  list(@CurrentSession() s: SessionInfo, @ZQuery(listQuery) q: z.infer<typeof listQuery>) {
    return this.contacts.list(s, q)
  }

  @Get('export')
  @Header('Content-Disposition', 'attachment; filename="klyro-contacts.json"')
  export(@CurrentSession() s: SessionInfo) {
    return this.contacts.export(s)
  }

  @Put(':id')
  async put(@CurrentSession() s: SessionInfo, @Param('id') id: string, @ZBody(putSchema) b: z.infer<typeof putSchema>, @Res({ passthrough: true }) res: Response) {
    const { status, contact } = await this.contacts.put(s, id, b)
    res.status(status)
    return { contact }
  }

  @Delete(':id')
  @HttpCode(200)
  remove(@CurrentSession() s: SessionInfo, @Param('id') id: string, @Query('version') version?: string) {
    return this.contacts.remove(s, id, typeof version === 'string' ? version : undefined)
  }

  @Delete()
  @HttpCode(200)
  removeAll(@CurrentSession() s: SessionInfo, @Query('confirm') confirm?: string) {
    return this.contacts.removeAll(s, typeof confirm === 'string' ? confirm : undefined)
  }
}

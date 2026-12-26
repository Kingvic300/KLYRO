/** POST /mcp: Klyro for AI agents, over the Model Context Protocol (Streamable HTTP, no session). Read-only tools; no key. */
import { Controller, Delete, Get, Inject, Post, Res, UseGuards } from '@nestjs/common'
import type { Response } from 'express'
import { IpHash, RawText } from '../decorators/params.decorator'
import { RateLimit } from '../guards/auth.guards'
import { McpService } from '../service/mcp.service'

@Controller('mcp')
export class McpController {
  constructor(@Inject(McpService) private readonly svc: McpService) {}

  @Post()
  @UseGuards(RateLimit('mcp-post', 120, 60))
  async post(@RawText() body: string, @IpHash() ipHash: string, @Res() res: Response) {
    const out = await this.svc.post(body, ipHash)
    res.status(out.status)
    if (out.json === undefined) res.end()
    else res.json(out.json)
  }

  /** There is no stream to open and no session to end: the protocol's answer to both is 405. */
  @Get()
  get(@Res() res: Response) {
    res.status(405).setHeader('Allow', 'POST').json({ error: 'This is an MCP server. Send JSON-RPC by POST.', code: 'method_not_allowed' })
  }
  @Delete()
  del(@Res() res: Response) {
    res.status(405).setHeader('Allow', 'POST').json({ error: 'There is no session to end.', code: 'method_not_allowed' })
  }
}

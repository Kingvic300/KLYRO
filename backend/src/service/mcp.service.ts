/** The MCP endpoint for AI agents: switch, limits and the tools it offers. */
import { Inject, Injectable } from '@nestjs/common'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { notFound } from '../exception/errors'
import { rateLimit } from '../utils/ratelimit'
import { handleBody } from './mcp/protocol'
import { mcpServer } from './mcp/tools'
import { UniversalIdService } from './universal-id.service'

@Injectable()
export class McpService {
  constructor(
    @InjectCtx() private readonly ctx: Ctx,
    @Inject(UniversalIdService) private readonly ids: UniversalIdService,
  ) {}

  async post(body: string, ipHash: string) {
    if (!this.ctx.cfg.MCP_ENABLED) throw notFound('The MCP server is switched off.')
    const server = mcpServer(this.ctx, (name) => this.ids.card(name, ipHash))
    // Each call in a batch counts, so a batch is no way round the limit.
    const tools = server.tools.map((t) => ({
      ...t,
      run: async (args: Record<string, unknown>) => {
        await rateLimit(this.ctx.redis, `mcp:${ipHash}`, 60, 60)
        return t.run(args)
      },
    }))
    return handleBody(body, { ...server, tools })
  }
}

import { Controller, HttpCode, Inject, Post, Req, UseGuards } from '@nestjs/common'
import type { Request } from 'express'
import type { SessionInfo } from '../configuration/context'
import { CurrentSession, StellarAddress, Var } from '../decorators/params.decorator'
import { NetworkGuard, SessionGuard, StellarAuthGuard } from '../guards/auth.guards'
import { AssistantService } from '../service/assistant.service'

/** POST /v1/assistant/chat, and /assistant/chat (the path the frontend used first), same rules. */
@Controller()
@UseGuards(NetworkGuard, SessionGuard)
export class AssistantController {
  constructor(@Inject(AssistantService) private readonly assistant: AssistantService) {}

  @Post(['v1/assistant/chat', 'assistant/chat'])
  @HttpCode(200)
  chat(@CurrentSession() s: SessionInfo, @Var('requestId') requestId: string | undefined, @Req() req: Request) {
    return this.assistant.chat(s, requestId, req)
  }
}

/** POST /v1/stellar/assistant/chat: the assistant for a Klyro wallet on Stellar. */
@Controller('v1/stellar/assistant')
@UseGuards(StellarAuthGuard)
export class StellarAssistantController {
  constructor(@Inject(AssistantService) private readonly assistant: AssistantService) {}

  @Post('chat')
  @HttpCode(200)
  chat(@StellarAddress() address: string, @Var('requestId') requestId: string | undefined, @Req() req: Request) {
    return this.assistant.chatStellar(address, requestId, req)
  }
}

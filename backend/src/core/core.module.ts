import { Global, Module, type DynamicModule } from '@nestjs/common'
import type { Ctx } from '../context'
import { CTX } from '../common/ctx'

/** Makes the shared context (config, db, redis, chains, log, email, ...) injectable everywhere. */
@Global()
@Module({})
export class CoreModule {
  static forRoot(ctx: Ctx): DynamicModule {
    return { module: CoreModule, providers: [{ provide: CTX, useValue: ctx }], exports: [CTX] }
  }
}

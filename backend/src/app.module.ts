import { Module, type DynamicModule, type Type } from '@nestjs/common'
import type { Ctx } from './context'
import { CoreModule } from './core/core.module'
import { ContactsModule } from './modules/contacts/contacts.module'

/**
 * Feature modules in match order: when two routes could match a request, the one in the module
 * listed first serves it.
 */
export const FEATURES: Type[] = [ContactsModule]

@Module({})
export class AppModule {
  static forRoot(ctx: Ctx, extra: Type[] = []): DynamicModule {
    return { module: AppModule, imports: [CoreModule.forRoot(ctx), ...FEATURES, ...extra] }
  }
}

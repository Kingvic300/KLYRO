import { Module, type DynamicModule, type Type } from '@nestjs/common'
import type { Ctx } from './context'
import { CoreModule } from './core/core.module'
import { AccountsModule } from './modules/accounts/accounts.module'
import { AuthModule } from './modules/auth/auth.module'
import { ContactsModule } from './modules/contacts/contacts.module'
import { EmailModule } from './modules/email/email.module'
import { PrivacyModule } from './modules/privacy/privacy.module'
import { RecoveryModule } from './modules/recovery/recovery.module'
import { SponsorModule } from './modules/sponsor/sponsor.module'
import { HealthModule } from './modules/health/health.module'
import { SystemModule } from './modules/system/system.module'
import { WebhooksModule } from './modules/webhooks/webhooks.module'
import { RelayModule } from './modules/relay/relay.module'
import { AssistantModule } from './modules/assistant/assistant.module'
import { LegacyModule } from './modules/legacy/legacy.module'
import { NgnModule } from './modules/ngn/ngn.module'
import { legacyFlags } from './legacy/legacy'

/**
 * Feature modules in match order: when two routes could match a request, the one in the module
 * listed first serves it.
 */
export const features = (ctx: Ctx): (Type | DynamicModule)[] => [HealthModule, SystemModule, WebhooksModule, AssistantModule, AuthModule, AccountsModule, ContactsModule, RecoveryModule, EmailModule, NgnModule.forRoot(legacyFlags(ctx).naira), PrivacyModule, SponsorModule, RelayModule]

@Module({})
export class AppModule {
  static forRoot(ctx: Ctx, extra: Type[] = []): DynamicModule {
    return { module: AppModule, imports: [CoreModule.forRoot(ctx), ...features(ctx), ...extra, LegacyModule] }
  }
}

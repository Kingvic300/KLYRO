import { Module } from '@nestjs/common'
import { AccessController } from './access.controller'
import { AccessService } from './access.service'
import { ConnectController } from './connect.controller'
import { ConnectService } from './connect.service'
import { ConnectKeyGuard } from './connect-key.guard'
import { DevAppsController } from './dev-apps.controller'
import { DevAppsService } from './dev-apps.service'
import { DeveloperController } from './developer.controller'
import { DeveloperService } from './developer.service'

/**
 * Klyro Connect: developer access by invitation, the developer console (apps, keys, billing,
 * mounted under /v1/stellar behind the passkey sign-in) and the API apps call with their key.
 */
@Module({
  controllers: [AccessController, ConnectController, DeveloperController, DevAppsController],
  providers: [AccessService, ConnectService, DeveloperService, DevAppsService, ConnectKeyGuard],
})
export class ConnectModule {}

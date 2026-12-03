import { Module, type DynamicModule } from '@nestjs/common'
import { MockNgnController } from './mock-ngn.controller'
import { MockNgnService } from './mock-ngn.service'
import { NgnController } from './ngn.controller'
import { NgnAvailableGuard, NgnService } from './ngn.service'

/** Naira rails. Test mode (NAIRA_MOCK) swaps in a stand-in with the same routes and shapes. */
@Module({})
export class NgnModule {
  static forRoot(mock: boolean): DynamicModule {
    return mock
      ? { module: NgnModule, controllers: [MockNgnController], providers: [MockNgnService] }
      : { module: NgnModule, controllers: [NgnController], providers: [NgnService, NgnAvailableGuard] }
  }
}

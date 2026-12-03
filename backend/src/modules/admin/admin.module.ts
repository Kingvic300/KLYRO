import { Module } from '@nestjs/common'
import { AdminController, AdminSetupController } from './admin.controller'
import { AdminService } from './admin.service'

@Module({ controllers: [AdminSetupController, AdminController], providers: [AdminService] })
export class AdminModule {}

import { Module } from '@nestjs/common'
import { BillsController } from './bills.controller'
import { BillsService } from './bills.service'
import { BridgeController } from './bridge.controller'
import { BridgeService } from './bridge.service'
import { CashoutController } from './cashout.controller'
import { CashoutService } from './cashout.service'
import { CloseController } from './close.controller'
import { CloseService } from './close.service'
import { DepositsController } from './deposits.controller'
import { DepositsService } from './deposits.service'
import { KycController } from './kyc.controller'
import { KycService } from './kyc.service'
import { MerchantsController } from './merchants.controller'
import { MerchantsService } from './merchants.service'
import { OnrampController } from './onramp.controller'
import { OnrampService } from './onramp.service'
import { PhonesController } from './phones.controller'
import { PhonesService } from './phones.service'
import { StellarController } from './stellar.controller'
import { StellarService } from './stellar.service'
import { UsernamesController } from './usernames.controller'
import { UsernamesService } from './usernames.service'

/**
 * The Stellar wallet under /v1/stellar: passkey sign-in, prepare and submit, timeline, payment
 * requests, recurring payments, and the money features built on it (bills, bridge, cash-out,
 * deposits, buying with naira, merchants, usernames, phone numbers, identity tiers, closing).
 */
@Module({
  controllers: [StellarController, BillsController, BridgeController, CashoutController, DepositsController, CloseController, OnrampController, MerchantsController, UsernamesController, PhonesController, KycController],
  providers: [StellarService, BillsService, BridgeService, CashoutService, DepositsService, CloseService, OnrampService, MerchantsService, UsernamesService, PhonesService, KycService],
})
export class StellarModule {}

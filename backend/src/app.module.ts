import { Module, type DynamicModule } from '@nestjs/common'
import { AdminSupportController, SupportController } from './controller/support.controller'
import { SupportService } from './service/support.service'
import type { Ctx } from './configuration/context'
import { CTX } from './configuration/ctx'
import { legacyFlags } from './service/legacy/legacy'
import { AccessController } from './controller/access.controller'
import { AccountsController } from './controller/accounts.controller'
import { AdminController, AdminLoginController } from './controller/admin.controller'
import { AdminConsoleController } from './controller/admin-console.controller'
import { AuthController } from './controller/auth.controller'
import { BillsController } from './controller/bills.controller'
import { BridgeController } from './controller/bridge.controller'
import { CashoutController } from './controller/cashout.controller'
import { CloseController } from './controller/close.controller'
import { McpController } from './controller/mcp.controller'
import { UsdcBridgeController } from './controller/usdc-bridge.controller'
import { McpService } from './service/mcp.service'
import { UsdcBridgeService } from './service/usdc-bridge.service'
import { ConnectController } from './controller/connect.controller'
import { ContactsController } from './controller/contacts.controller'
import { AdminDisputesController, DisputesController } from './controller/disputes.controller'
import { DepositsController } from './controller/deposits.controller'
import { DevAppsController } from './controller/dev-apps.controller'
import { DeveloperController } from './controller/developer.controller'
import { EmailController } from './controller/email.controller'
import { EvmController, EvmLinkController, EvmWalletController, EvmWalletHomeController } from './controller/evm.controller'
import { HealthController } from './controller/health.controller'
import { OgController } from './controller/og.controller'
import { LegacyController } from './controller/legacy.controller'
import { MarketController } from './controller/market.controller'
import { MarketDataController } from './market-data/market-data.controller'
import { MarketDataService } from './market-data/market-data.service'
import { MerchantsController } from './controller/merchants.controller'
import { MockNgnController } from './controller/mock-ngn.controller'
import { NgnController } from './controller/ngn.controller'
import { OnrampController } from './controller/onramp.controller'
import { BuyController } from './controller/buy.controller'
import { PhonesController } from './controller/phones.controller'
import { PrivacyController } from './controller/privacy.controller'
import { RecoveryController } from './controller/recovery.controller'
import { RelayController } from './controller/relay.controller'
import { SponsorController } from './controller/sponsor.controller'
import { LiveController } from './controller/live.controller'
import { StellarController } from './controller/stellar.controller'
import { SuiApprovalController, SuiController } from './controller/sui.controller'
import { StarknetController } from './controller/starknet.controller'
import { RecoveryCodeController } from './controller/recovery-code.controller'
import { WalletController } from './controller/wallet.controller'
import { IdentityController } from './controller/identity.controller'
import { ChainsController } from './controller/chains.controller'
import { AssistantController } from './controller/assistant.controller'
import { SystemController } from './controller/system.controller'
import { UsernamesController } from './controller/usernames.controller'
import { PayLinkController } from './controller/pay-link.controller'
import { UniversalIdController } from './controller/universal-id.controller'
import { AvatarsController } from './controller/avatars.controller'
import { WebhooksController } from './controller/webhooks.controller'
import { ConnectKeyGuard } from './guards/connect-key.guard'
import { AccessService } from './service/access.service'
import { AccountsService } from './service/accounts.service'
import { AdminService } from './service/admin.service'
import { AdminConsoleService } from './service/admin-console.service'
import { AuthService } from './service/auth.service'
import { BillsService } from './service/bills.service'
import { BridgeService } from './service/bridge.service'
import { CashoutService } from './service/cashout.service'
import { CloseService } from './service/close.service'
import { ConnectService } from './service/connect.service'
import { ContactsService } from './service/contacts.service'
import { DisputesService } from './service/disputes.service'
import { StaffUsersService } from './service/staff-users.service'
import { CasesService } from './service/cases.service'
import { AmlService } from './service/aml.service'
import { AmlController } from './controller/aml.controller'
import { DepositsService } from './service/deposits.service'
import { DevAppsService } from './service/dev-apps.service'
import { DeveloperService } from './service/developer.service'
import { EmailService } from './service/email.service'
import { EvmService } from './service/evm.service'
import { EvmWalletService } from './service/evm-wallet.service'
import { HealthService } from './service/health.service'
import { MarketService } from './service/market.service'
import { MerchantsService } from './service/merchants.service'
import { MockNgnService } from './service/mock-ngn.service'
import { NgnAvailableGuard, NgnService } from './service/ngn.service'
import { OnrampService } from './service/onramp.service'
import { BuyService } from './service/buy.service'
import { PhonesService } from './service/phones.service'
import { PrivacyService } from './service/privacy.service'
import { RecoveryService } from './service/recovery.service'
import { RelayService } from './service/relay.service'
import { SponsorService } from './service/sponsor.service'
import { StellarService } from './service/stellar.service'
import { StellarEmailService } from './service/stellar-email.service'
import { StellarEmailController } from './controller/stellar-email.controller'
import { PaymentNotesService } from './service/payment-notes.service'
import { PaymentNotesController } from './controller/payment-notes.controller'
import { PaymentsService } from './service/payments.service'
import { CrossChainService } from './service/cross-chain.service'
import { CrossChainController, WalletCrossChainController } from './controller/cross-chain.controller'
import { ConnectPaymentsController, WalletPaymentsController } from './controller/payments.controller'
import { SuiService } from './service/sui.service'
import { GnoController } from './controller/gno.controller'
import { SolWalletController } from './controller/sol-wallet.controller'
import { GnoSwapController } from './controller/gno-swap.controller'
import { CrossChainQuoteService } from './service/cross-chain-quote.service'
import { CrossChainTransactionService } from './service/cross-chain-transaction.service'
import { SolanaSwapService } from './service/solana-swap.service'
import { TransactionStatusService } from './service/transaction-status.service'
import { GnoBridgeService } from './service/gno-bridge.service'
import { GnoDeskService } from './service/gno-desk.service'
import { GnoGasService } from './service/gno-gas.service'
import { GnoWalletService } from './service/gno-wallet.service'
import { SolWalletService } from './service/sol-wallet.service'
import { StarknetService } from './service/starknet.service'
import { PasskeyVaultService } from './service/passkey-vault.service'
import { RecoveryCodeService } from './service/recovery-code.service'
import { WalletService } from './service/wallet.service'
import { IdentityService } from './service/identity.service'
import { ChainsService } from './service/chains.service'
import { AssistantService } from './service/assistant.service'
import { SystemService } from './service/system.service'
import { UsernamesService } from './service/usernames.service'
import { PayLinkService } from './service/pay-link.service'
import { UniversalIdService } from './service/universal-id.service'
import { AvatarsService } from './service/avatars.service'

/**
 * The whole API in one module. Controllers are listed in match order: when two routes could match
 * a request, the controller listed first serves it. The legacy root paths are wildcards, so they
 * come last. Naira test mode (NAIRA_MOCK) swaps in a stand-in controller with the same routes.
 */
@Module({})
export class AppModule {
  static forRoot(ctx: Ctx): DynamicModule {
    const mockNaira = legacyFlags(ctx).naira
    return {
        module: AppModule,
        controllers: [
        HealthController,
        OgController,
        LiveController,
        StellarController,
        StellarEmailController,
        PaymentNotesController,
        WalletPaymentsController,
        ConnectPaymentsController,
        CrossChainController,
        WalletCrossChainController,
        BillsController,
        BridgeController,
        CashoutController,
        DepositsController,
        CloseController,
        OnrampController,
        BuyController,
        MerchantsController,
        UsernamesController,
        PayLinkController,
        UniversalIdController,
        AvatarsController,
        PhonesController,
        SystemController,
        WebhooksController,
        AuthController,
        AccountsController,
        ContactsController,
        DisputesController,
        AdminDisputesController,
        SupportController,
        AdminSupportController,
        RecoveryController,
        EmailController,
        ...(mockNaira ? [MockNgnController] : [NgnController]),
        PrivacyController,
        SponsorController,
        RelayController,
        MarketController,
        MarketDataController,
        AdminLoginController,
        AdminController,
        AmlController,
        AdminConsoleController,
        AccessController,
        ConnectController,
        DeveloperController,
        DevAppsController,
        SuiController,
        SuiApprovalController,
        GnoController,
        SolWalletController,
        GnoSwapController,
        StarknetController,
        WalletController,
        RecoveryCodeController,
        IdentityController,
        ChainsController,
        AssistantController,
        UsdcBridgeController,
        McpController,
        EvmController,
        EvmWalletController,
        EvmWalletHomeController,
        EvmLinkController,
        LegacyController,
        ],
        providers: [
        { provide: CTX, useValue: ctx },
        IdentityService,
        ChainsService,
        AssistantService,
        HealthService,
        StellarService,
        StellarEmailService,
        PaymentNotesService,
        PaymentsService,
        CrossChainService,
        BillsService,
        BridgeService,
        CashoutService,
        DepositsService,
        CloseService,
        OnrampService,
        BuyService,
        MerchantsService,
        UsernamesService,
        PayLinkService,
        UniversalIdService,
        AvatarsService,
        PhonesService,
        SystemService,
        AuthService,
        AccountsService,
        ContactsService,
        DisputesService,
        StaffUsersService,
        CasesService,
        AmlService,
        SupportService,
        RecoveryService,
        EmailService,
        PrivacyService,
        SponsorService,
        RelayService,
        MarketService,
        MarketDataService,
        AdminService,
        AdminConsoleService,
        AccessService,
        ConnectService,
        DeveloperService,
        DevAppsService,
        ConnectKeyGuard,
        SuiService,
        GnoBridgeService,
        GnoDeskService,
        GnoGasService,
        GnoWalletService,
        SolWalletService,
        SolanaSwapService,
        CrossChainQuoteService,
        CrossChainTransactionService,
        TransactionStatusService,
        StarknetService,
        WalletService,
        PasskeyVaultService,
        RecoveryCodeService,
        UsdcBridgeService,
        McpService,
        EvmService,
        EvmWalletService,
        ...(mockNaira ? [MockNgnService] : [NgnService, NgnAvailableGuard]),
        ],
    }
  }
}

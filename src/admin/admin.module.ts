import { Module } from '@nestjs/common';
import { AdminAuthModule } from '../admin-auth/admin-auth.module';
import { CustomersModule } from '../customers/customers.module';
import { LoyaltyModule } from '../loyalty/loyalty.module';
import { WalletModule } from '../wallet/wallet.module';
import { AdminApprovalsController } from './admin-approvals.controller';
import { AdminReportsController } from './admin-reports.controller';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { CustomerPurchaseHistoryService } from './customer-purchase-history.service';
import { CustomerReportsService } from './customer-reports.service';
import { PointsProvenanceService } from './points-provenance.service';
import { RepeatPurchaseService } from './repeat-purchase.service';
import { MemberSpendService } from './member-spend.service';
import { ApprovalsService } from './approvals.service';
import { FinanceReportService } from './finance-report.service';
import { ReportingSettingsModule } from './reporting-settings.module';
import { ShopCatalogModule } from '../shop-catalog/shop-catalog.module';
import { HomeAdsModule } from '../home-ads/home-ads.module';
import { EmployeesModule } from '../employees/employees.module';
import { AdminEmployeesController } from './admin-employees.controller';
import { BentoMenuModule } from '../bento/bento-menu.module';
import { BentoModule } from '../bento/bento.module';
import { BentoVoucherModule } from '../bento-vouchers/bento-voucher.module';
import { PaymentsModule } from '../payments/payments.module';
import { OrdersModule } from '../orders/orders.module';
import { SalesplayModule } from '../salesplay/salesplay.module';
import { MemberOrdersSettingsAdminController } from './member-orders-settings.admin.controller';
import { EarlyOrderDiscountAdminController } from './early-order-discount.admin.controller';
import { DeliverySettingsAdminController } from './delivery-settings.admin.controller';
import { PickupRulesAdminController } from './pickup-rules.admin.controller';
import { WalletTopUpSettingsAdminController } from './wallet-topup-settings.admin.controller';
import { CounterRedemptionsAdminController } from './counter-redemptions.admin.controller';
import { MemberVouchersAdminController } from './member-vouchers.admin.controller';
import { MemberVouchersAdminService } from './member-vouchers.admin.service';
import { RewardsWorkflowModule } from '../rewards-workflow/rewards-workflow.module';

@Module({
  imports: [
    AdminAuthModule,
    LoyaltyModule,
    CustomersModule,
    WalletModule,
    ShopCatalogModule,
    HomeAdsModule,
    EmployeesModule,
    BentoMenuModule,
    BentoModule,
    ReportingSettingsModule,
    BentoVoucherModule,
    PaymentsModule,
    SalesplayModule,
    OrdersModule,
    RewardsWorkflowModule,
  ],
  controllers: [
    AdminController,
    AdminApprovalsController,
    AdminReportsController,
    AdminEmployeesController,
    PickupRulesAdminController,
    DeliverySettingsAdminController,
    MemberOrdersSettingsAdminController,
    EarlyOrderDiscountAdminController,
    WalletTopUpSettingsAdminController,
    MemberVouchersAdminController,
    CounterRedemptionsAdminController,
  ],
  providers: [
    AdminService,
    ApprovalsService,
    FinanceReportService,
    MemberVouchersAdminService,
    CustomerPurchaseHistoryService,
    MemberSpendService,
    CustomerReportsService,
    RepeatPurchaseService,
    PointsProvenanceService,
  ],
})
export class AdminModule {}

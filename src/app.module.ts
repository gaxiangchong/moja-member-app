import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { AdminModule } from './admin/admin.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { ReadinessModule } from './config/readiness.module';
import { OrdersModule } from './orders/orders.module';
import { CustomersModule } from './customers/customers.module';
import { HealthController } from './health/health.controller';
import { LoyaltyModule } from './loyalty/loyalty.module';
import { PrismaModule } from './prisma/prisma.module';
import { RewardsModule } from './rewards/rewards.module';
import { AdminDashboardModule } from './ui/admin-dashboard.module';
import { WalletModule } from './wallet/wallet.module';
import { SegmentationModule } from './segmentation/segmentation.module';
import { ImportExportModule } from './import-export/import-export.module';
import { MasterDataModule } from './master-data/master-data.module';
import { AdminAuthModule } from './admin-auth/admin-auth.module';
import { MetricsModule } from './metrics/metrics.module';
import { ShopCatalogModule } from './shop-catalog/shop-catalog.module';
import { OpsQueueModule } from './ops-queue/ops-queue.module';
import { PaymentsModule } from './payments/payments.module';
import { HomeAdsModule } from './home-ads/home-ads.module';
import { RewardsWorkflowModule } from './rewards-workflow/rewards-workflow.module';
import { BentoModule } from './bento/bento.module';
import { BentoVoucherModule } from './bento-vouchers/bento-voucher.module';
import { MailerModule } from './mailer/mailer.module';
import { SimulatorModule } from './simulator/simulator.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    MetricsModule,
    ThrottlerModule.forRoot([
      {
        name: 'default',
        ttl: 60_000,
        limit: 120,
      },
    ]),
    PrismaModule,
    AdminAuthModule,
    AuditModule,
    LoyaltyModule,
    CustomersModule,
    AuthModule,
    AdminModule,
    RewardsModule,
    WalletModule,
    SegmentationModule,
    ImportExportModule,
    MasterDataModule,
    ShopCatalogModule,
    OpsQueueModule,
    PaymentsModule,
    HomeAdsModule,
    RewardsWorkflowModule,
    BentoModule,
    BentoVoucherModule,
    MailerModule,
    ReadinessModule,
    OrdersModule,
    AdminDashboardModule,
    // Contributes nothing unless SIMULATOR_ENABLED=true on a non-production host.
    SimulatorModule.register(),
  ],
  controllers: [HealthController],
})
export class AppModule {}

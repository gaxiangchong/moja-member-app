import { Logger, Module, type DynamicModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NotificationsModule } from '../notifications/notifications.module';
import { OpsQueueModule } from '../ops-queue/ops-queue.module';
import { PaymentsModule } from '../payments/payments.module';
import { PrismaModule } from '../prisma/prisma.module';
import { RewardsWorkflowModule } from '../rewards-workflow/rewards-workflow.module';
import { SalesplayModule } from '../salesplay/salesplay.module';
import { simulatorDisabledReason } from './simulator-enabled';
import { SimulatorController } from './simulator.controller';
import { SimulatorGuard } from './simulator.guard';
import { SimulatorService } from './simulator.service';

/**
 * The simulator console, registered only where it is wanted.
 *
 * `register()` is called while the application is being built, so the flag is
 * read from `process.env` rather than from ConfigService. When it is off the
 * module contributes no controller and no provider at all: there is no route
 * to reach, not merely a guarded one.
 */
@Module({})
export class SimulatorModule {
  static register(): DynamicModule {
    const reason = simulatorDisabledReason(process.env);
    if (reason) {
      return { module: SimulatorModule };
    }
    new Logger(SimulatorModule.name).warn(
      'Simulator console is ON at /sim — it places orders, moves them through the kitchen and grants points with no sign-in. Never enable it on a host with real members.',
    );
    return {
      module: SimulatorModule,
      imports: [
        ConfigModule,
        PrismaModule,
        NotificationsModule,
        OpsQueueModule,
        PaymentsModule,
        RewardsWorkflowModule,
        SalesplayModule,
      ],
      controllers: [SimulatorController],
      providers: [SimulatorService, SimulatorGuard],
    };
  }
}

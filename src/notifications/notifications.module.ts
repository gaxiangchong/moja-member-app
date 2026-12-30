import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../prisma/prisma.module';
import { CustomerDevicesService } from './customer-devices.service';
import { EmailService } from './email.service';
import { NotificationTapService } from './notification-tap.service';
import { OrderNotificationService } from './order-notification.service';
import { PushService } from './push.service';
import { ReceiptEmailService } from './receipt-email.service';
import { WhatsappMessagingService } from './whatsapp-messaging.service';

@Module({
  imports: [ConfigModule, PrismaModule],
  providers: [
    NotificationTapService,
    EmailService,
    ReceiptEmailService,
    WhatsappMessagingService,
    PushService,
    CustomerDevicesService,
    OrderNotificationService,
  ],
  exports: [
    NotificationTapService,
    EmailService,
    ReceiptEmailService,
    WhatsappMessagingService,
    PushService,
    CustomerDevicesService,
    OrderNotificationService,
  ],
})
export class NotificationsModule {}

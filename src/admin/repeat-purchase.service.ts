import { Injectable } from '@nestjs/common';
import { CustomerStatus } from '@prisma/client';
import { SPEND_ORDER_STATUSES } from '../orders/member-spend';
import { PrismaService } from '../prisma/prisma.service';
import {
  buildRepeatPurchaseReport,
  type PurchaseEvent,
  type RepeatPurchaseReport,
} from './repeat-purchase';

/**
 * Whether members come back, across both channels. Reads only the dates a
 * purchase happened — not what it was worth — so it stays cheap even once the
 * shop has years of receipts behind it.
 */
@Injectable()
export class RepeatPurchaseService {
  constructor(private readonly prisma: PrismaService) {}

  async report(): Promise<RepeatPurchaseReport> {
    const [members, orders, receipts] = await Promise.all([
      this.prisma.customer.findMany({
        where: { status: { not: CustomerStatus.SUSPENDED } },
        select: { id: true, createdAt: true },
      }),
      this.prisma.customerOrder.findMany({
        where: {
          status: { in: SPEND_ORDER_STATUSES },
          customerId: { not: undefined },
        },
        select: { customerId: true, placedAt: true },
      }),
      this.prisma.posReceipt.findMany({
        // A receipt settling one of our own online orders is that order again.
        where: { customerId: { not: null }, originOnlineOrderId: null },
        select: { customerId: true, soldAt: true, businessDate: true },
      }),
    ]);

    const purchases: PurchaseEvent[] = [
      ...orders.map((o) => ({
        customerId: o.customerId,
        occurredAt: o.placedAt,
      })),
      ...receipts.map((r) => ({
        customerId: r.customerId as string,
        // SalesPlay does not always send a time; the business date is the day.
        occurredAt: r.soldAt ?? r.businessDate,
      })),
    ];

    return buildRepeatPurchaseReport({
      members: members.map((m) => ({
        customerId: m.id,
        signupAt: m.createdAt,
      })),
      purchases,
    });
  }
}

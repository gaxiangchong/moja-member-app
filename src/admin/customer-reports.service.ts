import { Injectable } from '@nestjs/common';
import { CustomerStatus } from '@prisma/client';
import { SPEND_ORDER_STATUSES } from '../orders/member-spend';
import { PrismaService } from '../prisma/prisma.service';
import {
  buildCustomerReport,
  type CustomerReport,
  type MemberReportFacts,
} from './customer-reports';

/**
 * The aggregate view of the membership behind Customers → Customer reports.
 *
 * Spend is read from the running total the purchases keep up to date, the same
 * number the Spent column shows, so the report and the list can never say
 * different things. If that total has drifted, the repair under the member list
 * fixes both at once.
 */
@Injectable()
export class CustomerReportsService {
  constructor(private readonly prisma: PrismaService) {}

  async report(): Promise<CustomerReport> {
    const members = await this.prisma.customer.findMany({
      // A suspended account is not part of the membership any more.
      where: { status: { not: CustomerStatus.SUSPENDED } },
      select: {
        id: true,
        email: true,
        marketingConsent: true,
        wallet: { select: { lifetimeEarnedPoints: true } },
        storedWallet: { select: { lifetimeSpentCents: true } },
      },
    });

    const ids = members.map((m) => m.id);
    const [orders, receipts] = await Promise.all([
      this.prisma.customerOrder.groupBy({
        by: ['customerId'],
        where: {
          customerId: { in: ids },
          status: { in: SPEND_ORDER_STATUSES },
        },
        _count: { _all: true },
      }),
      this.prisma.posReceipt.groupBy({
        by: ['customerId'],
        where: {
          customerId: { in: ids },
          // A receipt that settles one of our own online orders is that order
          // again, not a separate trip to the shop.
          originOnlineOrderId: null,
        },
        _count: { _all: true },
      }),
    ]);

    const orderCount = new Map(
      orders.map((o) => [o.customerId, o._count._all] as const),
    );
    const receiptCount = new Map(
      receipts.map((r) => [r.customerId, r._count._all] as const),
    );

    const facts: MemberReportFacts[] = members.map((m) => ({
      customerId: m.id,
      spentCents: m.storedWallet?.lifetimeSpentCents ?? 0,
      lifetimeEarnedPoints: m.wallet?.lifetimeEarnedPoints ?? 0,
      hasEmail: !!m.email?.trim(),
      marketingConsent: m.marketingConsent,
      paidOrders: orderCount.get(m.id) ?? 0,
      inStoreReceipts: receiptCount.get(m.id) ?? 0,
    }));

    return buildCustomerReport(facts);
  }
}

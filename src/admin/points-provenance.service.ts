import { Injectable } from '@nestjs/common';
import { SPEND_ORDER_STATUSES } from '../orders/member-spend';
import { PrismaService } from '../prisma/prisma.service';
import {
  buildPointsProvenance,
  type LedgerEarn,
  type PointsProvenanceReport,
} from './points-provenance';

/** An orphaned earn with enough about the member to go and look them up. */
export type PointsProvenanceWithNames = PointsProvenanceReport & {
  orphans: PointsProvenanceReport['orphans'] & {
    sample: (PointsProvenanceReport['orphans']['sample'][number] & {
      phoneE164: string;
      displayName: string | null;
    })[];
  };
};

/**
 * Read-only: it explains where members' points came from and which of them
 * have nothing behind them. It never changes a balance — taking points off a
 * member whose order was deleted is a decision for a person, not a sweep,
 * because the deleted order is the only evidence either way.
 */
@Injectable()
export class PointsProvenanceService {
  constructor(private readonly prisma: PrismaService) {}

  async report(): Promise<PointsProvenanceWithNames> {
    const wallets = await this.prisma.loyaltyWallet.findMany({
      where: { pointsCached: { gt: 0 } },
      select: { customerId: true },
    });
    const memberIds = wallets.map((w) => w.customerId);

    const [earns, orders, receipts] = await Promise.all([
      this.prisma.loyaltyLedgerEntry.findMany({
        where: { customerId: { in: memberIds }, deltaPoints: { gt: 0 } },
        select: {
          customerId: true,
          deltaPoints: true,
          reason: true,
          referenceType: true,
          referenceId: true,
        },
      }),
      this.prisma.customerOrder.findMany({
        where: { customerId: { in: memberIds } },
        select: { id: true, customerId: true, status: true },
      }),
      this.prisma.posReceipt.findMany({
        where: { customerId: { in: memberIds } },
        select: { id: true, customerId: true },
      }),
    ]);

    // Who each purchase belongs to, so an entry pointing at someone else's
    // order — or at nothing — stands out.
    const knownOrderIds = new Map(orders.map((o) => [o.id, o.customerId]));
    const knownReceiptIds = new Map(
      receipts.map((r) => [r.id, r.customerId as string]),
    );

    const membersWithPurchases = new Set<string>();
    for (const o of orders) {
      if (SPEND_ORDER_STATUSES.includes(o.status)) {
        membersWithPurchases.add(o.customerId);
      }
    }
    for (const r of receipts) {
      if (r.customerId) membersWithPurchases.add(r.customerId);
    }

    const report = buildPointsProvenance({
      membersWithPoints: memberIds,
      membersWithPurchases,
      earns: earns as LedgerEarn[],
      knownOrderIds,
      knownReceiptIds,
    });

    const names = await this.prisma.customer.findMany({
      where: { id: { in: report.orphans.sample.map((o) => o.customerId) } },
      select: { id: true, phoneE164: true, displayName: true },
    });
    const byId = new Map(names.map((n) => [n.id, n]));

    return {
      ...report,
      orphans: {
        ...report.orphans,
        sample: report.orphans.sample.map((o) => ({
          ...o,
          phoneE164: byId.get(o.customerId)?.phoneE164 ?? '',
          displayName: byId.get(o.customerId)?.displayName ?? null,
        })),
      },
    };
  }
}

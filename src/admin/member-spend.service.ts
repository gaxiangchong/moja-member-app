import { Injectable, Logger } from '@nestjs/common';
import { parseReceipt } from '../salesplay/salesplay-receipt.parser';
import {
  SPEND_ORDER_STATUSES,
  receiptCountsAsSpend,
} from '../orders/member-spend';
import { PrismaService } from '../prisma/prisma.service';

/** One member whose stored total did not match what they actually spent. */
export type SpendCorrection = {
  customerId: string;
  phoneE164: string;
  displayName: string | null;
  storedCents: number;
  actualCents: number;
  differenceCents: number;
};

export type SpendRecalcResult = {
  dryRun: boolean;
  membersChecked: number;
  membersCorrected: number;
  /** Total the stored figures were out by, summed over every member. */
  differenceCents: number;
  /** The largest corrections, for a quick sanity check before applying. */
  sample: SpendCorrection[];
};

const SAMPLE_SIZE = 20;

/**
 * Repairs `stored_wallets.lifetime_spent_cents` from the orders and receipts it
 * is meant to total.
 *
 * The counter is kept up to date as purchases happen — online checkout and
 * in-store receipt ingestion both add to it — but it is a running total, so it
 * drifts: receipts ingested before in-store spend was counted are missing from
 * it, and an order cancelled after payment is never taken back out. This
 * recomputes every member's figure from source and is safe to run repeatedly.
 */
@Injectable()
export class MemberSpendService {
  private readonly logger = new Logger(MemberSpendService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** What each member has actually spent, keyed by customer id. */
  private async actualSpendByMember(): Promise<Map<string, number>> {
    const spend = new Map<string, number>();
    const add = (id: string | null, cents: number) => {
      if (!id || cents <= 0) return;
      spend.set(id, (spend.get(id) ?? 0) + cents);
    };

    const orders = await this.prisma.customerOrder.groupBy({
      by: ['customerId'],
      where: { status: { in: SPEND_ORDER_STATUSES } },
      _sum: { totalCents: true },
    });
    for (const o of orders) add(o.customerId, o._sum.totalCents ?? 0);

    // Receipts carry their SalesPlay payload, and whether one counts depends on
    // what is inside it (deleted, a void, a return), so they are read rather
    // than summed in the database.
    const PAGE = 1000;
    let cursor: string | undefined;
    for (;;) {
      const page = await this.prisma.posReceipt.findMany({
        where: { customerId: { not: null } },
        select: {
          id: true,
          customerId: true,
          netCents: true,
          originOnlineOrderId: true,
          rawPayload: true,
        },
        orderBy: { id: 'asc' },
        take: PAGE,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      if (page.length === 0) break;
      for (const r of page) {
        const parsed = parseReceipt(r.rawPayload);
        const facts = {
          isDeleted: parsed?.isDeleted,
          receiptType: parsed?.receiptType,
        };
        if (!receiptCountsAsSpend(facts, r.originOnlineOrderId)) continue;
        add(r.customerId, r.netCents);
      }
      if (page.length < PAGE) break;
      cursor = page[page.length - 1].id;
    }

    return spend;
  }

  /**
   * Compares every member's stored total with the real one. `dryRun` reports
   * what would change without writing, which is what the admin screen shows
   * before anyone presses the button.
   */
  async recalculate(dryRun: boolean): Promise<SpendRecalcResult> {
    const actual = await this.actualSpendByMember();
    const members = await this.prisma.customer.findMany({
      select: {
        id: true,
        phoneE164: true,
        displayName: true,
        storedWallet: { select: { lifetimeSpentCents: true } },
      },
    });

    const corrections: SpendCorrection[] = [];
    for (const m of members) {
      const storedCents = m.storedWallet?.lifetimeSpentCents ?? 0;
      const actualCents = actual.get(m.id) ?? 0;
      if (storedCents === actualCents) continue;
      corrections.push({
        customerId: m.id,
        phoneE164: m.phoneE164,
        displayName: m.displayName,
        storedCents,
        actualCents,
        differenceCents: actualCents - storedCents,
      });
    }

    if (!dryRun) {
      for (const c of corrections) {
        await this.prisma.storedWallet.upsert({
          where: { customerId: c.customerId },
          create: {
            customerId: c.customerId,
            lifetimeSpentCents: c.actualCents,
          },
          update: { lifetimeSpentCents: c.actualCents },
        });
      }
      this.logger.log(
        `Lifetime spend recalculated: ${corrections.length} of ${members.length} members corrected.`,
      );
    }

    return {
      dryRun,
      membersChecked: members.length,
      membersCorrected: corrections.length,
      differenceCents: corrections.reduce((s, c) => s + c.differenceCents, 0),
      sample: [...corrections]
        .sort(
          (a, b) => Math.abs(b.differenceCents) - Math.abs(a.differenceCents),
        )
        .slice(0, SAMPLE_SIZE),
    };
  }
}

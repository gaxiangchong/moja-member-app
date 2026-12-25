import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { VoucherLifecycleStatus, VoucherStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** Most rows one pass will flip, so a long-neglected database cannot stall the job. */
const BATCH = 1000;
/** Passes per run; BATCH * this is the ceiling on rows flipped in one sweep. */
const MAX_BATCHES = 20;

export type VoucherExpirySweepResult = {
  /** Campaign-model vouchers (`vouchers` table) moved ACTIVE -> EXPIRED. */
  vouchers: number;
  /** Legacy voucher-definition vouchers (`customer_vouchers`) moved ISSUED -> EXPIRED. */
  customerVouchers: number;
};

/**
 * Marks vouchers EXPIRED once their expiry date has passed.
 *
 * Expiry was only ever judged at the moment of redemption, so a voucher that
 * ran out stayed stored as ACTIVE / ISSUED for good. Checkout still refused it,
 * but every reader had to re-derive "is this expired?" from the date, and the
 * admin voucher lists and reports counted stale rows as live.
 *
 * The member app does not depend on this sweep — `getMeRewards` judges expiry
 * on the date, so an expired voucher is hidden the moment it runs out, not when
 * this job next runs. This keeps the stored status honest for everyone else.
 *
 * A LOCKED voucher is deliberately left alone: it is held by an in-progress
 * checkout, which finishes by moving it to USED or releasing it back to ACTIVE.
 * Expiring it underneath that flow would strand the lock. It is picked up on a
 * later sweep, once released.
 */
@Injectable()
export class VoucherExpiryService {
  private readonly logger = new Logger(VoucherExpiryService.name);
  private running = false;

  constructor(private readonly prisma: PrismaService) {}

  /** Just after midnight Malaysian time, so a voucher is expired the day after its date. */
  @Cron('5 0 * * *', { timeZone: 'Asia/Kuala_Lumpur' })
  async runSweep(): Promise<VoucherExpirySweepResult> {
    // Overlapping runs would be harmless (the update is bounded by the same
    // where clause), but there is no point doing the work twice.
    if (this.running) return { vouchers: 0, customerVouchers: 0 };
    this.running = true;
    try {
      const vouchers = await this.expireCampaignVouchers().catch((err) =>
        this.sweepFailed('Campaign voucher', err),
      );
      const customerVouchers = await this.expireCustomerVouchers().catch(
        (err) => this.sweepFailed('Legacy customer voucher', err),
      );
      if (vouchers || customerVouchers) {
        this.logger.log(
          `Expired ${vouchers} campaign voucher(s) and ${customerVouchers} legacy voucher(s).`,
        );
      }
      return { vouchers, customerVouchers };
    } finally {
      this.running = false;
    }
  }

  private sweepFailed(name: string, err: unknown): number {
    this.logger.error(
      `${name} expiry sweep failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 0;
  }

  /**
   * Campaign-model vouchers. `updateMany` has no `take`, so each pass selects a
   * capped page of ids first and flips exactly those.
   */
  private async expireCampaignVouchers(): Promise<number> {
    let total = 0;
    for (let pass = 0; pass < MAX_BATCHES; pass++) {
      const now = new Date();
      const due = await this.prisma.voucher.findMany({
        where: {
          status: VoucherLifecycleStatus.ACTIVE,
          expiresAt: { not: null, lte: now },
        },
        select: { id: true },
        take: BATCH,
      });
      if (!due.length) break;
      const { count } = await this.prisma.voucher.updateMany({
        // Status is re-checked so a voucher locked or used since the read above
        // is left as it is.
        where: {
          id: { in: due.map((v) => v.id) },
          status: VoucherLifecycleStatus.ACTIVE,
        },
        data: { status: VoucherLifecycleStatus.EXPIRED },
      });
      total += count;
      if (due.length < BATCH) break;
    }
    return total;
  }

  /** The older voucher-definition wallet, whose live status is ISSUED. */
  private async expireCustomerVouchers(): Promise<number> {
    let total = 0;
    for (let pass = 0; pass < MAX_BATCHES; pass++) {
      const now = new Date();
      const due = await this.prisma.customerVoucher.findMany({
        where: {
          status: VoucherStatus.ISSUED,
          expiresAt: { not: null, lte: now },
        },
        select: { id: true },
        take: BATCH,
      });
      if (!due.length) break;
      const { count } = await this.prisma.customerVoucher.updateMany({
        where: {
          id: { in: due.map((v) => v.id) },
          status: VoucherStatus.ISSUED,
        },
        data: { status: VoucherStatus.EXPIRED },
      });
      total += count;
      if (due.length < BATCH) break;
    }
    return total;
  }
}

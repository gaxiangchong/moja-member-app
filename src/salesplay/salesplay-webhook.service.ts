import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { purchasePoints } from '../loyalty/member-tier';
import { LoyaltyService } from '../loyalty/loyalty.service';
import { AuditService } from '../audit/audit.service';
import { ShopCatalogService } from '../shop-catalog/shop-catalog.service';
import {
  ProductStockService,
  type StockLine,
} from '../orders/product-stock.service';
import {
  parseCreditNote,
  parseReceipt,
  type ParsedCreditNote,
  type ParsedReceipt,
} from './salesplay-receipt.parser';
import { receiptCountsAsSpend } from '../orders/member-spend';
import { phoneCandidates } from './salesplay-customer-match';
import { CampaignAutomationService } from '../rewards-workflow/campaign-automation.service';

export type RelinkReport = {
  dryRun: boolean;
  /** Unlinked in-store receipts looked at. */
  scanned: number;
  /** Receipts now matched to a member (would be, for a dry run). */
  linked: number;
  /** Points given for those receipts (1× estimate for a dry run). */
  pointsAwarded: number;
  /** Walk-in sales with no customer attached at the till — normal. */
  noCustomerOnReceipt: number;
  /** Receipts naming a customer we still cannot find. */
  stillUnmatched: number;
  /** The customer ids / phones behind those, most receipts first. */
  unmatchedExamples: { hint: string; receipts: number; lastReceipt: string }[];
};

type SalesplayWebhookBody = {
  type?: string;
  merchant_id?: string;
  created_at?: string;
  receipts?: unknown[];
  credit_notes?: unknown[];
  [key: string]: unknown;
};

/**
 * Handles inbound SalesPlay webhooks. In-store receipts (`receipts.*`) are
 * persisted as the POS sales channel (pos_receipts) and, for receipts matched
 * to a member, converted into loyalty points. Credit notes (`credit_notes.*`)
 * are persisted as in-store refunds.
 *
 * SalesPlay does not sign webhooks, so we authenticate via a shared secret in
 * the URL (`?token=`) compared against SALESPLAY_WEBHOOK_TOKEN.
 *
 * The receipt JSON shape is not publicly documented; parsing lives in
 * salesplay-receipt.parser.ts (defensive, capture-first) and the raw payload is
 * always stored so field mapping can be tightened from real events.
 */
@Injectable()
export class SalesplayWebhookService {
  private readonly logger = new Logger(SalesplayWebhookService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly loyalty: LoyaltyService,
    private readonly audit: AuditService,
    private readonly shopCatalog: ShopCatalogService,
    private readonly productStock: ProductStockService,
    private readonly campaignAutomation: CampaignAutomationService,
  ) {}

  verifyToken(token: string | undefined): void {
    const expected = this.config.get<string>('SALESPLAY_WEBHOOK_TOKEN')?.trim();
    if (!expected) {
      // Misconfiguration — refuse rather than accept unauthenticated callers.
      this.logger.error(
        'SALESPLAY_WEBHOOK_TOKEN is not set; rejecting webhook.',
      );
      throw new UnauthorizedException({
        code: 'SALESPLAY_WEBHOOK_UNCONFIGURED',
      });
    }
    if (!token || token !== expected) {
      throw new UnauthorizedException({ code: 'SALESPLAY_WEBHOOK_FORBIDDEN' });
    }
  }

  /**
   * Earn rate (points per unit of currency spent). Unified across channels:
   * `LOYALTY_POINTS_PER_RM` is the canonical env used by both in-store
   * (SalesPlay) and online (member-app shop). Legacy `SALESPLAY_POINTS_PER_UNIT`
   * is honored as a fallback so existing deployments keep working.
   */
  private pointsPerUnit(): number {
    const unified = Number(this.config.get<string>('LOYALTY_POINTS_PER_RM'));
    if (Number.isFinite(unified) && unified > 0) return unified;
    const legacy = Number(this.config.get<string>('SALESPLAY_POINTS_PER_UNIT'));
    return Number.isFinite(legacy) && legacy > 0 ? legacy : 1;
  }

  async handleWebhook(
    token: string | undefined,
    body: SalesplayWebhookBody,
  ): Promise<void> {
    this.verifyToken(token);

    const type = (body?.type ?? '').toString();
    this.logger.log(`SalesPlay webhook received: ${type || '(no type)'}`);

    if (type.startsWith('receipts')) {
      await this.touchSyncState('receipts');
      await this.processReceiptBatch(body.receipts);
      return;
    }

    if (type.startsWith('credit_note')) {
      await this.touchSyncState('credit_notes');
      await this.processCreditNoteBatch(body.credit_notes);
      return;
    }

    // customers.update / inventory_levels.update / etc. — not handled yet.
    this.logger.debug(
      `Ignoring SalesPlay event ${type}: ${JSON.stringify(body).slice(0, 800)}`,
    );
  }

  private async touchSyncState(resource: string): Promise<void> {
    try {
      await this.prisma.salesplaySyncState.upsert({
        where: { resource },
        create: { resource, lastWebhookAt: new Date() },
        update: { lastWebhookAt: new Date() },
      });
    } catch (err) {
      this.logger.warn(
        `Failed to record webhook time for ${resource}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async processReceiptBatch(receipts: unknown): Promise<void> {
    const list = Array.isArray(receipts) ? receipts : [];
    if (list.length === 0) {
      this.logger.warn('receipts event with no receipts array.');
      return;
    }
    for (const raw of list) {
      try {
        await this.ingestReceipt(raw, 'WEBHOOK');
      } catch (err) {
        this.logger.error(
          `Failed processing SalesPlay receipt: ${
            err instanceof Error ? err.message : String(err)
          } — ${JSON.stringify(raw).slice(0, 800)}`,
        );
      }
    }
  }

  private async processCreditNoteBatch(notes: unknown): Promise<void> {
    const list = Array.isArray(notes) ? notes : [];
    if (list.length === 0) {
      this.logger.warn('credit_notes event with no credit_notes array.');
      return;
    }
    for (const raw of list) {
      try {
        await this.ingestCreditNote(raw, 'WEBHOOK');
      } catch (err) {
        this.logger.error(
          `Failed processing SalesPlay credit note: ${
            err instanceof Error ? err.message : String(err)
          } — ${JSON.stringify(raw).slice(0, 800)}`,
        );
      }
    }
  }

  /**
   * Persists a receipt (idempotent by SalesPlay receipt id) and, for a newly
   * ingested receipt that belongs to a member and is not the settlement of one
   * of our online orders, awards loyalty points. Shared by the webhook and the
   * pull sync (source distinguishes them).
   *
   * Returns true when the receipt was newly ingested.
   */
  async ingestReceipt(
    raw: unknown,
    source: 'WEBHOOK' | 'PULL',
  ): Promise<boolean> {
    const parsed = parseReceipt(raw);
    if (!parsed) {
      this.logger.warn('SalesPlay receipt missing an id; skipping.');
      return false;
    }

    // Log the first real receipt shape so field mapping can be confirmed.
    this.logger.debug(`SalesPlay receipt payload: ${JSON.stringify(raw)}`);

    const existing = await this.prisma.posReceipt.findUnique({
      where: { salesplayReceiptId: parsed.salesplayReceiptId },
      select: { id: true },
    });
    if (existing) {
      this.logger.debug(
        `SalesPlay receipt ${parsed.salesplayReceiptId} already ingested; skipping.`,
      );
      return false;
    }

    const originOnlineOrderId = await this.matchOnlineOrder(parsed);
    const customerId = await this.matchCustomerId(parsed.customerHints);

    let receiptId: string;
    try {
      const created = await this.prisma.posReceipt.create({
        data: {
          salesplayReceiptId: parsed.salesplayReceiptId,
          receiptNumber: parsed.receiptNumber,
          shopId: parsed.shopId,
          terminal: parsed.terminal,
          businessDate: parsed.businessDate,
          soldAt: parsed.soldAt,
          grossCents: parsed.grossCents,
          discountCents: parsed.discountCents,
          taxCents: parsed.taxCents,
          netCents: parsed.netCents,
          paymentType: parsed.paymentType,
          customerId,
          originOnlineOrderId,
          source,
          rawPayload: raw as Prisma.InputJsonValue,
          lines: {
            create: parsed.lines.map((l) => ({
              productCode: l.productCode,
              name: l.name,
              qty: l.qty,
              unitPriceCents: l.unitPriceCents,
              lineTotalCents: l.lineTotalCents,
            })),
          },
        },
        select: { id: true },
      });
      receiptId = created.id;
    } catch (err) {
      // A concurrent delivery of the same receipt won the unique constraint —
      // treat as already ingested (the winner handles loyalty).
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        this.logger.debug(
          `SalesPlay receipt ${parsed.salesplayReceiptId} ingested concurrently; skipping.`,
        );
        return false;
      }
      throw err;
    }

    await this.audit.log({
      actorType: 'system',
      action: 'pos.receipt_ingested',
      entityType: 'pos_receipt',
      entityId: receiptId,
      metadata: {
        salesplayReceiptId: parsed.salesplayReceiptId,
        netCents: parsed.netCents,
        source,
        matchedCustomer: Boolean(customerId),
        originOnlineOrderId: originOnlineOrderId ?? undefined,
      },
    });

    await this.maybeAwardLoyalty(
      parsed,
      receiptId,
      customerId,
      originOnlineOrderId,
    );
    await this.recordInStoreSpend(parsed, customerId, originOnlineOrderId);
    this.afterMemberPurchase(parsed, customerId, originOnlineOrderId);
    await this.maybeDecrementStock(parsed, originOnlineOrderId);
    return true;
  }

  /**
   * An in-store sale adds to what the member has spent with us. Kept on the
   * same counter the online checkout writes to, so the customers list, its
   * Spent sort and filter, and the member panel all read one number instead of
   * an online-only one. Receipts are ingested once (this runs only after a
   * successful create), so the increment cannot be applied twice.
   */
  private async recordInStoreSpend(
    parsed: ParsedReceipt,
    customerId: string | null,
    originOnlineOrderId: string | null,
  ): Promise<void> {
    if (!customerId) return;
    if (!receiptCountsAsSpend(parsed, originOnlineOrderId)) return;
    if (parsed.netCents <= 0) return;
    await this.prisma.storedWallet.upsert({
      where: { customerId },
      create: { customerId, lifetimeSpentCents: parsed.netCents },
      update: { lifetimeSpentCents: { increment: parsed.netCents } },
    });
  }

  /**
   * An in-store sale linked to a member is a purchase: it earns the welcome
   * voucher if this is their first. Skips refunds/voids and the in-store
   * settlement of an online order (that order already counted). Never throws.
   */
  private afterMemberPurchase(
    parsed: ParsedReceipt,
    customerId: string | null,
    originOnlineOrderId: string | null,
  ): void {
    if (!customerId || originOnlineOrderId) return;
    if (
      parsed.isDeleted ||
      (parsed.receiptType && parsed.receiptType.toUpperCase() !== 'SALE') ||
      parsed.netCents <= 0
    ) {
      return;
    }
    void this.campaignAutomation
      .runFirstPurchaseTrigger(customerId)
      .catch((err) =>
        this.logger.error(
          `First-purchase (welcome) trigger failed for receipt ${parsed.salesplayReceiptId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        ),
      );
  }

  /**
   * Phase 3: an in-store sale consumes the same physical stock the shop sells
   * online, so it must come off today's `ProductStockDay` or the shop keeps
   * offering cakes the kitchen no longer has. Lines are matched to a catalog
   * product via `salesplayProductCode`/`salesplayVariantCodes`
   * (`ShopCatalogService.salesplayCodeIndex`); an unmapped SKU (not a
   * tracked cake, e.g. a drink or a manual line) is left alone.
   *
   * Skipped for a receipt that settles one of our own online orders — that
   * stock was already taken at checkout, so decrementing again would double
   * count it — and for anything that is not a completed sale (void/refund/
   * deleted), matching the loyalty-award guard above.
   */
  private async maybeDecrementStock(
    parsed: ParsedReceipt,
    originOnlineOrderId: string | null,
  ): Promise<void> {
    if (originOnlineOrderId) return;
    if (
      parsed.isDeleted ||
      (parsed.receiptType && parsed.receiptType.toUpperCase() !== 'SALE')
    ) {
      return;
    }

    const linesWithCode = parsed.lines.filter((l) => l.productCode?.trim());
    if (linesWithCode.length === 0) return;

    const lines = await this.stockLinesFor(linesWithCode);
    if (lines.length === 0) return;
    const businessDate = parsed.businessDate.toISOString().slice(0, 10);

    try {
      await this.productStock.decrementForPosSale(lines, businessDate);
      this.logger.log(
        `Decremented stock for SalesPlay receipt ${parsed.salesplayReceiptId}: ${describeStockLines(
          lines,
        )} on ${businessDate}.`,
      );
    } catch (err) {
      // Never let a stock-sync failure roll back the receipt itself — the
      // sale already happened at the till and must still be recorded.
      this.logger.error(
        `Stock decrement failed for SalesPlay receipt ${parsed.salesplayReceiptId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * Till lines as stock lines: each SalesPlay code is matched to its catalog
   * product and size (the code mapped to "6 inch" comes off the 6 inch count).
   * Unmapped codes are dropped; lines for the same size are summed.
   */
  private async stockLinesFor(
    tillLines: { productCode?: string | null; qty: number }[],
  ): Promise<StockLine[]> {
    const index = await this.shopCatalog.salesplayCodeIndex();
    const byKey = new Map<string, StockLine>();
    for (const line of tillLines) {
      const code = line.productCode?.trim();
      if (!code) continue;
      const match = index.get(code.toLowerCase());
      if (!match) continue;
      const variantLabel = match.variantLabel ?? '';
      const key = `${match.productId}|${variantLabel}`;
      const cur = byKey.get(key);
      if (cur) cur.qty += line.qty;
      else
        byKey.set(key, {
          productId: match.productId,
          variantLabel,
          qty: line.qty,
        });
    }
    return [...byKey.values()];
  }

  /**
   * A till sale refunded in full on the day it was made puts its cakes back
   * on today's count, so in-store-today ordering can offer them again. A
   * partial refund (the credit note cannot say which item) or a refund on a
   * later day leaves stock alone. Never throws.
   */
  private async maybeRestockForRefund(parsed: ParsedCreditNote): Promise<void> {
    if (!parsed.salesplayReceiptId) return;
    try {
      const receipt = await this.prisma.posReceipt.findUnique({
        where: { salesplayReceiptId: parsed.salesplayReceiptId },
        select: {
          netCents: true,
          businessDate: true,
          originOnlineOrderId: true,
          lines: { select: { productCode: true, qty: true } },
        },
      });
      if (!receipt || receipt.originOnlineOrderId) return;
      const saleDay = receipt.businessDate.toISOString().slice(0, 10);
      if (parsed.businessDate.toISOString().slice(0, 10) !== saleDay) return;
      if (parsed.amountCents < receipt.netCents) return;

      const lines = await this.stockLinesFor(receipt.lines);
      if (lines.length === 0) return;
      await this.productStock.restockForPosRefund(lines, saleDay);
      this.logger.log(
        `Restocked for refunded SalesPlay receipt ${parsed.salesplayReceiptId}: ${describeStockLines(
          lines,
        )} on ${saleDay}.`,
      );
    } catch (err) {
      this.logger.error(
        `Restock failed for SalesPlay credit note ${parsed.salesplayCreditNoteId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async maybeAwardLoyalty(
    parsed: ParsedReceipt,
    receiptId: string,
    customerId: string | null,
    originOnlineOrderId: string | null,
  ): Promise<number> {
    if (!customerId) return 0;
    // Never award the same receipt twice (a relink after a live award).
    const already = await this.prisma.loyaltyLedgerEntry.findFirst({
      where: { referenceType: 'pos_receipt', referenceId: receiptId },
      select: { id: true },
    });
    if (already) return 0;
    // Online orders already earn points at checkout; their in-store settlement
    // receipt must not double-award.
    if (originOnlineOrderId) {
      this.logger.debug(
        `Receipt ${parsed.salesplayReceiptId} is online order ${originOnlineOrderId}; not re-awarding points.`,
      );
      return 0;
    }
    // Only a SALE earns points — refund/void receipts and deleted receipts
    // must not; refunds arrive separately as credit notes.
    if (
      parsed.isDeleted ||
      (parsed.receiptType && parsed.receiptType.toUpperCase() !== 'SALE')
    ) {
      this.logger.debug(
        `Receipt ${parsed.salesplayReceiptId} is ${parsed.isDeleted ? 'deleted' : parsed.receiptType}; not awarding points.`,
      );
      return 0;
    }
    if (parsed.netCents <= 0) return 0;

    // Floor RM, then the tier multiplier (from lifetime earnings) — same formula
    // as online checkout.
    const balanceBefore = (await this.loyalty.getWalletSummary(customerId))
      .lifetimeEarnedPoints;
    const amountRm = Math.floor(parsed.netCents / 100);
    const earned = purchasePoints({
      amountRm,
      pointsPerRm: this.pointsPerUnit(),
      balanceBefore,
    });
    if (earned.points <= 0) return 0;

    await this.loyalty.appendLedgerEntry({
      customerId,
      deltaPoints: earned.points,
      reason: 'salesplay_purchase',
      referenceType: 'pos_receipt',
      // pos_receipt id is a UUID, matching the ledger's referenceId column type.
      referenceId: receiptId,
    });

    await this.audit.log({
      actorType: 'system',
      action: 'loyalty.salesplay_purchase',
      entityType: 'customer',
      entityId: customerId,
      metadata: {
        receiptId,
        salesplayReceiptId: parsed.salesplayReceiptId,
        netCents: parsed.netCents,
        points: earned.points,
        tier: earned.tier,
        multiplier: earned.multiplier,
      },
    });

    this.logger.log(
      `Awarded ${earned.points} pts (${earned.tier} ${earned.multiplier}×) to ${customerId} for SalesPlay receipt ${parsed.salesplayReceiptId}.`,
    );
    return earned.points;
  }

  /** Persists a credit note (idempotent). Returns true when newly ingested. */
  async ingestCreditNote(
    raw: unknown,
    source: 'WEBHOOK' | 'PULL',
  ): Promise<boolean> {
    const parsed = parseCreditNote(raw);
    if (!parsed) {
      this.logger.warn('SalesPlay credit note missing an id; skipping.');
      return false;
    }

    const existing = await this.prisma.posCreditNote.findUnique({
      where: { salesplayCreditNoteId: parsed.salesplayCreditNoteId },
      select: { id: true },
    });
    if (existing) return false;

    const customerId = await this.matchCustomerId(parsed.customerHints);

    try {
      await this.prisma.posCreditNote.create({
        data: {
          salesplayCreditNoteId: parsed.salesplayCreditNoteId,
          salesplayReceiptId: parsed.salesplayReceiptId,
          businessDate: parsed.businessDate,
          amountCents: parsed.amountCents,
          reason: parsed.reason,
          customerId,
          source,
          rawPayload: raw as Prisma.InputJsonValue,
        },
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        return false;
      }
      throw err;
    }

    this.logger.log(
      `Ingested SalesPlay credit note ${parsed.salesplayCreditNoteId} (RM ${(
        parsed.amountCents / 100
      ).toFixed(2)}).`,
    );
    await this.maybeRestockForRefund(parsed);
    return true;
  }

  /**
   * If this receipt is the in-store settlement of one of our online orders,
   * returns that order's id (so it is excluded from POS-channel revenue and
   * loyalty). Matched by the references we send in `online_orders`:
   * system_unique_id, then order id (UUID), then order number.
   */
  private async matchOnlineOrder(
    parsed: ParsedReceipt,
  ): Promise<string | null> {
    const { systemUniqueId, orderReferenceId, orderReferenceNumber } =
      parsed.onlineOrderRefs;

    if (systemUniqueId) {
      const byUnique = await this.prisma.customerOrder.findFirst({
        where: { salesplaySystemUniqueId: systemUniqueId },
        select: { id: true },
      });
      if (byUnique) return byUnique.id;
    }

    // order_reference_id is our CustomerOrder UUID.
    if (orderReferenceId && isUuid(orderReferenceId)) {
      const byId = await this.prisma.customerOrder.findUnique({
        where: { id: orderReferenceId },
        select: { id: true },
      });
      if (byId) return byId.id;
    }

    // order_reference_number is our sequential order number.
    const orderNumber = Number(orderReferenceNumber);
    if (Number.isInteger(orderNumber) && orderNumber > 0) {
      const byNumber = await this.prisma.customerOrder.findUnique({
        where: { orderNumber },
        select: { id: true },
      });
      if (byNumber) return byNumber.id;
    }

    return null;
  }

  /** Match the receipt's customer to a member by SalesPlay id, then by phone. */
  /**
   * Finds the member a receipt belongs to: by SalesPlay customer id first,
   * then by phone (any format the cashier typed, or our pushed customer_code).
   * A phone match teaches us the member's SalesPlay id, so later receipts that
   * carry only the id link too.
   */
  async matchCustomerId(
    hints: { salesplayCustomerId: string | null; phone: string | null },
    opts: { learn: boolean } = { learn: true },
  ): Promise<string | null> {
    if (hints.salesplayCustomerId) {
      const byId = await this.prisma.customer.findFirst({
        where: { salesplayCustomerId: hints.salesplayCustomerId },
        select: { id: true },
      });
      if (byId) return byId.id;
    }

    const region = this.config.get<string>('PHONE_DEFAULT_REGION') || 'MY';
    const candidates = [
      ...phoneCandidates(hints.phone, region),
      // Some SalesPlay accounts use the phone itself as the customer id/code.
      ...(hints.salesplayCustomerId &&
      hints.salesplayCustomerId.replace(/\D/g, '').length >= 9
        ? phoneCandidates(hints.salesplayCustomerId, region)
        : []),
    ];
    if (candidates.length === 0) return null;

    const byPhone = await this.prisma.customer.findFirst({
      where: { phoneE164: { in: candidates } },
      select: { id: true, salesplayCustomerId: true },
    });
    if (!byPhone) return null;

    if (
      opts.learn &&
      hints.salesplayCustomerId &&
      !byPhone.salesplayCustomerId
    ) {
      await this.prisma.customer
        .update({
          where: { id: byPhone.id },
          data: { salesplayCustomerId: hints.salesplayCustomerId },
        })
        .catch(() => undefined);
    }
    return byPhone.id;
  }

  /**
   * Links in-store receipts stored without a member — before the member's
   * SalesPlay id was known, or before matching understood their phone format —
   * and awards the purchase points they missed. `dryRun` only reports.
   *
   * Points use the same rule as a live receipt; the tier multiplier is the
   * member's tier today, not on the day of the sale.
   */
  async relinkUnmatchedReceipts(opts: {
    dryRun: boolean;
    sinceDays?: number;
  }): Promise<RelinkReport> {
    const since = opts.sinceDays
      ? new Date(Date.now() - opts.sinceDays * 86_400_000)
      : undefined;
    const report: RelinkReport = {
      dryRun: opts.dryRun,
      scanned: 0,
      linked: 0,
      pointsAwarded: 0,
      noCustomerOnReceipt: 0,
      stillUnmatched: 0,
      unmatchedExamples: [],
    };
    const unknown = new Map<
      string,
      { hint: string; receipts: number; lastReceipt: string }
    >();

    let cursor: string | undefined;
    for (;;) {
      const batch = await this.prisma.posReceipt.findMany({
        where: {
          customerId: null,
          originOnlineOrderId: null,
          ...(since ? { businessDate: { gte: since } } : {}),
        },
        orderBy: { id: 'asc' },
        take: 200,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
        select: {
          id: true,
          rawPayload: true,
          receiptNumber: true,
          salesplayReceiptId: true,
        },
      });
      if (batch.length === 0) break;
      cursor = batch[batch.length - 1].id;

      for (const r of batch) {
        report.scanned++;
        const parsed = parseReceipt(r.rawPayload);
        if (!parsed) continue;
        const hints = parsed.customerHints;
        if (!hints.salesplayCustomerId && !hints.phone) {
          report.noCustomerOnReceipt++;
          continue;
        }
        const customerId = await this.matchCustomerId(hints, {
          learn: !opts.dryRun,
        });
        if (!customerId) {
          report.stillUnmatched++;
          const key = [hints.salesplayCustomerId, hints.phone]
            .filter(Boolean)
            .join(' / ');
          const u = unknown.get(key) ?? {
            hint: key,
            receipts: 0,
            lastReceipt: '',
          };
          u.receipts++;
          u.lastReceipt = r.receiptNumber ?? r.salesplayReceiptId;
          unknown.set(key, u);
          continue;
        }
        report.linked++;
        if (opts.dryRun) {
          report.pointsAwarded += this.pointsFor(parsed);
          continue;
        }
        await this.prisma.posReceipt.update({
          where: { id: r.id },
          data: { customerId },
        });
        report.pointsAwarded += await this.maybeAwardLoyalty(
          parsed,
          r.id,
          customerId,
          null,
        );
        this.afterMemberPurchase(parsed, customerId, null);
      }
    }

    report.unmatchedExamples = [...unknown.values()]
      .sort((a, b) => b.receipts - a.receipts)
      .slice(0, 20);
    if (!opts.dryRun) {
      await this.audit.log({
        actorType: 'system',
        action: 'pos.receipts_relinked',
        entityType: 'pos_receipt',
        metadata: {
          scanned: report.scanned,
          linked: report.linked,
          pointsAwarded: report.pointsAwarded,
        },
      });
    }
    return report;
  }

  /** Base (1×) points a receipt would earn — used only for the preview total. */
  private pointsFor(parsed: ParsedReceipt): number {
    if (
      parsed.isDeleted ||
      (parsed.receiptType && parsed.receiptType.toUpperCase() !== 'SALE') ||
      parsed.netCents <= 0
    ) {
      return 0;
    }
    return Math.floor(Math.floor(parsed.netCents / 100) * this.pointsPerUnit());
  }
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}

/** "strawberry-shortcake 6 inch×2, brownie×1" for logs. */
function describeStockLines(lines: StockLine[]): string {
  return lines
    .map(
      (l) =>
        `${l.productId}${l.variantLabel ? ` ${l.variantLabel}` : ''}×${l.qty}`,
    )
    .join(', ');
}

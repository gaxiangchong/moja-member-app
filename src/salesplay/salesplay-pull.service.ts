import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { ReportingSettingsService } from '../admin/reporting-settings.service';
import { SalesplayService } from './salesplay.service';
import {
  SalesplayWebhookService,
  type RelinkReport,
} from './salesplay-webhook.service';

/** Resource key used for the receipts row in salesplay_sync_state. */
const RECEIPTS_RESOURCE = 'receipts';
const CREDIT_NOTES_RESOURCE = 'credit_notes';

/** Safety cap on pages for a backfill, so a bad cursor can never loop forever. */
const MAX_PAGES_PER_BACKFILL = 500;
/**
 * Page cap for a reconcile. The lookback is a few days, so one or two pages is
 * the norm; a run that wants more than this is a symptom, not a workload, and
 * the next run picks up anything genuinely missed.
 */
const MAX_PAGES_PER_RECONCILE = 20;
/**
 * Default gap between reconcile pulls.
 *
 * Daily, not hourly. Webhooks are the real-time path and the reconcile only
 * catches what they dropped, so polling it more often buys nothing and spends
 * the account's rate limit — SalesPlay wrote to us about exactly that.
 */
const DEFAULT_RECONCILE_INTERVAL_HOURS = 24;
/** Never reconcile more often than this, whatever the environment asks for. */
const MIN_RECONCILE_INTERVAL_HOURS = 1;
/** Malaysia has no DST, so a fixed offset is exact. */
const MYT_OFFSET_MS = 8 * 60 * 60 * 1000;

export type PullSummary = {
  resource: string;
  pagesFetched: number;
  itemsSeen: number;
  itemsIngested: number;
  stoppedReason:
    | 'exhausted'
    | 'page_cap'
    | 'not_configured'
    | 'fetch_error'
    | 'repeated_cursor';
};

export type PosSyncHealth = {
  configured: boolean;
  pullEnabled: boolean;
  reconcileEnabled: boolean;
  lastWebhookAt: string | null;
  lastPulledAt: string | null;
  receiptsToday: number;
  creditNotesToday: number;
  unmatchedReceiptsToday: number;
  onlineSettlementReceiptsToday: number;
  totalReceipts: number;
  /** Scheduler state, so the admin screen can show the cadence. */
  intervalHours: number;
  lookbackDays: number;
  /** Null when the scheduled reconcile is switched off. */
  nextPullDueAt: string | null;
  pullInProgress: boolean;
  /** The most recently received till receipt, however it arrived. */
  lastReceipt: {
    receiptNumber: string | null;
    netCents: number;
    /** When SalesPlay says it was sold, if known. */
    soldAt: string | null;
    /** When the member app received it. */
    receivedAt: string;
    source: string;
    /** Linked to a member (points awarded). */
    matchedMember: boolean;
  } | null;
};

/**
 * Pulls SalesPlay receipts / credit notes over the REST API to (a) backfill
 * history and (b) reconcile nightly so any webhook SalesPlay failed to deliver
 * is still captured. Webhooks remain the primary, real-time path; this is the
 * integrity net.
 *
 * All ingestion routes through {@link SalesplayWebhookService.ingestReceipt} /
 * `ingestCreditNote`, which are idempotent by SalesPlay id, so pull and webhook
 * can overlap freely without double-counting.
 *
 * Enabled independently of webhooks via `SALESPLAY_PULL_ENABLED` (backfill /
 * manual) and `SALESPLAY_RECONCILE_ENABLED` (the scheduled loop). Both default
 * off so nothing calls the SalesPlay API until deliberately switched on.
 */
@Injectable()
export class SalesplayPullService {
  private readonly logger = new Logger(SalesplayPullService.name);
  private running = false;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly salesplay: SalesplayService,
    private readonly webhook: SalesplayWebhookService,
    private readonly reportingSettings: ReportingSettingsService,
  ) {}

  /**
   * Scheduler tick.
   *
   * Polls every 5 minutes but only *acts* once `SALESPLAY_RECONCILE_INTERVAL_HOURS`
   * has elapsed since the last successful pull. The poll has to be finer than
   * the target interval: when both were hourly, a pull finishing at 10:00 was
   * not yet due at the 10:59 tick, so the next one ran at 11:59 and the real
   * cadence drifted to ~2 hours. At 5-minute granularity an hourly target
   * lands within ±5 minutes.
   *
   * Reading the due-time from `lastPulledAt` in the database (rather than an
   * in-process timer) means a redeploy does not reset the schedule.
   */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async reconcileTick(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    try {
      await this.runReconcileIfDue();
    } catch (err) {
      this.logger.error(
        `SalesPlay reconcile tick failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private flagOn(name: string): boolean {
    const v = this.config.get<string>(name);
    return ['1', 'true', 'on', 'yes'].includes(String(v ?? '').toLowerCase());
  }

  pullEnabled(): boolean {
    return this.flagOn('SALESPLAY_PULL_ENABLED');
  }

  reconcileEnabled(): boolean {
    return this.flagOn('SALESPLAY_RECONCILE_ENABLED');
  }

  /**
   * Target gap between reconcile pulls. Daily by default, and never less than
   * an hour: anything finer is a misreading of what this job is for, and it
   * was fine-grained polling that drew SalesPlay's rate-limit warning.
   */
  reconcileIntervalHours(): number {
    const raw = this.config.get<string>('SALESPLAY_RECONCILE_INTERVAL_HOURS');
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return DEFAULT_RECONCILE_INTERVAL_HOURS;
    if (n < MIN_RECONCILE_INTERVAL_HOURS) {
      this.logger.warn(
        `SALESPLAY_RECONCILE_INTERVAL_HOURS=${raw} is below the ${MIN_RECONCILE_INTERVAL_HOURS}h floor; using the floor.`,
      );
      return MIN_RECONCILE_INTERVAL_HOURS;
    }
    return n;
  }

  /** When the next scheduled pull becomes due, or null when not scheduled. */
  private nextDueAt(lastPulledAt: Date | null | undefined): Date | null {
    if (!this.reconcileEnabled()) return null;
    if (!lastPulledAt) return new Date();
    return new Date(
      lastPulledAt.getTime() + this.reconcileIntervalHours() * 60 * 60 * 1000,
    );
  }

  /** Reconcile pull: run only if enough time has passed since the last one. */
  private async runReconcileIfDue(): Promise<void> {
    if (!this.reconcileEnabled() || this.running) return;
    const state = await this.prisma.salesplaySyncState.findUnique({
      where: { resource: RECEIPTS_RESOURCE },
      select: { lastPulledAt: true },
    });
    const last = state?.lastPulledAt?.getTime() ?? 0;
    const dueMs = this.reconcileIntervalHours() * 60 * 60 * 1000;
    if (Date.now() - last < dueMs) return;
    this.logger.log('SalesPlay reconcile is due; pulling recent records.');
    await this.reconcile();
  }

  /**
   * Reconciliation pull: fetch recent records (a lookback window, not the full
   * cursor) and ingest any the webhooks missed. Cheap and idempotent.
   */
  async reconcile(): Promise<{
    receipts: PullSummary;
    creditNotes: PullSummary;
  }> {
    const lookbackDays = this.reconcileLookbackDays();
    const fromDate = salesplayFromDateTime(
      new Date(Date.now() - lookbackDays * 86_400_000),
    );
    const receipts = await this.pullReceipts({
      fromDate,
      persistCursor: false,
    });
    const creditNotes = await this.pullCreditNotes({ fromDate });
    return { receipts, creditNotes };
  }

  private reconcileLookbackDays(): number {
    const n = Number(
      this.config.get<string>('SALESPLAY_RECONCILE_LOOKBACK_DAYS'),
    );
    return Number.isFinite(n) && n > 0 ? n : 3;
  }

  /**
   * One-time historical backfill. Walks receipts (and credit notes) from the
   * sales reporting cutoff (`salesStartDate`) — or `SALESPLAY_BACKFILL_FROM` if
   * set — persisting the receipts cursor so it can resume.
   */
  async backfill(): Promise<{
    receipts: PullSummary;
    creditNotes: PullSummary;
  }> {
    const fromDate = this.backfillFromDate();
    this.logger.log(
      `SalesPlay backfill starting from ${fromDate ?? '(no cutoff — full history)'}.`,
    );
    const receipts = await this.pullReceipts({ fromDate, persistCursor: true });
    const creditNotes = await this.pullCreditNotes({ fromDate });
    return { receipts, creditNotes };
  }

  private backfillFromDate(): string | null {
    const override = this.config.get<string>('SALESPLAY_BACKFILL_FROM')?.trim();
    if (override) return `${override.slice(0, 10)} 00:00:00`;
    const cutoff = this.reportingSettings.getSalesStartDate();
    return cutoff ? salesplayFromDateTime(cutoff) : null;
  }

  private async pullReceipts(opts: {
    fromDate: string | null;
    persistCursor: boolean;
  }): Promise<PullSummary> {
    return this.pullResource(RECEIPTS_RESOURCE, opts, (raw) =>
      this.webhook.ingestReceipt(raw, 'PULL'),
    );
  }

  private async pullCreditNotes(opts: {
    fromDate: string | null;
  }): Promise<PullSummary> {
    // Credit notes are pulled from /credit_note_and_refund (per SalesPlay's
    // Postman collection). Set SALESPLAY_PULL_CREDIT_NOTES_ENABLED=false to
    // skip this resource if the endpoint misbehaves for an account.
    const flag = this.config
      .get<string>('SALESPLAY_PULL_CREDIT_NOTES_ENABLED')
      ?.trim()
      .toLowerCase();
    if (['0', 'false', 'off', 'no'].includes(flag ?? '')) {
      return {
        resource: CREDIT_NOTES_RESOURCE,
        pagesFetched: 0,
        itemsSeen: 0,
        itemsIngested: 0,
        stoppedReason: 'not_configured',
      };
    }
    return this.pullResource(
      CREDIT_NOTES_RESOURCE,
      { ...opts, persistCursor: false },
      (raw) => this.webhook.ingestCreditNote(raw, 'PULL'),
    );
  }

  /**
   * Generic paginated pull for one resource. `ingest` returns true when the
   * record was newly stored. Guarded so overlapping runs cannot stack.
   */
  private async pullResource(
    resource: string,
    opts: { fromDate: string | null; persistCursor: boolean },
    ingest: (raw: unknown) => Promise<boolean>,
  ): Promise<PullSummary> {
    const summary: PullSummary = {
      resource,
      pagesFetched: 0,
      itemsSeen: 0,
      itemsIngested: 0,
      stoppedReason: 'exhausted',
    };

    if (!this.salesplay.isConfigured()) {
      summary.stoppedReason = 'not_configured';
      return summary;
    }
    if (this.running) return summary;
    this.running = true;
    try {
      let cursor: string | null = opts.persistCursor
        ? await this.loadCursor(resource)
        : null;
      // A backfill walks history and needs room; a reconcile covers a few days.
      const maxPages = opts.persistCursor
        ? MAX_PAGES_PER_BACKFILL
        : MAX_PAGES_PER_RECONCILE;
      const seenCursors = new Set<string>();

      for (let page = 0; page < maxPages; page++) {
        const result =
          resource === CREDIT_NOTES_RESOURCE
            ? await this.salesplay.getCreditNotesPage({
                cursor,
                fromDate: opts.fromDate,
              })
            : await this.salesplay.getReceiptsPage({
                cursor,
                fromDate: opts.fromDate,
              });

        if (!result) {
          summary.stoppedReason = 'fetch_error';
          break;
        }
        summary.pagesFetched++;
        summary.itemsSeen += result.items.length;

        for (const raw of result.items) {
          try {
            if (await ingest(raw)) summary.itemsIngested++;
          } catch (err) {
            this.logger.error(
              `Pull ingest error (${resource}): ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
          }
        }

        cursor = result.nextCursor;
        if (opts.persistCursor) await this.saveCursor(resource, cursor);
        if (!cursor) break;
        // A cursor we have already followed means the server is handing back
        // the same page: stop rather than spend the rate limit on a loop.
        if (seenCursors.has(cursor)) {
          this.logger.warn(
            `SalesPlay ${resource} returned a repeated cursor; stopping this run.`,
          );
          summary.stoppedReason = 'repeated_cursor';
          break;
        }
        seenCursors.add(cursor);
        if (page === maxPages - 1) summary.stoppedReason = 'page_cap';
      }

      await this.markPulled(resource);
      this.logger.log(
        `SalesPlay pull ${resource}: ${summary.itemsIngested} new / ${summary.itemsSeen} seen across ${summary.pagesFetched} page(s) (${summary.stoppedReason}).`,
      );
      return summary;
    } finally {
      this.running = false;
    }
  }

  private async loadCursor(resource: string): Promise<string | null> {
    const row = await this.prisma.salesplaySyncState.findUnique({
      where: { resource },
      select: { cursor: true },
    });
    return row?.cursor ?? null;
  }

  private async saveCursor(
    resource: string,
    cursor: string | null,
  ): Promise<void> {
    await this.prisma.salesplaySyncState.upsert({
      where: { resource },
      create: { resource, cursor },
      update: { cursor },
    });
  }

  private async markPulled(resource: string): Promise<void> {
    await this.prisma.salesplaySyncState.upsert({
      where: { resource },
      create: { resource, lastPulledAt: new Date() },
      update: { lastPulledAt: new Date() },
    });
  }

  /** Link stored in-store receipts that have no member yet (see the webhook service). */
  relinkUnmatchedReceipts(dryRun: boolean): Promise<RelinkReport> {
    return this.webhook.relinkUnmatchedReceipts({ dryRun });
  }

  /** Data for the admin sync-health panel. */
  async getSyncHealth(): Promise<PosSyncHealth> {
    const [receiptState, todayStart] = [
      await this.prisma.salesplaySyncState.findUnique({
        where: { resource: RECEIPTS_RESOURCE },
        select: { lastWebhookAt: true, lastPulledAt: true },
      }),
      startOfTodayMyt(),
    ];

    const [
      receiptsToday,
      creditNotesToday,
      unmatchedReceiptsToday,
      onlineSettlementReceiptsToday,
      totalReceipts,
      lastReceipt,
    ] = await Promise.all([
      this.prisma.posReceipt.count({
        where: { businessDate: { gte: todayStart } },
      }),
      this.prisma.posCreditNote.count({
        where: { businessDate: { gte: todayStart } },
      }),
      this.prisma.posReceipt.count({
        where: {
          businessDate: { gte: todayStart },
          customerId: null,
          originOnlineOrderId: null,
        },
      }),
      this.prisma.posReceipt.count({
        where: {
          businessDate: { gte: todayStart },
          originOnlineOrderId: { not: null },
        },
      }),
      this.prisma.posReceipt.count(),
      this.prisma.posReceipt.findFirst({
        orderBy: { createdAt: 'desc' },
        select: {
          receiptNumber: true,
          salesplayReceiptId: true,
          netCents: true,
          soldAt: true,
          createdAt: true,
          source: true,
          customerId: true,
        },
      }),
    ]);

    return {
      configured: this.salesplay.isConfigured(),
      pullEnabled: this.pullEnabled(),
      reconcileEnabled: this.reconcileEnabled(),
      lastWebhookAt: receiptState?.lastWebhookAt?.toISOString() ?? null,
      lastPulledAt: receiptState?.lastPulledAt?.toISOString() ?? null,
      intervalHours: this.reconcileIntervalHours(),
      lookbackDays: this.reconcileLookbackDays(),
      nextPullDueAt:
        this.nextDueAt(receiptState?.lastPulledAt)?.toISOString() ?? null,
      pullInProgress: this.running,
      receiptsToday,
      creditNotesToday,
      unmatchedReceiptsToday,
      onlineSettlementReceiptsToday,
      totalReceipts,
      lastReceipt: lastReceipt
        ? {
            receiptNumber:
              lastReceipt.receiptNumber ?? lastReceipt.salesplayReceiptId,
            netCents: lastReceipt.netCents,
            soldAt: lastReceipt.soldAt?.toISOString() ?? null,
            receivedAt: lastReceipt.createdAt.toISOString(),
            source: lastReceipt.source,
            matchedMember: lastReceipt.customerId !== null,
          }
        : null,
    };
  }
}

/**
 * "YYYY-MM-DD 00:00:00" for a Date (UTC calendar day) — SalesPlay's
 * created_at_min filter requires the full `Y-m-d H:i:s` 24-hour format.
 */
function salesplayFromDateTime(d: Date): string {
  return `${d.toISOString().slice(0, 10)} 00:00:00`;
}

/** UTC-midnight Date for the current Asia/Kuala_Lumpur calendar day. */
/**
 * The instant the current Malaysian calendar day began, as a real UTC time.
 *
 * Shifting by +8h gives the MYT wall clock, from which the date is read; the
 * same 8 hours then has to come back off, because midnight in MYT is 16:00
 * UTC the day before. Leaving that out — as this did — put the boundary at
 * 08:00 MYT and made "today" start eight hours late.
 */
export function startOfTodayMyt(): Date {
  const shifted = new Date(Date.now() + MYT_OFFSET_MS);
  const midnightMyt = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
  );
  return new Date(midnightMyt - MYT_OFFSET_MS);
}

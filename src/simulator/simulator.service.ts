import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../notifications/email.service';
import { OrderNotificationService } from '../notifications/order-notification.service';
import { PushService } from '../notifications/push.service';
import { WhatsappMessagingService } from '../notifications/whatsapp-messaging.service';
import { OpsQueueService } from '../ops-queue/ops-queue.service';
import { SalesplayWebhookService } from '../salesplay/salesplay-webhook.service';
import { CampaignBuilderService } from '../rewards-workflow/campaign-builder.service';
import { PaymentsService } from '../payments/payments.service';
import { ORDER_STATUS, type OrderStatus } from '../orders/order-status';
import { CampaignTemplate, VoucherType } from '@prisma/client';

/** Tag written on every member the console creates, so reset knows its own. */
export const SIMULATOR_TAG = 'simulator';

/** Codes for the seeded fixtures, reused across runs so seeding is idempotent. */
const SEED = {
  /** Campaign codes are assigned by the builder, so fixtures go by name. */
  rewardCampaign: 'Simulator RM10 reward',
  giftCampaign: 'Simulator RM20 gift',
  rewardCatalog: 'SIM-RM10',
  voucherDefinition: 'SIM-RM5',
} as const;

export type SimulatorConfig = {
  demoPayments: boolean;
  otpMode: string;
  /** Present only in mock mode; the console fills the OTP box with it. */
  otpFixedCode: string | null;
  emailConfigured: boolean;
  pushConfigured: boolean;
  whatsappConfigured: boolean;
  staffAlert: { on: boolean; recipient: string | null; reason: string | null };
  /** True when the alert is built and shown in the feed but not really sent. */
  staffAlertCaptured: boolean;
  salesplayWebhookReady: boolean;
  warnings: string[];
};

/**
 * Everything the console needs that a browser cannot do for itself.
 *
 * The console drives the member's own journey over the real public API — the
 * same `/auth`, `/payments` and `/customers/me` calls the app makes — so what
 * it exercises is the product, not a copy of it. This service covers only the
 * rest: the shop's side of the counter (which is behind the ops key), the POS
 * webhook (behind its own token), fixtures that normally come from the admin
 * dashboard, and the bookkeeping that lets `reset` find what it created.
 */
@Injectable()
export class SimulatorService {
  private readonly logger = new Logger(SimulatorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly ops: OpsQueueService,
    private readonly salesplay: SalesplayWebhookService,
    private readonly campaigns: CampaignBuilderService,
    private readonly payments: PaymentsService,
    private readonly notifications: OrderNotificationService,
    private readonly email: EmailService,
    private readonly push: PushService,
    private readonly whatsapp: WhatsappMessagingService,
  ) {}

  /**
   * What the console shows in its header, so the operator knows up front which
   * flows will actually complete on this box.
   */
  describe(): SimulatorConfig {
    const otpMode = (
      this.config.get<string>('OTP_DELIVERY_MODE') ?? 'auto'
    ).trim();
    const fixed =
      this.config.get<string>('OTP_MOCK_FIXED_CODE')?.trim() || null;
    const demoPayments = this.payments.paymentsDemoModeEnabled();
    const salesplayWebhookReady = Boolean(
      this.config.get<string>('SALESPLAY_WEBHOOK_TOKEN')?.trim(),
    );

    const staffAlert = this.notifications.staffAlertStatus();

    const warnings: string[] = [];
    if (!demoPayments) {
      warnings.push(
        'PAYMENTS_DEMO_MODE is off — checkout will hand off to Xendit instead of completing here.',
      );
    }
    if (otpMode !== 'mock') {
      warnings.push(
        `OTP_DELIVERY_MODE is "${otpMode}" — set it to mock to sign members in without a real code.`,
      );
    }
    if (!salesplayWebhookReady) {
      warnings.push(
        'SALESPLAY_WEBHOOK_TOKEN is unset — in-store receipts cannot be simulated.',
      );
    }
    if (!this.email.isConfigured()) {
      warnings.push(
        'No Resend key: emails are listed in the feed as "not sent", with their full body.',
      );
    }
    if (!this.push.isConfigured()) {
      warnings.push(
        'No Firebase service account: pushes are listed in the feed as "not sent".',
      );
    }

    return {
      demoPayments,
      otpMode,
      otpFixedCode: otpMode === 'mock' ? fixed : null,
      emailConfigured: this.email.isConfigured(),
      pushConfigured: this.push.isConfigured(),
      whatsappConfigured: this.whatsapp.isConfigured(),
      staffAlert: staffAlert,
      staffAlertCaptured: !staffAlert.on && staffAlert.recipient !== null,
      salesplayWebhookReady,
      warnings,
    };
  }

  // --- Members ---------------------------------------------------------------

  /**
   * Marks a member the console just signed up, so `reset` can clear it later.
   * Signing up itself goes through the real OTP and PIN endpoints.
   */
  async claimMember(customerId: string, label: string | null): Promise<void> {
    const existing = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { tags: true },
    });
    if (!existing) throw new BadRequestException('No such member.');
    if (existing.tags.includes(SIMULATOR_TAG)) return;
    await this.prisma.customer.update({
      where: { id: customerId },
      data: {
        tags: { push: SIMULATOR_TAG },
        notes: label ? `Simulator member: ${label}` : undefined,
      },
    });
  }

  listMembers() {
    return this.prisma.customer.findMany({
      where: { tags: { has: SIMULATOR_TAG } },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        phoneE164: true,
        displayName: true,
        email: true,
        referralCode: true,
        memberTier: true,
        createdAt: true,
      },
    });
  }

  /**
   * Deletes every member the console created, and with them — by the schema's
   * own cascades — their orders, vouchers, wallets, devices and ledger rows.
   * Fixtures are left alone: they are shared, and seeding them again is free.
   */
  async reset(): Promise<{ deleted: number }> {
    const members = await this.prisma.customer.findMany({
      where: { tags: { has: SIMULATOR_TAG } },
      select: { id: true },
    });
    if (members.length === 0) return { deleted: 0 };
    const { count } = await this.prisma.customer.deleteMany({
      where: { id: { in: members.map((m) => m.id) } },
    });
    this.logger.log(`Simulator reset removed ${count} member(s).`);
    return { deleted: count };
  }

  // --- The shop's side of the counter -----------------------------------------

  /** The ops order queue, exactly as the kitchen screen sees it. */
  queue() {
    return this.ops.listOrders();
  }

  /**
   * Moves an order through the kitchen. This is the real ops service, so the
   * transition rules, the audit entry and the member's notification all fire.
   */
  async setOrderStatus(id: string, status: OrderStatus, reason?: string) {
    return this.ops.setOrderStatus(id, status, {
      reason,
      staffCode: 'SIMULATOR',
    });
  }

  /** Statuses the kitchen may move this order to right now. */
  static nextStatuses(): OrderStatus[] {
    return [
      ORDER_STATUS.PREPARING,
      ORDER_STATUS.READY,
      ORDER_STATUS.COMPLETED,
      ORDER_STATUS.CANCELLED,
    ];
  }

  // --- The POS -----------------------------------------------------------------

  /**
   * Posts a SalesPlay receipt for a walk-in purchase, which is how in-store
   * spending earns points. Uses the webhook's configured token, so the browser
   * never holds it.
   */
  async inStoreReceipt(input: {
    phoneE164: string;
    amountRm: number;
    receiptId?: string;
  }): Promise<{ receiptId: string }> {
    const token = this.config.get<string>('SALESPLAY_WEBHOOK_TOKEN')?.trim();
    if (!token) {
      throw new BadRequestException(
        'SALESPLAY_WEBHOOK_TOKEN is unset, so an in-store receipt cannot be posted.',
      );
    }
    const receiptId =
      input.receiptId?.trim() ||
      `SIM-${Date.now().toString(36).toUpperCase()}-POS`;
    await this.salesplay.handleWebhook(token, {
      type: 'receipts.create',
      receipts: [
        {
          receipt_id: receiptId,
          receipt_type: 'SALE',
          total_money: input.amountRm,
          created_at: new Date().toISOString(),
          customer_mobile: input.phoneE164,
        },
      ],
    });
    return { receiptId };
  }

  // --- Fixtures normally created in the admin dashboard -------------------------

  /**
   * Makes sure the reward fixtures the console offers exist: a points reward
   * (RM10 for 100 points), a checkout voucher definition (RM5 for 50 points)
   * and a campaign staff can gift from. Safe to call repeatedly.
   */
  async seedRewards(): Promise<{
    rewardCatalogId: string;
    voucherDefinitionId: string;
    giftCampaignId: string;
    created: string[];
  }> {
    const created: string[] = [];

    const rewardCampaignId = await this.ensureCampaign(
      SEED.rewardCampaign,
      10,
      'POINTS_REDEEM',
      created,
    );
    const giftCampaignId = await this.ensureCampaign(
      SEED.giftCampaign,
      20,
      'MANUAL',
      created,
    );

    let reward = await this.prisma.rewardCatalog.findFirst({
      where: { code: SEED.rewardCatalog },
      select: { id: true },
    });
    if (!reward) {
      reward = await this.prisma.rewardCatalog.create({
        data: {
          code: SEED.rewardCatalog,
          name: 'RM10 off (simulator)',
          description: 'Seeded by the simulator console.',
          rewardType: 'DISCOUNT_VOUCHER',
          pointsCost: 100,
          voucherCampaignId: rewardCampaignId,
          visibleInRewardsWallet: true,
          isActive: true,
        },
        select: { id: true },
      });
      created.push('reward catalog item (RM10 for 100 points)');
    }

    let definition = await this.prisma.voucherDefinition.findFirst({
      where: { code: SEED.voucherDefinition },
      select: { id: true },
    });
    if (!definition) {
      definition = await this.prisma.voucherDefinition.create({
        data: {
          code: SEED.voucherDefinition,
          title: 'RM5 off (simulator)',
          pointsCost: 50,
          rebateValueSen: 500,
          showInRewardsCatalog: true,
        },
        select: { id: true },
      });
      created.push('checkout voucher definition (RM5 for 50 points)');
    }

    return {
      rewardCatalogId: reward.id,
      voucherDefinitionId: definition.id,
      giftCampaignId,
      created,
    };
  }

  /**
   * Finds the seeded campaign by name, or builds it. The builder assigns the
   * campaign code itself, so the name is what identifies a fixture across
   * runs — it is only ever a simulator row, so a name match is enough.
   */
  private async ensureCampaign(
    name: string,
    discountRm: number,
    trigger: 'POINTS_REDEEM' | 'MANUAL',
    created: string[],
  ): Promise<string> {
    const existing = await this.prisma.voucherCampaign.findFirst({
      where: { name },
      select: { id: true },
    });
    if (existing) return existing.id;
    const campaign = await this.campaigns.createFromTemplate({
      template: CampaignTemplate.CUSTOM,
      name,
      description: 'Seeded by the simulator console.',
      voucherType: VoucherType.FIXED_AMOUNT,
      discountAmountRM: discountRm,
      trigger: { type: trigger },
      startsAt: new Date(Date.now() - 86_400_000).toISOString(),
      voucherValidDays: 30,
      ...(trigger === 'POINTS_REDEEM' ? { pointsCost: discountRm * 10 } : {}),
    });
    created.push(`voucher campaign "${name}"`);
    return campaign.id;
  }

  /**
   * Gifts a voucher straight to a member, the way support does from the admin
   * dashboard — the other half of "gift rewards", alongside the member
   * spending their own points.
   */
  async giftVoucher(customerId: string, campaignId: string) {
    return this.campaigns.issueVoucherToCustomer(
      customerId,
      campaignId,
      null,
      'Simulator gift',
    );
  }

  /**
   * The two kinds of points reward, kept apart.
   *
   * `/customers/me/rewards` merges them into one list for the app, which is
   * right for a member — both cost points and both end as a code — but the
   * console has to offer each its own button, because they are redeemed by
   * different calls: a reward-catalog item through `redeem-reward`, which puts
   * a voucher in the wallet now, and a voucher definition at checkout, through
   * the order's `rewardDefinitionId`.
   */
  async rewardFixtures() {
    const [pointsRewards, checkoutRewards] = await Promise.all([
      this.prisma.rewardCatalog.findMany({
        where: { isActive: true },
        orderBy: { pointsCost: 'asc' },
        select: { id: true, code: true, name: true, pointsCost: true },
      }),
      this.prisma.voucherDefinition.findMany({
        where: { showInRewardsCatalog: true },
        orderBy: { pointsCost: 'asc' },
        select: {
          id: true,
          code: true,
          title: true,
          pointsCost: true,
          rebateValueSen: true,
        },
      }),
    ]);
    return { pointsRewards, checkoutRewards };
  }

  /**
   * Gift codes are imported by an admin and redeemed by a member, and credit
   * the member's stored wallet rather than issuing a voucher. `amountSen` is
   * what `redeemGiftVoucherCode` adds to the balance.
   */
  async createGiftCode(amountSen: number): Promise<{
    code: string;
    amountSen: number;
  }> {
    const code = `SIMGIFT${Date.now().toString(36).toUpperCase().slice(-6)}`;
    await this.prisma.giftVoucherCode.create({
      data: { code, amount: amountSen, campaignCode: SEED.giftCampaign },
    });
    return { code, amountSen };
  }
}

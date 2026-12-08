import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CustomerStatus, Prisma } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { LoyaltyService } from '../loyalty/loyalty.service';
import { memberRewardsCatalogWhere } from '../rewards/member-rewards-catalog.util';
import {
  formatKitchenPickupCode,
  KITCHEN_PICKUP_CODE_MAX,
  KITCHEN_PICKUP_CODE_MIN,
} from './kitchen-pickup-code.util';
import { loadDefinitionDiscountMap } from '../rewards/voucher-definition-discount.util';
import { WalletService } from '../wallet/wallet.service';
import {
  DeliveryDetailsError,
  addressInLocalArea,
  deliverySummaryLines,
  shippingFeeFor,
  shippingSummaryLines,
  validateDeliveryDetails,
  validateShippingDetails,
} from '../orders/delivery';
import { localOnlyProductIds } from '../orders/delivery-class';
import { DeliverySettingsService } from '../orders/delivery-settings.service';
import { EarlyOrderDiscountService } from '../orders/early-order-discount.service';
import {
  EARLY_ORDER_CATEGORY,
  earlyOrderDiscountCents,
} from '../orders/early-order-discount';
import { SalesplayService } from '../salesplay/salesplay.service';
import { SalesplayLiveSyncService } from '../salesplay/salesplay-live-sync.service';
import { ShopCatalogService } from '../shop-catalog/shop-catalog.service';
import { OrderNotificationService } from '../notifications/order-notification.service';
import {
  birthdayVoucherBlock,
  isBirthdayCampaign,
  type BirthdayMember,
} from '../rewards-workflow/birthday-voucher.rule';
import { NO_BIRTHDAY_GATE } from '../rewards-workflow/birthday-gate';
import { BirthdayGateService } from '../rewards-workflow/birthday-gate.service';
import { CampaignAutomationService } from '../rewards-workflow/campaign-automation.service';
import type { SubmitMemberOrderDto } from './dto/submit-member-order.dto';
import { purchasePoints, tierForPoints } from '../loyalty/member-tier';
import { visibleOrdersWhere } from '../orders/member-orders-settings';
import { MemberOrdersSettingsService } from '../orders/member-orders-settings.service';
import { InStoreService } from '../orders/in-store.service';
import { PickupRulesService } from '../orders/pickup-rules.service';
import {
  parseBusinessDate,
  ProductStockService,
  type StockLine,
  orderStockDay,
  todayBusinessDate,
} from '../orders/product-stock.service';
import {
  isMemberCancellable,
  NON_REVENUE_ORDER_STATUSES,
  ORDER_STATUS,
} from '../orders/order-status';

/**
 * Product-interest tags stored in Customer.tags[] for targeted marketing.
 * A member tagged with both 'bento' and 'cake' is effectively "both" — there
 * is no separate value; the combination is the array containing both. These
 * plug into the existing segmentation tag filters (tags && / tags @>).
 */
export const INTEREST_TAGS = ['bento', 'cake'] as const;
export type InterestTag = (typeof INTEREST_TAGS)[number];

/** Maps an originating app/source to its product-interest tag. */
export function interestTagForSource(
  source: string | null | undefined,
): InterestTag | null {
  switch (source?.trim().toLowerCase()) {
    case 'bento':
      return 'bento';
    case 'cake':
    case 'client':
      return 'cake';
    default:
      return null;
  }
}

function fulfillmentSummaryLinesFromJson(
  raw: Prisma.JsonValue | null,
): string[] {
  if (raw == null) return [];
  if (Array.isArray(raw)) {
    return raw.filter((x): x is string => typeof x === 'string');
  }
  return [];
}

/**
 * Collapse a new-model voucher lifecycle status into the simple status string
 * the member app's voucher tabs understand (ACTIVE / USED / VOID).
 * A LOCKED voucher (held by an in-progress checkout) is shown as ACTIVE.
 */
function mapNewVoucherStatus(status: string): string {
  switch (status) {
    case 'LOCKED':
      return 'ACTIVE';
    default:
      return status;
  }
}

/**
 * True when a voucher is past its expiry date and so can never be used again.
 * Nothing sweeps the `status` column to EXPIRED, so a voucher that has run
 * out is still stored as ACTIVE / ISSUED / LOCKED: the date is what decides.
 *
 * The member app does not list expired vouchers at all, so these are dropped
 * from the wallet payload. A voucher the member already spent is kept whatever
 * its date says, otherwise clearing out the expired ones would also wipe their
 * redemption history from the "Used" tab.
 */
function isExpiredVoucher(v: {
  status: string;
  expiresAt: Date | null;
}): boolean {
  const status = String(v.status || '').toUpperCase();
  if (status === 'EXPIRED') return true;
  if (status === 'USED' || status === 'REDEEMED') return false;
  return !!v.expiresAt && v.expiresAt.getTime() <= Date.now();
}

type CampaignDiscountShape = {
  rebateValueSen: number | null;
  minSpendSen: number | null;
  percentageOff: number | null;
};

/**
 * Derive the member-facing discount fields from a voucher campaign so the
 * client can render and price both fixed-amount and percentage vouchers.
 */
function campaignVoucherDiscount(
  campaign: {
    voucherType: string;
    fixedAmountOff: number | null;
    deliveryDiscountAmount: number | null;
    percentageOff: number | null;
    minSpend: number | null;
  } | null,
): CampaignDiscountShape {
  if (!campaign) {
    return { rebateValueSen: null, minSpendSen: null, percentageOff: null };
  }
  const minSpendSen = campaign.minSpend ?? null;
  switch (campaign.voucherType) {
    case 'FIXED_AMOUNT':
      return {
        rebateValueSen: campaign.fixedAmountOff ?? null,
        minSpendSen,
        percentageOff: null,
      };
    case 'DELIVERY_DISCOUNT':
      return {
        rebateValueSen: campaign.deliveryDiscountAmount ?? null,
        minSpendSen,
        percentageOff: null,
      };
    case 'PERCENTAGE':
      return {
        rebateValueSen: null,
        minSpendSen,
        percentageOff: campaign.percentageOff ?? null,
      };
    default:
      return { rebateValueSen: null, minSpendSen, percentageOff: null };
  }
}

@Injectable()
export class CustomersService {
  private readonly logger = new Logger(CustomersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly loyalty: LoyaltyService,
    private readonly wallet: WalletService,
    private readonly salesplay: SalesplayService,
    private readonly salesplayLiveSync: SalesplayLiveSyncService,
    private readonly shopCatalog: ShopCatalogService,
    private readonly config: ConfigService,
    private readonly campaignAutomation: CampaignAutomationService,
    private readonly productStock: ProductStockService,
    private readonly pickupRules: PickupRulesService,
    private readonly inStore: InStoreService,
    private readonly orderNotices: OrderNotificationService,
    private readonly memberOrdersSettings: MemberOrdersSettingsService,
    private readonly deliverySettings: DeliverySettingsService,
    private readonly earlyOrderDiscount: EarlyOrderDiscountService,
    private readonly birthdayGate: BirthdayGateService,
  ) {}

  /** What the birthday voucher rule needs about a member. */
  private async birthdayMemberFacts(
    customerId: string,
  ): Promise<BirthdayMember> {
    const row = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { birthday: true, createdAt: true },
    });
    return {
      birthday: row?.birthday ?? null,
      memberSince: row?.createdAt ?? null,
    };
  }

  /**
   * Earn rate (points per unit of currency spent). Unified across channels —
   * both in-store (SalesPlay webhook) and online (member-app shop) read this.
   * Legacy `SALESPLAY_POINTS_PER_UNIT` is honored as a fallback so existing
   * deployments keep working without an env change.
   */
  private loyaltyPointsPerCurrencyUnit(): number {
    const unified = Number(this.config.get<string>('LOYALTY_POINTS_PER_RM'));
    if (Number.isFinite(unified) && unified > 0) return unified;
    const legacy = Number(this.config.get<string>('SALESPLAY_POINTS_PER_UNIT'));
    return Number.isFinite(legacy) && legacy > 0 ? legacy : 1;
  }

  /**
   * Loyalty points awarded to a referrer when a member they referred completes
   * their **first paid order**. Configured via `REFERRAL_REWARD_POINTS`.
   * Default 0 = referral rewards disabled (referrals are still tracked).
   */
  private referralRewardPoints(): number {
    const raw = Number(this.config.get<string>('REFERRAL_REWARD_POINTS'));
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
  }

  /**
   * Loyalty points gifted to a member during their birthday month. Configured
   * via `BIRTHDAY_REWARD_POINTS`. Default 0 = disabled. Granted at most once per
   * calendar year, and only while the current month matches the member's
   * birthday month.
   */
  private birthdayRewardPoints(): number {
    const raw = Number(this.config.get<string>('BIRTHDAY_REWARD_POINTS'));
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
  }

  /**
   * Lazily grants the birthday points gift. Safe to call on any member touch
   * (profile load / update): it only credits when the current month is the
   * member's birthday month and they have not already received this year's
   * gift. No scheduler required.
   */
  private async maybeGrantBirthdayReward(customerId: string): Promise<void> {
    const rewardPoints = this.birthdayRewardPoints();
    if (rewardPoints <= 0) return;

    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { id: true, birthday: true },
    });
    if (!customer?.birthday) return;

    const now = new Date();
    const currentMonth = now.getUTCMonth();
    const currentYear = now.getUTCFullYear();
    if (customer.birthday.getUTCMonth() !== currentMonth) return;

    // The year lives in referenceType: ledger referenceId is a UUID column.
    const yearRef = `birthday_${currentYear}`;
    try {
      const already = await this.prisma.loyaltyLedgerEntry.findFirst({
        where: {
          customerId,
          reason: 'birthday_reward',
          referenceType: yearRef,
        },
        select: { id: true },
      });
      if (already) return;

      const result = await this.loyalty.appendLedgerEntry({
        customerId,
        deltaPoints: rewardPoints,
        reason: 'birthday_reward',
        referenceType: yearRef,
      });
      this.logger.log(
        `Awarded ${rewardPoints} birthday points to member ${customerId} ` +
          `for ${currentYear} (balanceAfter=${result.balanceAfter}).`,
      );
    } catch (err) {
      // A birthday gift must never break profile load/update.
      this.logger.error(
        `Birthday reward grant failed for member ${customerId}`,
        err as Error,
      );
    }
  }

  async findByIdOrThrow(id: string) {
    const customer = await this.prisma.customer.findUnique({
      where: { id },
    });
    if (!customer) {
      throw new NotFoundException({
        code: 'CUSTOMER_NOT_FOUND',
        message: 'Member not found',
      });
    }
    return customer;
  }

  async findByPhoneE164(phoneE164: string) {
    return this.prisma.customer.findUnique({ where: { phoneE164 } });
  }

  private async generateUniqueReferralCode(): Promise<string> {
    for (let i = 0; i < 12; i += 1) {
      const code = randomBytes(4).toString('hex').toUpperCase();
      const clash = await this.prisma.customer.findUnique({
        where: { referralCode: code },
        select: { id: true },
      });
      if (!clash) return code;
    }
    throw new Error('REFERRAL_CODE_GENERATION_FAILED');
  }

  private async nextKitchenPickupCodeCandidate(): Promise<string> {
    const rows = await this.prisma.$queryRaw<{ max_code: string | null }[]>`
      SELECT MAX(CAST(kitchen_pickup_code AS INTEGER))::text AS max_code
      FROM customers
      WHERE kitchen_pickup_code ~ '^[0-9]{6}$'
    `;
    const maxRaw = rows[0]?.max_code;
    const next = maxRaw
      ? Number.parseInt(maxRaw, 10) + 1
      : KITCHEN_PICKUP_CODE_MIN;
    if (!Number.isFinite(next) || next > KITCHEN_PICKUP_CODE_MAX) {
      throw new Error('KITCHEN_PICKUP_CODE_EXHAUSTED');
    }
    return formatKitchenPickupCode(next);
  }

  /** Assigns a persistent unique 6-digit kitchen pickup code (idempotent). */
  async ensureKitchenPickupCode(customerId: string): Promise<string> {
    const existing = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { kitchenPickupCode: true },
    });
    if (existing?.kitchenPickupCode) return existing.kitchenPickupCode;

    for (let attempt = 0; attempt < 12; attempt += 1) {
      const candidate = await this.nextKitchenPickupCodeCandidate();
      try {
        const updated = await this.prisma.customer.updateMany({
          where: { id: customerId, kitchenPickupCode: null },
          data: { kitchenPickupCode: candidate },
        });
        if (updated.count === 1) return candidate;

        const after = await this.prisma.customer.findUnique({
          where: { id: customerId },
          select: { kitchenPickupCode: true },
        });
        if (after?.kitchenPickupCode) return after.kitchenPickupCode;
      } catch (err) {
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002'
        ) {
          continue;
        }
        throw err;
      }
    }
    throw new Error('KITCHEN_PICKUP_CODE_GENERATION_FAILED');
  }

  private async resolveReferrerId(
    code: string | null | undefined,
  ): Promise<string | null> {
    const normalized = String(code ?? '')
      .trim()
      .toUpperCase();
    if (!normalized) return null;
    const ref = await this.prisma.customer.findFirst({
      where: { referralCode: { equals: normalized, mode: 'insensitive' } },
      select: { id: true },
    });
    return ref?.id ?? null;
  }

  /**
   * Creates a draft member keyed by normalized phone (first successful OTP verify).
   * Optional `referralCode` attributes signup to an existing member (first signup only).
   */
  async ensureCustomerForPhone(
    phoneE164: string,
    opts?: {
      referralCode?: string | null;
      email?: string | null;
      /** Originating app ('bento' | 'cake'); seeds the interest tag at signup. */
      source?: string | null;
      /** The caller pushes to SalesPlay itself once it has saved the name. */
      skipSalesplaySync?: boolean;
    },
  ) {
    const normalizedEmail = opts?.email?.trim().toLowerCase() || null;
    const initialInterestTag = interestTagForSource(opts?.source);
    const existing = await this.findByPhoneE164(phoneE164);
    if (existing) {
      await this.loyalty.ensureWallet(existing.id);
      await this.wallet.ensureWallet(existing.id);

      // Backfill whatever this member is missing, then always return. An
      // earlier version returned early from each branch and fell through to
      // `customer.create` when a member was already complete — which threw a
      // duplicate-phone error. That is exactly the shape of a counter-created
      // member activating in the app, so it broke that whole flow.
      const patch: Prisma.CustomerUpdateInput = {};
      if (normalizedEmail && !existing.email) patch.email = normalizedEmail;
      if (!existing.referralCode) {
        patch.referralCode = await this.generateUniqueReferralCode();
      }
      if (Object.keys(patch).length > 0) {
        await this.prisma.customer.update({
          where: { id: existing.id },
          data: patch,
        });
      }
      if (!existing.kitchenPickupCode) {
        await this.ensureKitchenPickupCode(existing.id);
      }
      return this.findByIdOrThrow(existing.id);
    }

    let referredById: string | null = null;
    if (opts?.referralCode) {
      referredById = await this.resolveReferrerId(opts.referralCode);
    }

    const referralCode = await this.generateUniqueReferralCode();

    const customer = await this.prisma.customer.create({
      data: {
        phoneE164,
        status: CustomerStatus.DRAFT,
        ...(normalizedEmail ? { email: normalizedEmail } : {}),
        ...(initialInterestTag ? { tags: [initialInterestTag] } : {}),
        referralCode,
        referredByCustomerId: referredById,
        memberTier: 'silver',
      },
    });
    await this.loyalty.ensureWallet(customer.id);
    await this.wallet.ensureWallet(customer.id);
    await this.ensureKitchenPickupCode(customer.id);
    if (!opts?.skipSalesplaySync) this.syncToSalesplay(customer);
    return customer;
  }

  /**
   * Admin-initiated walk-in signup: creates an ACTIVE member from just a
   * phone number (email stays empty until the customer fills it in
   * themselves later). Unlike `ensureCustomerForPhone`, this rejects rather
   * than silently patching if the phone is already registered — creating a
   * new member should always be a deliberate, explicit action.
   */
  async createWalkInCustomer(
    phoneE164: string,
    opts?: {
      displayName?: string | null;
      signupSource?: string;
      /** For members that already exist in SalesPlay (e.g. imported from it). */
      skipSalesplaySync?: boolean;
    },
  ) {
    const existing = await this.findByPhoneE164(phoneE164);
    if (existing) {
      throw new ConflictException({
        code: 'CUSTOMER_PHONE_EXISTS',
        message: 'A member with this phone number already exists.',
      });
    }

    const referralCode = await this.generateUniqueReferralCode();
    const displayName = opts?.displayName?.trim() || null;

    const customer = await this.prisma.customer.create({
      data: {
        phoneE164,
        status: CustomerStatus.ACTIVE,
        signupSource: opts?.signupSource ?? 'admin_manual',
        ...(displayName ? { displayName } : {}),
        referralCode,
      },
    });
    await this.loyalty.ensureWallet(customer.id);
    await this.wallet.ensureWallet(customer.id);
    await this.ensureKitchenPickupCode(customer.id);
    if (!opts?.skipSalesplaySync) this.syncToSalesplay(customer);
    return customer;
  }

  /**
   * Adds a product-interest tag to a member (idempotent). Called when a member
   * signs up from an app or completes a purchase, so the tag set reflects which
   * product lines they care about — a member with both 'bento' and 'cake' is
   * "both". Best-effort: never throws, since callers fire it from payment
   * webhooks where a tag write must not roll back a successful purchase.
   */
  async addInterestTag(customerId: string, tag: InterestTag): Promise<void> {
    try {
      const customer = await this.prisma.customer.findUnique({
        where: { id: customerId },
        select: { tags: true },
      });
      if (!customer || customer.tags.includes(tag)) return;
      await this.prisma.customer.update({
        where: { id: customerId },
        data: { tags: { set: Array.from(new Set([...customer.tags, tag])) } },
      });
    } catch (err) {
      this.logger.error(
        `addInterestTag(${tag}) failed for member ${customerId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * Pushes the member to SalesPlay and waits for the answer, for staff who need
   * to know the member is in the till before ringing up the sale.
   */
  async pushToSalesplayNow(
    customerId: string,
  ): Promise<'synced' | 'failed' | 'not_configured'> {
    if (!this.salesplay.isConfigured()) return 'not_configured';
    const customer = await this.findByIdOrThrow(customerId);
    const { ok, customerId: salesplayCustomerId } =
      await this.salesplay.pushCustomer({
        id: customer.id,
        displayName: customer.displayName,
        phoneE164: customer.phoneE164,
        email: customer.email,
        code: customer.referralCode,
        memberTier: customer.memberTier,
      });
    if (!ok) {
      // Staff are told it failed; keep retrying in the background as well.
      this.salesplayLiveSync.enqueueMemberPush(customer.id);
      return 'failed';
    }
    if (salesplayCustomerId) {
      await this.prisma.customer.update({
        where: { id: customer.id },
        data: { salesplayCustomerId },
      });
    }
    return 'synced';
  }

  /**
   * Fire-and-forget SalesPlay upsert that also stores the returned customer id.
   * A failed push is handed to the live-sync retry queue, so a SalesPlay
   * outage at sign-up does not leave the member missing from the till.
   */
  private syncToSalesplay(customer: {
    id: string;
    displayName: string | null;
    phoneE164: string;
    email: string | null;
    referralCode: string | null;
    memberTier: string;
  }): void {
    if (!this.salesplay.isConfigured()) return;
    void this.salesplay
      .pushCustomer({
        id: customer.id,
        displayName: customer.displayName,
        phoneE164: customer.phoneE164,
        email: customer.email,
        code: customer.referralCode,
        memberTier: customer.memberTier,
      })
      .then(async ({ ok, customerId: salesplayCustomerId }) => {
        if (!ok) {
          this.salesplayLiveSync.enqueueMemberPush(customer.id);
          return;
        }
        if (salesplayCustomerId) {
          await this.prisma.customer.update({
            where: { id: customer.id },
            data: { salesplayCustomerId },
          });
        }
      })
      .catch(() => this.salesplayLiveSync.enqueueMemberPush(customer.id));
  }

  async getProfileBundle(customerId: string) {
    const customer = await this.findByIdOrThrow(customerId);
    const loyalty = await this.loyalty.getWalletSummary(customerId);
    const storedWallet = await this.wallet.getSummary(customerId);
    const [referralCount, favorites] = await Promise.all([
      this.prisma.customer.count({
        where: { referredByCustomerId: customerId },
      }),
      this.prisma.$queryRaw<
        { product_id: string; name: string; total_qty: bigint }[]
      >`
        SELECT l.product_id AS product_id, MAX(l.name) AS name, SUM(l.qty)::bigint AS total_qty
        FROM customer_order_lines l
        INNER JOIN customer_orders o ON o.id = l.order_id
        WHERE o.customer_id = ${customerId}::uuid
        GROUP BY l.product_id
        ORDER BY total_qty DESC
        LIMIT 5
      `,
    ]);

    let referralCode = customer.referralCode;
    if (!referralCode) {
      referralCode = await this.generateUniqueReferralCode();
      await this.prisma.customer.update({
        where: { id: customerId },
        data: { referralCode },
      });
    }

    const kitchenPickupId = await this.ensureKitchenPickupCode(customerId);

    // Birthday gift is evaluated lazily on profile access (and after a birthday
    // update, since updateMe returns this bundle). Idempotent and month-gated.
    await this.maybeGrantBirthdayReward(customerId);
    const loyaltyAfter = await this.loyalty.getWalletSummary(customerId);

    const memberTier = tierForPoints(loyaltyAfter.lifetimeEarnedPoints);
    if (customer.memberTier !== memberTier) {
      await this.prisma.customer.update({
        where: { id: customerId },
        data: { memberTier },
      });
    }

    return {
      id: customer.id,
      phoneE164: customer.phoneE164,
      kitchenPickupId,
      status: customer.status,
      displayName: customer.displayName,
      email: customer.email,
      birthday: customer.birthday,
      gender: customer.gender,
      address: customer.address,
      preferredStore: customer.preferredStore,
      signupSource: customer.signupSource,
      memberTier,
      marketingConsent: customer.marketingConsent,
      lastLoginAt: customer.lastLoginAt,
      referralCode,
      referralCount,
      favoriteProducts: favorites.map((r) => ({
        productId: r.product_id,
        name: r.name,
        totalQty: Number(r.total_qty),
      })),
      loyalty: {
        pointsBalance: loyaltyAfter.pointsBalance,
        walletId: loyaltyAfter.walletId || null,
      },
      storedWallet,
      createdAt: customer.createdAt,
      updatedAt: customer.updatedAt,
    };
  }

  async touchLastLogin(customerId: string): Promise<void> {
    await this.prisma.customer.update({
      where: { id: customerId },
      data: { lastLoginAt: new Date() },
    });
  }

  async updateMe(
    customerId: string,
    dto: {
      displayName?: string;
      email?: string;
      birthday?: string;
      gender?: string;
      address?: string;
      preferredStore?: string;
      marketingConsent?: boolean;
    },
  ) {
    const updated = await this.prisma.customer.update({
      where: { id: customerId },
      data: {
        displayName: dto.displayName ?? undefined,
        email: dto.email ?? undefined,
        birthday:
          dto.birthday !== undefined
            ? dto.birthday
              ? new Date(dto.birthday)
              : null
            : undefined,
        gender: dto.gender ?? undefined,
        address: dto.address ?? undefined,
        preferredStore: dto.preferredStore ?? undefined,
        marketingConsent: dto.marketingConsent ?? undefined,
      },
    });
    this.syncToSalesplay(updated);
    if (dto.birthday) {
      // A birthday inside the window earns its voucher straight away rather
      // than at tomorrow's sweep. Best-effort: never fail a profile save.
      void this.campaignAutomation
        .onBirthdayChanged(updated.id)
        .catch((err) =>
          this.logger.error(
            `Birthday campaign trigger failed for ${updated.id}: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
    }
    return this.getProfileBundle(updated.id);
  }

  async getMeRewards(customerId: string) {
    const [
      wallet,
      vouchers,
      rewardCatalog,
      newVouchers,
      newRewards,
      redeemedOrders,
      redeemedRewards,
    ] = await this.prisma.$transaction([
      this.prisma.loyaltyWallet.findUnique({
        where: { customerId },
      }),
      this.prisma.customerVoucher.findMany({
        where: { customerId, status: 'ISSUED' },
        include: {
          definition: {
            select: {
              id: true,
              code: true,
              title: true,
              description: true,
              pointsCost: true,
            },
          },
        },
        orderBy: { issuedAt: 'desc' },
      }),
      this.prisma.voucherDefinition.findMany({
        where: memberRewardsCatalogWhere(),
        select: {
          id: true,
          code: true,
          title: true,
          description: true,
          pointsCost: true,
          isActive: true,
          imageUrl: true,
          rewardCategory: true,
        },
        orderBy: [{ rewardSortOrder: 'asc' }, { createdAt: 'desc' }],
      }),
      // New campaign model: vouchers issued to this member's wallet.
      this.prisma.voucher.findMany({
        where: { customerId, visibleInWallet: true },
        include: { voucherCampaign: true },
        orderBy: { createdAt: 'desc' },
      }),
      // New campaign model: points-catalog rewards (linked to a campaign).
      this.prisma.rewardCatalog.findMany({
        where: {
          isActive: true,
          visibleInRewardsWallet: true,
          voucherCampaignId: { not: null },
        },
        include: { voucherCampaign: true },
        orderBy: [{ createdAt: 'desc' }],
      }),
      // Rewards redeemed at checkout: newest first.
      this.prisma.customerOrder.findMany({
        where: { customerId, rewardPointsSpent: { gt: 0 } },
        orderBy: { placedAt: 'desc' },
        take: 50,
        select: {
          id: true,
          orderNumber: true,
          placedAt: true,
          status: true,
          rewardId: true,
          rewardTitle: true,
          rewardPointsSpent: true,
          rewardPointsRefundedAt: true,
        },
      }),
      // Rewards redeemed straight from the points catalog.
      this.prisma.userReward.findMany({
        where: { customerId, status: 'REDEEMED' },
        orderBy: { redeemedAt: 'desc' },
        take: 50,
        include: {
          rewardCatalog: { select: { name: true, pointsCost: true } },
          voucher: {
            select: { code: true, status: true, expiresAt: true },
          },
        },
      }),
    ]);

    const definitionIds = [
      ...vouchers.map((v) => v.definition.id),
      ...rewardCatalog.map((r) => r.id),
    ];
    const discountMap = await loadDefinitionDiscountMap(
      this.prisma,
      definitionIds,
    );
    const withDiscount = (definitionId: string) => {
      const m = discountMap.get(definitionId);
      return {
        rebateValueSen: m?.rebateValueSen ?? null,
        minSpendSen: m?.minSpendSen ?? null,
        percentageOff: null as number | null,
      };
    };

    // Birthday vouchers are judged on the member's birthday today and on how
    // long the account has existed (the same rules checkout applies), so the
    // wallet can say why one isn't usable yet.
    const hasBirthdayVoucher = newVouchers.some((v) =>
      isBirthdayCampaign(v.voucherCampaign),
    );
    const birthdayMember: BirthdayMember = hasBirthdayVoucher
      ? await this.birthdayMemberFacts(customerId)
      : { birthday: null, memberSince: null };
    const birthdayGate = hasBirthdayVoucher
      ? await this.birthdayGate.getSettings()
      : NO_BIRTHDAY_GATE;

    const redemptions = [
      ...redeemedOrders.map((o) => ({
        id: o.id,
        rewardId: o.rewardId,
        title: o.rewardTitle ?? 'Reward',
        pointsSpent: o.rewardPointsSpent,
        redeemedAt: o.placedAt.toISOString(),
        orderNumber: o.orderNumber,
        code: null as string | null,
        voucherStatus: null as 'active' | 'used' | 'expired' | null,
        // returned: cancelled / refunded / never paid, so the points came back.
        status: o.rewardPointsRefundedAt
          ? ('returned' as const)
          : o.status === ORDER_STATUS.PENDING_PAYMENT
            ? ('pending' as const)
            : ('redeemed' as const),
      })),
      ...redeemedRewards.map((u) => ({
        id: u.id,
        rewardId: u.rewardCatalogId,
        title: u.rewardCatalog.name,
        pointsSpent: u.rewardCatalog.pointsCost,
        redeemedAt: (u.redeemedAt ?? u.createdAt).toISOString(),
        orderNumber: null as number | null,
        // A redemption undone at the counter has its points back.
        status:
          u.voucher?.status === 'VOID'
            ? ('returned' as const)
            : ('redeemed' as const),
        // The code generated for this redemption, and whether it is still usable.
        code: u.voucher?.code ?? null,
        voucherStatus: u.voucher
          ? u.voucher.status === 'USED'
            ? ('used' as const)
            : u.voucher.status === 'EXPIRED' ||
                (u.voucher.expiresAt &&
                  u.voucher.expiresAt.getTime() <= Date.now())
              ? ('expired' as const)
              : ('active' as const)
          : null,
      })),
    ].sort((a, b) => b.redeemedAt.localeCompare(a.redeemedAt));

    return {
      wallet: {
        pointsBalance: wallet?.pointsCached ?? 0,
        // What the tier is judged on: everything ever earned.
        lifetimePoints: wallet?.lifetimeEarnedPoints ?? 0,
      },
      redemptions,
      vouchers: [
        // Expired vouchers are left out entirely: the member app has no place
        // for them, and one still listed reads as usable.
        ...vouchers
          .filter((v) => !isExpiredVoucher(v))
          .map((v) => ({
            id: v.id,
            status: v.status as string,
            issuedAt: v.issuedAt,
            expiresAt: v.expiresAt,
            definition: {
              ...v.definition,
              ...withDiscount(v.definition.id),
            },
          })),
        ...newVouchers
          .filter((v) => !isExpiredVoucher(v))
          // A birthday voucher only exists for the member while their birthday
          // is in the window, so it is not listed outside it. It is not lost: it
          // comes back when the window opens, and checkout enforces the same rule.
          .filter(
            (v) =>
              !(
                v.status === 'ACTIVE' &&
                birthdayVoucherBlock(
                  v.voucherCampaign,
                  birthdayMember,
                  birthdayGate,
                )
              ),
          )
          .map((v) => {
            const d = campaignVoucherDiscount(v.voucherCampaign);
            let description = v.voucherCampaign?.description ?? null;
            // Surface a "usable from" note for birthday (and other future-dated)
            // vouchers so the member understands why they can't redeem it yet.
            const validFrom = (v.metadata as { validFrom?: string } | null)
              ?.validFrom;
            if (validFrom) {
              const from = new Date(validFrom);
              if (
                !Number.isNaN(from.getTime()) &&
                from.getTime() > Date.now()
              ) {
                const fromLabel = from.toISOString().slice(0, 10);
                description = `Usable from ${fromLabel}.${description ? ' ' + description : ''}`;
              }
            }
            return {
              id: v.id,
              status: mapNewVoucherStatus(v.status),
              issuedAt: v.createdAt,
              expiresAt: v.expiresAt,
              definition: {
                id: v.id,
                code: v.code,
                title: v.name,
                description,
                pointsCost: null as number | null,
                rebateValueSen: d.rebateValueSen,
                minSpendSen: d.minSpendSen,
                percentageOff: d.percentageOff,
                // So the app can tell a cash / percentage voucher from a delivery or
                // wallet-credit one, and only state a value for the former.
                voucherType: v.voucherCampaign?.voucherType ?? null,
              },
            };
          }),
      ],
      rewards: [
        // Voucher-definition rewards: redeeming spends the points and puts the
        // voucher in the wallet, whose code is pasted at checkout.
        // (`redeemVia` tells the app which way a reward works.)
        ...rewardCatalog.map((r) => ({
          ...r,
          ...withDiscount(r.id),
          redeemVia: 'code' as const,
        })),
        // Only surface new rewards that resolve to a fixed cash discount so
        // every listed reward is redeemable at checkout.
        ...newRewards
          .filter((r) => r.voucherCampaign?.voucherType === 'FIXED_AMOUNT')
          .map((r) => ({
            id: r.id,
            code: r.code,
            title: r.name,
            description: r.description,
            pointsCost: r.pointsCost,
            isActive: r.isActive,
            imageUrl: null as string | null,
            rewardCategory: null as string | null,
            rebateValueSen: r.voucherCampaign?.fixedAmountOff ?? null,
            minSpendSen: r.voucherCampaign?.minSpend ?? null,
            percentageOff: null as number | null,
            // Redeeming spends the points and generates a code to paste at checkout.
            redeemVia: 'code' as const,
          })),
      ],
    };
  }

  /**
   * Member-facing loyalty points history. Returns most recent ledger entries
   * (capped at 100) and, for entries tied to a customer order, resolves the
   * public order number so the UI can render "Order #1234" instead of an
   * opaque UUID. Pure read; safe for the member token guard.
   */
  async getMyLoyaltyHistory(
    customerId: string,
    rawLimit?: number,
  ): Promise<{
    pointsBalance: number;
    lifetimePoints: number;
    entries: Array<{
      id: string;
      deltaPoints: number;
      balanceAfter: number;
      reason: string;
      referenceType: string | null;
      referenceId: string | null;
      orderNumber: number | null;
      createdAt: string;
    }>;
  }> {
    const limit =
      Number.isInteger(rawLimit) && rawLimit && rawLimit > 0
        ? Math.min(rawLimit, 100)
        : 25;

    const [wallet, entries] = await Promise.all([
      this.prisma.loyaltyWallet.findUnique({ where: { customerId } }),
      this.prisma.loyaltyLedgerEntry.findMany({
        where: { customerId },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
    ]);

    const orderRefIds = entries
      .filter(
        (e) => e.referenceType === 'customer_order' && e.referenceId != null,
      )
      .map((e) => e.referenceId as string);

    const orders = orderRefIds.length
      ? await this.prisma.customerOrder.findMany({
          where: { id: { in: orderRefIds }, customerId },
          select: { id: true, orderNumber: true },
        })
      : [];
    const orderById = new Map(orders.map((o) => [o.id, o.orderNumber]));

    return {
      pointsBalance: wallet?.pointsCached ?? 0,
      lifetimePoints: wallet?.lifetimeEarnedPoints ?? 0,
      entries: entries.map((e) => ({
        id: e.id,
        deltaPoints: e.deltaPoints,
        balanceAfter: e.balanceAfter,
        reason: e.reason,
        referenceType: e.referenceType,
        referenceId: e.referenceId,
        orderNumber:
          e.referenceType === 'customer_order' && e.referenceId
            ? (orderById.get(e.referenceId) ?? null)
            : null,
        createdAt: e.createdAt.toISOString(),
      })),
    };
  }

  async getMeWallet(customerId: string) {
    const [summary, entries] = await Promise.all([
      this.wallet.getSummary(customerId),
      this.wallet.listLedger(customerId, 100),
    ]);
    return {
      summary,
      transactions: entries,
    };
  }

  async listMemberOrders(customerId: string, limit = 40) {
    const take = Math.min(Math.max(limit, 1), 100);
    // Open orders always; finished ones only for the number of days the admin
    // has set. Older orders are hidden from the member, never deleted.
    const { historyDays } = await this.memberOrdersSettings.getSettings();
    const rows = await this.prisma.customerOrder.findMany({
      where: visibleOrdersWhere(customerId, historyDays),
      orderBy: { placedAt: 'desc' },
      take,
      include: { lines: { orderBy: { id: 'asc' } } },
    });
    return {
      historyDays,
      orders: rows.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        placedAt: o.placedAt.toISOString(),
        preparingAt: o.preparingAt?.toISOString() ?? null,
        readyAt: o.readyAt?.toISOString() ?? null,
        completedAt: o.completedAt?.toISOString() ?? null,
        cancelledAt: o.cancelledAt?.toISOString() ?? null,
        cancelReason: o.cancelReason,
        fulfilmentType: o.fulfilmentType,
        scheduledDate: o.scheduledDate?.toISOString().slice(0, 10) ?? null,
        scheduledSlot: o.scheduledSlot,
        deliveryFeeCents: o.deliveryFeeCents,
        deliveryMethod: o.deliveryMethod ?? 'LOCAL',
        delivery:
          o.fulfilmentType === 'DELIVERY' && o.deliveryAddress
            ? {
                address: o.deliveryAddress,
                contactName: o.deliveryContactName,
                contactPhone: o.deliveryContactPhone,
                arrangement: o.deliveryArrangement,
              }
            : null,
        totalCents: o.totalCents,
        status: o.status,
        /** Member may still call it off — the kitchen has not started. */
        cancellable: isMemberCancellable(o.status),
        fulfillmentSummary: fulfillmentSummaryLinesFromJson(
          o.fulfillmentSummary,
        ),
        lines: o.lines.map((l) => ({
          id: l.id,
          productId: l.productId,
          name: l.name,
          variantLabel: l.variantLabel,
          unitPriceCents: l.unitPriceCents,
          qty: l.qty,
          imageUrl: l.imageUrl,
        })),
      })),
    };
  }

  /**
   * Member cancels their own order before the kitchen starts on it. Anything
   * later goes through support, so a half-decorated cake is never thrown away
   * by a tap. Releases the day's reserved stock; the refund is handled
   * separately by an admin (Phase 1 refund work).
   */
  async cancelMyOrder(customerId: string, orderId: string) {
    const order = await this.prisma.customerOrder.findFirst({
      where: { id: orderId, customerId },
      select: {
        id: true,
        status: true,
        fulfilmentType: true,
        scheduledDate: true,
        placedAt: true,
        lines: { select: { productId: true, variantLabel: true, qty: true } },
      },
    });
    if (!order) {
      throw new NotFoundException({
        code: 'ORDER_NOT_FOUND',
        message: 'Order not found',
      });
    }
    if (!isMemberCancellable(order.status)) {
      throw new BadRequestException({
        code: 'ORDER_NOT_CANCELLABLE',
        message:
          'We have already started preparing this order. Please contact us for help.',
      });
    }

    // Status flip and purchase-point clawback commit together. If the points
    // this order earned have already been spent, nothing is cancelled and the
    // credits stay spent — otherwise paying with credits, earning points,
    // spending them, and cancelling returns the money and keeps the discount.
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.customerOrder.updateMany({
        where: { id: orderId, status: order.status },
        data: {
          status: ORDER_STATUS.CANCELLED,
          cancelledAt: new Date(),
          cancelReason: 'Cancelled by member',
        },
      });
      if (updated.count === 0) {
        throw new BadRequestException({
          code: 'ORDER_NOT_CANCELLABLE',
          message: 'This order has just moved on. Please contact us for help.',
        });
      }
      await this.loyalty.clawbackOrderPurchasePoints(orderId, tx);
    });

    await this.productStock
      .releaseForOrderLines(order.lines, orderStockDay(order))
      .catch((err) =>
        this.logger.error(
          `Stock release failed for cancelled order ${orderId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        ),
      );

    // An order paid with credits gets them straight back; card payments are
    // refunded by staff.
    const creditsReturnedCents = await this.wallet
      .refundOrderCredits(orderId, 'Order cancelled by you')
      .catch((err) => {
        this.logger.error(
          `Credit refund failed for cancelled order ${orderId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return 0;
      });

    // Points spent on a reward for this order go back too.
    const pointsReturned = await this.loyalty
      .refundRewardForOrder(orderId)
      .catch((err) => {
        this.logger.error(
          `Reward points refund failed for cancelled order ${orderId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return 0;
      });

    void this.orderNotices.notify(orderId, 'cancelled');

    return {
      id: orderId,
      status: ORDER_STATUS.CANCELLED,
      creditsReturnedCents,
      pointsReturned,
    };
  }

  /**
   * Cancels an order that never got paid and gives its reserved stock back —
   * used when a checkout fails after the order row was created. Does nothing
   * if the order has already been paid.
   */
  async abandonPendingOrder(orderId: string, reason: string): Promise<void> {
    const order = await this.prisma.customerOrder.findUnique({
      where: { id: orderId },
      select: {
        fulfilmentType: true,
        scheduledDate: true,
        placedAt: true,
        lines: { select: { productId: true, variantLabel: true, qty: true } },
      },
    });
    if (!order) return;
    const cancelled = await this.prisma.customerOrder.updateMany({
      where: { id: orderId, status: ORDER_STATUS.PENDING_PAYMENT },
      data: {
        status: ORDER_STATUS.CANCELLED,
        cancelledAt: new Date(),
        cancelReason: reason.slice(0, 200),
      },
    });
    if (cancelled.count === 0) return;
    await this.productStock.releaseForOrderLines(
      order.lines,
      orderStockDay(order),
    );
    // A reward taken for an order that never happened goes back.
    await this.loyalty.refundRewardForOrder(orderId);
  }

  /** The flat parcel fee for this order: zero unless it is shipped. */
  async shippingFeeCentsFor(
    dto: SubmitMemberOrderDto,
    goodsCents: number,
  ): Promise<number> {
    if (
      dto.fulfilmentType !== 'DELIVERY' ||
      dto.deliveryMethod !== 'SHIPPING'
    ) {
      return 0;
    }
    return shippingFeeFor(
      await this.deliverySettings.getSettings(),
      goodsCents,
    );
  }

  /**
   * The early-order discount for this order (sen), on top of
   * `otherDiscountCents` from a voucher or reward. Categories come from the
   * catalog, not the app; checkout extras are not catalog products and never
   * count. A parcel has no collection day, so it never qualifies.
   */
  async earlyOrderDiscountCentsFor(
    dto: SubmitMemberOrderDto,
    otherDiscountCents: number,
  ): Promise<number> {
    const settings = await this.earlyOrderDiscount.getSettings();
    const fulfilmentType = dto.fulfilmentType ?? 'PICKUP';
    const parcel =
      fulfilmentType === 'DELIVERY' && dto.deliveryMethod === 'SHIPPING';
    if (!settings.enabled || parcel || fulfilmentType === 'IN_STORE') return 0;
    const ids = [...new Set(dto.lines.map((l) => l.productId))];
    const cakes = new Set(
      (
        await this.prisma.shopProduct.findMany({
          where: { id: { in: ids }, category: EARLY_ORDER_CATEGORY },
          select: { id: true },
        })
      ).map((p) => p.id),
    );
    return earlyOrderDiscountCents({
      settings,
      lines: dto.lines.map((l) => ({
        amountCents: l.unitPriceCents * l.qty,
        isWholeCake: cakes.has(l.productId),
      })),
      scheduledDate: dto.scheduledDate,
      today: todayBusinessDate(),
      otherDiscountCents,
    });
  }

  private validateMemberOrderTotals(
    dto: SubmitMemberOrderDto,
    shippingFeeCents: number,
  ) {
    const computed = dto.lines.reduce(
      (acc, l) => acc + l.unitPriceCents * l.qty,
      0,
    );
    const discountCents = Math.max(0, Math.floor(dto.discountCents ?? 0));
    const expectedTotal =
      Math.max(0, computed - discountCents) + shippingFeeCents;
    if (expectedTotal !== dto.totalCents) {
      throw new BadRequestException({
        code: 'ORDER_TOTAL_MISMATCH',
        message:
          'Order total does not match line items and discount calculation.',
      });
    }
  }

  /**
   * A parcel can only carry nationwide products, and only while shipping is on.
   * Checked on the server so a stale cart or a hand-built request cannot post a cake.
   */
  private async assertCanShip(dto: SubmitMemberOrderDto): Promise<void> {
    if (!(await this.deliverySettings.getSettings()).shippingEnabled) {
      throw new BadRequestException({
        code: 'SHIPPING_UNAVAILABLE',
        message:
          "Nationwide shipping isn't available right now. Please choose pickup.",
      });
    }
    const ids = [...new Set(dto.lines.map((l) => l.productId))];
    const rows = await this.prisma.shopProduct.findMany({
      where: { id: { in: ids } },
      select: { id: true, shippable: true, name: true },
    });
    const localOnly = localOnlyProductIds(
      dto.lines,
      new Map(rows.map((r) => [r.id, r.shippable])),
    );
    if (localOnly.length > 0) {
      const names = localOnly.map(
        (id) => rows.find((r) => r.id === id)?.name ?? id,
      );
      throw new BadRequestException({
        code: 'SHIPPING_NOT_ALLOWED',
        message: `${names.join(', ')} can't be shipped. Choose pickup or local delivery, or check out nationwide items on their own.`,
      });
    }
  }

  /** The distinct product categories in an order, read from the catalog. */
  private async orderLineCategories(
    lines: SubmitMemberOrderDto['lines'],
  ): Promise<string[]> {
    const ids = [...new Set(lines.map((l) => l.productId))];
    const rows = await this.prisma.shopProduct.findMany({
      where: { id: { in: ids } },
      select: { category: true },
    });
    return [...new Set(rows.map((r) => r.category).filter(Boolean))];
  }

  /**
   * Creates a shop order awaiting payment (Xendit). Does not credit lifetime spend until finalized.
   */
  async createPendingMemberOrder(
    customerId: string,
    dto: SubmitMemberOrderDto,
  ) {
    const fulfilmentType = dto.fulfilmentType ?? 'PICKUP';
    const shipping =
      fulfilmentType === 'DELIVERY' && dto.deliveryMethod === 'SHIPPING';
    const goodsCents = Math.max(
      0,
      dto.lines.reduce((acc, l) => acc + l.unitPriceCents * l.qty, 0) -
        Math.max(0, Math.floor(dto.discountCents ?? 0)),
    );
    const shippingFeeCents = await this.shippingFeeCentsFor(dto, goodsCents);
    this.validateMemberOrderTotals(dto, shippingFeeCents);

    if (shipping) await this.assertCanShip(dto);

    // Delivery needs an address, someone to contact and a choice of who books
    // the courier — checked here, on the server, whatever the app sent.
    let delivery: ReturnType<typeof validateDeliveryDetails> | null = null;
    if (fulfilmentType === 'DELIVERY') {
      const deliveryRules = await this.deliverySettings.getSettings();
      if (!deliveryRules.enabled) {
        throw new BadRequestException({
          code: 'DELIVERY_UNAVAILABLE',
          message:
            "Delivery isn't available right now. Please choose self pickup.",
        });
      }
      try {
        delivery = shipping
          ? validateShippingDetails(dto.delivery)
          : validateDeliveryDetails(dto.delivery);
      } catch (err) {
        if (err instanceof DeliveryDetailsError) {
          throw new BadRequestException({
            code: 'DELIVERY_DETAILS_INVALID',
            message: err.message,
          });
        }
        throw err;
      }
      // A courier only goes nearby; a parcel can go anywhere.
      if (
        !shipping &&
        !addressInLocalArea(
          delivery.address,
          deliveryRules.localDeliveryPostcodes,
        )
      ) {
        throw new BadRequestException({
          code: 'DELIVERY_OUT_OF_AREA',
          message: `Local delivery only covers postcodes starting ${deliveryRules.localDeliveryPostcodes.join(', ')}. Choose self pickup, or ship cookies nationwide.`,
        });
      }
      // Staff and the member see the same lines everywhere; build them here.
      dto.fulfillmentSummary = shipping
        ? shippingSummaryLines(delivery)
        : deliverySummaryLines(
            delivery,
            dto.scheduledDate ?? null,
            dto.scheduledSlot ?? null,
          );
    }
    // A parcel has no collection day or slot: it is posted within a few days.
    const scheduled =
      !shipping &&
      (fulfilmentType === 'PICKUP' || fulfilmentType === 'DELIVERY');
    // In-store orders come out of today's tray, even when collected on a later
    // day; a scheduled pickup consumes the count for its own day.
    const businessDate =
      fulfilmentType === 'IN_STORE' || shipping
        ? todayBusinessDate()
        : (dto.scheduledDate ?? todayBusinessDate());
    // Some categories (whole cakes) are baked to order and need days of notice.
    const categories = scheduled
      ? await this.orderLineCategories(dto.lines)
      : [];
    // In-store sells only what the kitchen counted on the shelf: a cake size
    // with no count is refused instead of treated as unlimited.
    const inStore = fulfilmentType === 'IN_STORE';
    const requireTracked = inStore
      ? await this.inStore.countedLinePredicate(dto.lines)
      : undefined;
    const inStoreCollection = inStore ? await this.inStore.collection() : null;
    if (inStoreCollection) {
      dto.fulfillmentSummary = inStoreCollection.summaryLines;
      dto.scheduledDate = inStoreCollection.scheduledDate ?? undefined;
    }

    const order = await this.prisma.$transaction(async (tx) => {
      await this.pickupRules.assertCanPlace(
        {
          fulfilmentType,
          scheduledDate: scheduled ? (dto.scheduledDate ?? null) : null,
          scheduledSlot: scheduled ? (dto.scheduledSlot ?? null) : null,
          categories,
        },
        tx,
      );

      const created = await tx.customerOrder.create({
        data: {
          customerId,
          totalCents: dto.totalCents,
          status: ORDER_STATUS.PENDING_PAYMENT,
          fulfilmentType,
          deliveryFeeCents: shippingFeeCents,
          earlyOrderDiscountCents: Math.max(
            0,
            Math.floor(dto.earlyOrderDiscountCents ?? 0),
          ),
          ...(delivery
            ? {
                deliveryMethod: shipping ? 'SHIPPING' : 'LOCAL',
                deliveryAddress: delivery.address,
                deliveryContactName: delivery.contactName,
                deliveryContactPhone: delivery.contactPhone,
                deliveryArrangement: delivery.arrangement,
              }
            : {}),
          scheduledDate:
            shipping || !dto.scheduledDate
              ? null
              : parseBusinessDate(dto.scheduledDate),
          scheduledSlot: shipping ? null : (dto.scheduledSlot ?? null),
          fulfillmentSummary:
            dto.fulfillmentSummary == null
              ? Prisma.JsonNull
              : (dto.fulfillmentSummary as Prisma.InputJsonValue),
          lines: {
            create: dto.lines.map((l) => ({
              productId: l.productId,
              name: l.name,
              variantLabel: l.variantLabel ?? null,
              unitPriceCents: l.unitPriceCents,
              qty: l.qty,
              imageUrl: l.imageUrl ?? null,
            })),
          },
        },
        include: { lines: true },
      });

      // Hold the stock for this day *now*, while the member goes to pay —
      // otherwise two people can both reach the payment page for the last
      // cake and one of them gets charged for something we cannot bake.
      // Abandoned checkouts are released by `releaseExpiredOrderReservations`.
      const failed = await this.productStock.reserveForOrderLines(
        created.lines.map((l) => ({
          productId: l.productId,
          variantLabel: l.variantLabel,
          qty: l.qty,
        })),
        businessDate,
        tx,
        { requireTracked },
      );
      if (failed.length > 0) {
        const names = created.lines
          .filter((l) => failed.includes(l.productId))
          .map((l) =>
            l.variantLabel ? `${l.name} (${l.variantLabel})` : l.name,
          );
        throw new BadRequestException({
          code: 'CAKE_OUT_OF_STOCK',
          message: inStore
            ? `${names.join(', ')} ${
                names.length === 1 ? 'is' : 'are'
              } no longer on the shelf. Pre-order for another day or adjust your cart.`
            : `${names.join(', ')} ${
                names.length === 1 ? 'is' : 'are'
              } no longer available for ${businessDate}. Please pick another day or adjust your cart.`,
        });
      }
      return created;
    });

    return order;
  }

  /**
   * Marks a pending shop order as placed, increments lifetime spend, and
   * credits loyalty points to the universal `loyalty_wallets` ledger — the
   * same place SalesPlay POS receipts write to. All work is atomic in one
   * transaction. Idempotency is guarded by claiming the `pending_payment →
   * placed` transition with a conditional update: whichever call wins it does
   * the crediting, and every later or concurrent call returns early without
   * re-awarding.
   */
  async finalizeShopOrderAfterPayment(orderId: string): Promise<void> {
    const pointsPerRm = this.loyaltyPointsPerCurrencyUnit();
    let finalized = false;
    let finalizedCustomerId: string | undefined;
    let finalizedTotalCents = 0;
    let finalizedDeliveryFeeCents = 0;
    /** Set when this was a referred member's first paid order (see below). */
    let referrerOfFirstOrderId: string | undefined;
    let finalizedLines: StockLine[] = [];
    await this.prisma.$transaction(async (tx) => {
      const order = await tx.customerOrder.findFirst({
        where: { id: orderId },
        include: { lines: true },
      });
      if (!order) {
        throw new NotFoundException({
          code: 'ORDER_NOT_FOUND',
          message: 'Order not found',
        });
      }
      if (order.status !== ORDER_STATUS.PENDING_PAYMENT) {
        return;
      }
      // Claim the order before crediting anything: the status flip itself is
      // the guard, not the read above it. Reading the status and then writing
      // leaves a gap two callers can both pass through — Postgres takes no
      // lock on a plain read — and both would then credit the same purchase.
      // An UPDATE re-checks its WHERE against the committed row, so of two
      // callers racing for one order exactly one claims it and the other
      // matches nothing and leaves.
      const claimed = await tx.customerOrder.updateMany({
        where: { id: orderId, status: ORDER_STATUS.PENDING_PAYMENT },
        data: { status: ORDER_STATUS.PLACED },
      });
      if (claimed.count === 0) {
        return;
      }
      finalized = true;
      finalizedCustomerId = order.customerId;
      finalizedTotalCents = order.totalCents;
      finalizedDeliveryFeeCents = order.deliveryFeeCents;
      finalizedLines = order.lines.map((l) => ({
        productId: l.productId,
        variantLabel: l.variantLabel,
        qty: l.qty,
      }));
      // The stock was already reserved when the order was created, so paying
      // converts that reservation into a real consumption: both `qty` and
      // `reserved_qty` come down. Same transaction as the status flip, so a
      // webhook retry can never apply it twice.
      await this.productStock.consumeForOrderLines(
        finalizedLines,
        orderStockDay(order),
        tx,
      );
      await tx.storedWallet.upsert({
        where: { customerId: order.customerId },
        create: {
          customerId: order.customerId,
          lifetimeSpentCents: order.totalCents,
        },
        update: {
          lifetimeSpentCents: { increment: order.totalCents },
        },
      });

      // Floor RM, then apply the tier multiplier from what the member had
      // earned *before* this purchase (not their spendable balance). Gold 1.5×,
      // platinum 2×, silver 1×. Same formula as in-store SalesPlay receipts.
      const balanceBefore =
        (
          await tx.loyaltyWallet.findUnique({
            where: { customerId: order.customerId },
            select: { lifetimeEarnedPoints: true },
          })
        )?.lifetimeEarnedPoints ?? 0;
      const amountRm = Math.floor(order.totalCents / 100);
      const earned = purchasePoints({
        amountRm,
        pointsPerRm,
        balanceBefore,
      });
      if (earned.points > 0) {
        const { balanceAfter } = await this.loyalty.appendLedgerEntry(
          {
            customerId: order.customerId,
            deltaPoints: earned.points,
            reason: 'shop_order_purchase',
            referenceType: 'customer_order',
            referenceId: order.id,
          },
          tx,
        );
        this.logger.log(
          `Awarded ${earned.points} loyalty points (${earned.tier} ${earned.multiplier}×) for online order ${order.id} (customer=${order.customerId}, balanceAfter=${balanceAfter}).`,
        );
      }

      referrerOfFirstOrderId = await this.maybeRewardReferrerOnFirstOrder(
        tx,
        order.customerId,
        order.id,
      );
    });
    if (finalized) {
      this.pushShopOrderToSalesplay(orderId);
      void this.orderNotices.notify(orderId, 'placed');
      void this.orderNotices.notifyStaffNewOrder(orderId);
      if (finalizedCustomerId) {
        // A paid order is a purchase: the welcome voucher is earned now.
        void this.campaignAutomation
          .runFirstPurchaseTrigger(finalizedCustomerId)
          .catch((err) =>
            this.logger.error(
              `First-purchase (welcome) trigger failed for order ${orderId}: ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
        void this.campaignAutomation
          .runMinPurchaseTrigger(finalizedCustomerId, finalizedTotalCents)
          .catch((err) =>
            this.logger.error(
              `Min-purchase campaign trigger failed for order ${orderId}: ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
      }
      if (referrerOfFirstOrderId && finalizedCustomerId) {
        const referrerId = referrerOfFirstOrderId;
        const friendId = finalizedCustomerId;
        // Delivery is not a purchase, so it does not count towards the
        // campaign's minimum first order.
        const goodsCents = Math.max(
          0,
          finalizedTotalCents - finalizedDeliveryFeeCents,
        );
        void this.campaignAutomation
          .runReferralPurchaseTrigger(referrerId, friendId, goodsCents)
          .catch((err) =>
            this.logger.error(
              `Referral-purchase campaign trigger failed for referrer ${referrerId}: ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
        void this.campaignAutomation
          .runReferralCountTrigger(referrerId)
          .catch((err) =>
            this.logger.error(
              `Referral-count campaign trigger failed for referrer ${referrerId}: ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
      }
    }
  }

  /** Fire-and-forget SalesPlay online_orders push after a shop order is paid. */
  private pushShopOrderToSalesplay(orderId: string): void {
    void (async () => {
      const order = await this.prisma.customerOrder.findUnique({
        where: { id: orderId },
        include: {
          lines: true,
          customer: {
            select: {
              displayName: true,
              phoneE164: true,
              email: true,
            },
          },
        },
      });
      if (!order) return;
      if (order.salesplaySyncedAt || order.salesplaySystemUniqueId) return;

      const result = await this.salesplay.pushOnlineOrder({
        orderId: order.id,
        orderNumber: order.orderNumber,
        totalCents: order.totalCents,
        placedAt: order.placedAt,
        fulfillmentSummaryLines: fulfillmentSummaryLinesFromJson(
          order.fulfillmentSummary,
        ),
        lines: await Promise.all(
          order.lines.map(async (line) => ({
            productId: line.productId,
            name: line.name,
            variantLabel: line.variantLabel,
            unitPriceCents: line.unitPriceCents,
            qty: line.qty,
            salesplayProductCode:
              await this.shopCatalog.resolveSalesplayProductCode(
                line.productId,
                line.variantLabel,
              ),
          })),
        ),
        customer: {
          displayName: order.customer.displayName,
          phoneE164: order.customer.phoneE164,
          email: order.customer.email,
        },
      });
      if (!result) return;

      await this.prisma.customerOrder.update({
        where: { id: orderId },
        data: {
          salesplaySystemUniqueId: result.systemUniqueId,
          salesplaySyncedAt: new Date(),
        },
      });
    })().catch((err) => {
      this.logger.error(
        `SalesPlay online order push failed for ${orderId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    });
  }

  /**
   * Called when a member's order is paid. If this is the first paid order of a
   * member who was referred, returns the referrer's customer id so the caller
   * can fire the referral voucher campaigns once the transaction commits —
   * whether or not referral *points* are switched on. Returns undefined for
   * anyone else (not referred, or not their first order).
   *
   * Also grants the referrer loyalty points when `REFERRAL_REWARD_POINTS` is
   * above 0. Runs inside the order-finalization transaction so it is atomic
   * with the purchase, and is idempotent: a referrer is rewarded at most once
   * per referred member (guarded by a unique ledger reference).
   */
  private async maybeRewardReferrerOnFirstOrder(
    tx: Prisma.TransactionClient,
    buyerCustomerId: string,
    orderId: string,
  ): Promise<string | undefined> {
    const buyer = await tx.customer.findUnique({
      where: { id: buyerCustomerId },
      select: { id: true, referredByCustomerId: true },
    });
    const referrerId = buyer?.referredByCustomerId;
    if (!referrerId) return undefined;

    // Only on the buyer's FIRST paid order. The current order was just moved to
    // 'placed' in this transaction, so a count of 1 paid order means first.
    const paidOrderCount = await tx.customerOrder.count({
      where: {
        customerId: buyerCustomerId,
        status: { notIn: NON_REVENUE_ORDER_STATUSES },
      },
    });
    if (paidOrderCount !== 1) return undefined;

    const rewardPoints = this.referralRewardPoints();
    // Points are optional; the voucher campaigns are not, so still report the referrer.
    if (rewardPoints <= 0) return referrerId;

    // Idempotency: never reward the same referrer twice for the same referee.
    const existing = await tx.loyaltyLedgerEntry.findFirst({
      where: {
        customerId: referrerId,
        reason: 'referral_reward',
        referenceType: 'referral',
        referenceId: buyerCustomerId,
      },
      select: { id: true },
    });
    if (existing) return referrerId;

    const result = await this.loyalty.appendLedgerEntry(
      {
        customerId: referrerId,
        deltaPoints: rewardPoints,
        reason: 'referral_reward',
        referenceType: 'referral',
        referenceId: buyerCustomerId,
      },
      tx,
    );
    this.logger.log(
      `Awarded ${rewardPoints} referral points to referrer ${referrerId} ` +
        `for referee ${buyerCustomerId}'s first paid order ${orderId} ` +
        `(balanceAfter=${result.balanceAfter}).`,
    );
    return referrerId;
  }
}

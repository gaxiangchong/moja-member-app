import { CustomersService } from './customers.service';

const DAY = 24 * 60 * 60 * 1000;
const past = () => new Date(Date.now() - 3 * DAY);
const future = () => new Date(Date.now() + 3 * DAY);

/** A new-campaign-model voucher row, as `prisma.voucher.findMany` returns it. */
function campaignVoucher(code: string, status: string, expiresAt: Date | null) {
  return {
    id: `v-${code}`,
    code,
    name: code,
    status,
    expiresAt,
    createdAt: new Date('2026-01-01'),
    metadata: null,
    voucherCampaign: {
      voucherType: 'FIXED_AMOUNT',
      fixedAmountOff: 500,
      minSpend: 0,
      description: null,
      campaignType: 'PROMO',
    },
  };
}

/** A legacy `prisma.customerVoucher` row, which carries its own definition. */
function legacyVoucher(code: string, status: string, expiresAt: Date | null) {
  return {
    id: `cv-${code}`,
    status,
    expiresAt,
    issuedAt: new Date('2026-01-01'),
    definition: {
      id: `def-${code}`,
      code,
      title: code,
      description: null,
      pointsCost: null,
    },
  };
}

function makeService(opts: {
  legacy: ReturnType<typeof legacyVoucher>[];
  campaign: ReturnType<typeof campaignVoucher>[];
}) {
  // The find calls are built as arguments to $transaction, so each model it
  // touches has to exist even though the stubbed transaction supplies the rows.
  const queued = {
    findMany: () => Promise.resolve([]),
    findUnique: () => Promise.resolve(null),
  };
  const prisma = {
    loyaltyWallet: queued,
    customerVoucher: queued,
    rewardCatalog: queued,
    voucher: queued,
    customerOrder: queued,
    userReward: queued,
    // getMeRewards reads everything in one transaction, in this order.
    $transaction: () =>
      Promise.resolve([
        { pointsCached: 100, lifetimeEarnedPoints: 100 },
        opts.legacy,
        [],
        opts.campaign,
        [],
        [],
        [],
      ]),
    // loadDefinitionDiscountMap: no series- or perks-level discount to add.
    voucherDefinition: { findMany: () => Promise.resolve([]) },
    perksCampaignRule: { findMany: () => Promise.resolve([]) },
    customer: { findUnique: () => Promise.resolve({ birthday: null }) },
  };
  const svc = Object.create(CustomersService.prototype) as unknown as Record<
    string,
    unknown
  > & {
    getMeRewards: (
      id: string,
    ) => Promise<{ vouchers: Array<{ definition: { code: string } }> }>;
  };
  svc.prisma = prisma;
  return svc;
}

const codesOf = (payload: {
  vouchers: Array<{ definition: { code: string } }>;
}) => payload.vouchers.map((v) => v.definition.code);

describe('getMeRewards: expired vouchers are not sent to the member app', () => {
  it('drops a campaign voucher whose expiry date has passed, even while its status still says ACTIVE', async () => {
    const svc = makeService({
      legacy: [],
      campaign: [
        campaignVoucher('LIVE', 'ACTIVE', future()),
        campaignVoucher('RANOUT', 'ACTIVE', past()),
        campaignVoucher('NEVEREXPIRES', 'ACTIVE', null),
      ],
    });

    expect(codesOf(await svc.getMeRewards('c1')).sort()).toEqual([
      'LIVE',
      'NEVEREXPIRES',
    ]);
  });

  it('drops one already marked EXPIRED, and one held by a checkout (LOCKED) that ran out', async () => {
    const svc = makeService({
      legacy: [],
      campaign: [
        campaignVoucher('FLAGGED', 'EXPIRED', future()),
        campaignVoucher('LOCKEDOUT', 'LOCKED', past()),
        campaignVoucher('LOCKEDLIVE', 'LOCKED', future()),
      ],
    });

    expect(codesOf(await svc.getMeRewards('c1'))).toEqual(['LOCKEDLIVE']);
  });

  it('keeps a spent voucher so the Used tab still shows it after its date passes', async () => {
    const svc = makeService({
      legacy: [],
      campaign: [campaignVoucher('SPENT', 'USED', past())],
    });

    expect(codesOf(await svc.getMeRewards('c1'))).toEqual(['SPENT']);
  });

  it('applies the same rule to legacy customer vouchers', async () => {
    const svc = makeService({
      legacy: [
        legacyVoucher('OLDLIVE', 'ISSUED', future()),
        legacyVoucher('OLDRANOUT', 'ISSUED', past()),
      ],
      campaign: [],
    });

    expect(codesOf(await svc.getMeRewards('c1'))).toEqual(['OLDLIVE']);
  });
});

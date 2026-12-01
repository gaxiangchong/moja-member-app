import {
  buildCustomerReport,
  type MemberReportFacts,
} from './customer-reports';

const member = (over: Partial<MemberReportFacts> = {}): MemberReportFacts => ({
  customerId: Math.random().toString(36).slice(2),
  spentCents: 0,
  lifetimeEarnedPoints: 0,
  hasEmail: false,
  marketingConsent: false,
  paidOrders: 0,
  inStoreReceipts: 0,
  ...over,
});

const bands = (report: ReturnType<typeof buildCustomerReport>) =>
  Object.fromEntries(report.spend.bands.map((b) => [b.key, b.members]));

describe('how spend is spread', () => {
  it('bands members by what they have spent', () => {
    const report = buildCustomerReport([
      member({ spentCents: 0 }),
      member({ spentCents: 9_999 }),
      member({ spentCents: 10_000 }),
      member({ spentCents: 49_999 }),
      member({ spentCents: 50_000 }),
    ]);
    expect(bands(report)).toEqual({
      none: 1,
      under100: 1,
      under500: 2,
      over500: 1,
    });
    expect(report.members).toBe(5);
  });

  it('averages over buyers, not over everyone', () => {
    // Four members, one of them bought: RM 100 is the average spend of a buyer,
    // not RM 25 across the membership.
    const report = buildCustomerReport([
      member({ spentCents: 10_000 }),
      member(),
      member(),
      member(),
    ]);
    expect(report.spend.buyers).toBe(1);
    expect(report.spend.averagePerBuyerCents).toBe(10_000);
    expect(report.spend.medianPerBuyerCents).toBe(10_000);
  });

  it('takes the median between the middle two when buyers are even', () => {
    const report = buildCustomerReport([
      member({ spentCents: 10_000 }),
      member({ spentCents: 20_000 }),
      member({ spentCents: 30_000 }),
      member({ spentCents: 60_000 }),
    ]);
    expect(report.spend.medianPerBuyerCents).toBe(25_000);
    expect(report.spend.totalCents).toBe(120_000);
  });

  it('shows how much of the spend the top tenth brings', () => {
    // Nine members at RM 10 and one at RM 910: the top tenth is that one member.
    const report = buildCustomerReport([
      ...Array.from({ length: 9 }, () => member({ spentCents: 1_000 })),
      member({ spentCents: 91_000 }),
    ]);
    expect(report.spend.topTenthSharePercent).toBe(91);
  });

  it('says nothing rather than dividing by zero when no one has spent', () => {
    const report = buildCustomerReport([member(), member()]);
    expect(report.spend).toMatchObject({
      buyers: 0,
      totalCents: 0,
      averagePerBuyerCents: 0,
      medianPerBuyerCents: 0,
      topTenthSharePercent: 0,
    });
  });
});

describe('which channels members buy through', () => {
  it('separates in-store only, online only, both and neither', () => {
    const report = buildCustomerReport([
      member({ inStoreReceipts: 3 }),
      member({ paidOrders: 2 }),
      member({ paidOrders: 1, inStoreReceipts: 1 }),
      member(),
    ]);
    expect(report.channels).toEqual({
      inStoreOnly: 1,
      onlineOnly: 1,
      both: 1,
      neither: 1,
    });
  });
});

describe('who a campaign can reach', () => {
  it('counts a member as mailable only with an address and consent', () => {
    const report = buildCustomerReport([
      member({ hasEmail: true, marketingConsent: true }),
      member({ hasEmail: true, marketingConsent: false }),
      member({ hasEmail: false, marketingConsent: true }),
      member(),
    ]);
    expect(report.reachability).toMatchObject({
      mailable: 1,
      withEmail: 2,
      consented: 2,
    });
  });

  it('breaks the membership down by the tier their points earn', () => {
    const report = buildCustomerReport([
      member({
        lifetimeEarnedPoints: 2_500,
        hasEmail: true,
        marketingConsent: true,
      }),
      member({ lifetimeEarnedPoints: 1_200 }),
      member({ lifetimeEarnedPoints: 10 }),
      member({ lifetimeEarnedPoints: 0 }),
    ]);
    expect(report.reachability.byTier).toEqual([
      { tier: 'platinum', members: 1, mailable: 1 },
      { tier: 'gold', members: 1, mailable: 0 },
      { tier: 'silver', members: 2, mailable: 0 },
    ]);
  });
});

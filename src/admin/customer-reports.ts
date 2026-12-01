import { tierForPoints, type MemberTierName } from '../loyalty/member-tier';

/**
 * The three questions the member list cannot answer, because they are about
 * the membership as a whole rather than about any one member: how spend is
 * spread, which channels people actually buy through, and how many of them a
 * campaign can reach.
 */

/** Upper bound in sen, exclusive. The last band has none. */
export const SPEND_BANDS = [
  { key: 'none', label: 'Nothing yet', maxCents: 1 },
  { key: 'under100', label: 'Under RM 100', maxCents: 10_000 },
  { key: 'under500', label: 'RM 100 – 499', maxCents: 50_000 },
  { key: 'over500', label: 'RM 500 and up', maxCents: null },
] as const;

export type SpendBandKey = (typeof SPEND_BANDS)[number]['key'];

export type MemberReportFacts = {
  customerId: string;
  spentCents: number;
  lifetimeEarnedPoints: number;
  hasEmail: boolean;
  marketingConsent: boolean;
  paidOrders: number;
  /** In-store receipts that are not the settlement of one of our own orders. */
  inStoreReceipts: number;
};

export type CustomerReport = {
  /** Members the report covers (suspended accounts are left out). */
  members: number;
  spend: {
    bands: { key: SpendBandKey; label: string; members: number }[];
    /** Members who have ever spent anything. */
    buyers: number;
    totalCents: number;
    /** Mean and median across buyers only — the zeros would drown them. */
    averagePerBuyerCents: number;
    medianPerBuyerCents: number;
    /** Share of all spend that comes from the top tenth of buyers, 0–100. */
    topTenthSharePercent: number;
  };
  channels: {
    inStoreOnly: number;
    onlineOnly: number;
    both: number;
    neither: number;
  };
  reachability: {
    /** Reachable by email: an address on file *and* marketing consent. */
    mailable: number;
    withEmail: number;
    consented: number;
    byTier: {
      tier: MemberTierName;
      members: number;
      mailable: number;
    }[];
  };
};

function bandFor(spentCents: number): SpendBandKey {
  for (const band of SPEND_BANDS) {
    if (band.maxCents === null || spentCents < band.maxCents) return band.key;
  }
  return 'over500';
}

function median(sorted: number[]): number {
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/** Builds the whole report from one row per member. */
export function buildCustomerReport(
  members: MemberReportFacts[],
): CustomerReport {
  const bandCounts = new Map<SpendBandKey, number>(
    SPEND_BANDS.map((b) => [b.key, 0]),
  );
  const channels = { inStoreOnly: 0, onlineOnly: 0, both: 0, neither: 0 };
  const byTier = new Map<
    MemberTierName,
    { members: number; mailable: number }
  >();
  const buyerSpends: number[] = [];
  let totalCents = 0;
  let mailable = 0;
  let withEmail = 0;
  let consented = 0;

  for (const m of members) {
    const spent = Math.max(0, m.spentCents);
    bandCounts.set(bandFor(spent), (bandCounts.get(bandFor(spent)) ?? 0) + 1);
    if (spent > 0) {
      buyerSpends.push(spent);
      totalCents += spent;
    }

    const online = m.paidOrders > 0;
    const inStore = m.inStoreReceipts > 0;
    if (online && inStore) channels.both++;
    else if (inStore) channels.inStoreOnly++;
    else if (online) channels.onlineOnly++;
    else channels.neither++;

    const canMail = m.hasEmail && m.marketingConsent;
    if (m.hasEmail) withEmail++;
    if (m.marketingConsent) consented++;
    if (canMail) mailable++;

    const tier = tierForPoints(m.lifetimeEarnedPoints);
    const row = byTier.get(tier) ?? { members: 0, mailable: 0 };
    row.members++;
    if (canMail) row.mailable++;
    byTier.set(tier, row);
  }

  buyerSpends.sort((a, b) => a - b);
  const topTenthCount = Math.ceil(buyerSpends.length / 10);
  const topTenthCents = buyerSpends
    .slice(buyerSpends.length - topTenthCount)
    .reduce((s, c) => s + c, 0);

  return {
    members: members.length,
    spend: {
      bands: SPEND_BANDS.map((b) => ({
        key: b.key,
        label: b.label,
        members: bandCounts.get(b.key) ?? 0,
      })),
      buyers: buyerSpends.length,
      totalCents,
      averagePerBuyerCents: buyerSpends.length
        ? Math.round(totalCents / buyerSpends.length)
        : 0,
      medianPerBuyerCents: median(buyerSpends),
      topTenthSharePercent:
        totalCents > 0 ? Math.round((topTenthCents / totalCents) * 100) : 0,
    },
    channels,
    reachability: {
      mailable,
      withEmail,
      consented,
      byTier: (['platinum', 'gold', 'silver'] as MemberTierName[]).map(
        (tier) => ({
          tier,
          members: byTier.get(tier)?.members ?? 0,
          mailable: byTier.get(tier)?.mailable ?? 0,
        }),
      ),
    },
  };
}

/**
 * Where members' points came from.
 *
 * Points have eight sources and only two of them are purchases, so a member
 * holding points with an empty purchase list is usually right: a birthday
 * gift, a referral, a top-up bonus, an import or an admin adjustment all do
 * that. What is not right is a purchase entry whose order or receipt has gone
 * — the points stay, the purchase does not — and from the member panel the two
 * look identical. This tells them apart.
 */

/** The two reasons that say "this member bought something". */
export const PURCHASE_EARN_REASONS = [
  'shop_order_purchase',
  'salesplay_purchase',
];

export type LedgerEarn = {
  customerId: string;
  deltaPoints: number;
  reason: string;
  referenceType: string | null;
  referenceId: string | null;
};

/** Why an earn is not backed by a purchase we can show. */
export type EarnSourceKey =
  | 'purchase'
  | 'birthday'
  | 'referral'
  | 'topup'
  | 'campaign'
  | 'import'
  | 'backfill'
  | 'other';

export const EARN_SOURCE_LABELS: Record<EarnSourceKey, string> = {
  purchase: 'A purchase',
  birthday: 'Birthday gift',
  referral: 'Referral reward',
  topup: 'Wallet top-up bonus',
  campaign: 'Campaign bonus',
  import: 'Imported with the member',
  backfill: 'Backfilled by an admin',
  other: 'Something else, or a manual adjustment',
};

/** An earn that claims to be a purchase but has nothing behind it. */
export type OrphanEarn = {
  customerId: string;
  points: number;
  reason: string;
  referenceType: string | null;
  referenceId: string | null;
  /** `missing`: no such row. `other_member`: the row belongs to someone else. */
  kind: 'missing' | 'other_member' | 'unreferenced';
};

export type PointsProvenanceReport = {
  membersWithPoints: number;
  /** Holding points with no order and no receipt to their name. */
  membersWithoutPurchases: number;
  sources: {
    key: EarnSourceKey;
    label: string;
    members: number;
    points: number;
  }[];
  orphans: {
    entries: number;
    points: number;
    members: number;
    sample: OrphanEarn[];
  };
};

const SAMPLE_SIZE = 20;

export function earnSource(entry: LedgerEarn): EarnSourceKey {
  if (PURCHASE_EARN_REASONS.includes(entry.reason)) return 'purchase';
  const reason = entry.reason.toLowerCase();
  if (reason.startsWith('birthday')) return 'birthday';
  if (reason.startsWith('referral')) return 'referral';
  if (reason.includes('topup') || reason.includes('top_up')) return 'topup';
  switch (entry.referenceType) {
    case 'campaign_points':
      return 'campaign';
    case 'import':
      return 'import';
    case 'backfill':
      return 'backfill';
    default:
      return 'other';
  }
}

/**
 * Classifies every positive ledger entry. `knownOrderIds` / `knownReceiptIds`
 * hold the purchases that really exist *and* belong to that member, so an entry
 * pointing anywhere else is an orphan.
 */
export function buildPointsProvenance(input: {
  /** One per member holding a positive balance. */
  membersWithPoints: string[];
  /** Members with at least one order or receipt to their name. */
  membersWithPurchases: Set<string>;
  earns: LedgerEarn[];
  knownOrderIds: Map<string, string>;
  knownReceiptIds: Map<string, string>;
}): PointsProvenanceReport {
  const withPoints = new Set(input.membersWithPoints);
  const bySource = new Map<
    EarnSourceKey,
    { members: Set<string>; points: number }
  >();
  const orphans: OrphanEarn[] = [];
  const orphanMembers = new Set<string>();

  for (const entry of input.earns) {
    if (!withPoints.has(entry.customerId)) continue;
    const key = earnSource(entry);
    const row = bySource.get(key) ?? { members: new Set<string>(), points: 0 };
    row.members.add(entry.customerId);
    row.points += entry.deltaPoints;
    bySource.set(key, row);

    if (key !== 'purchase') continue;
    const owner =
      entry.referenceType === 'pos_receipt'
        ? input.knownReceiptIds.get(entry.referenceId ?? '')
        : input.knownOrderIds.get(entry.referenceId ?? '');
    const kind: OrphanEarn['kind'] | null = !entry.referenceId
      ? 'unreferenced'
      : owner === undefined
        ? 'missing'
        : owner !== entry.customerId
          ? 'other_member'
          : null;
    if (kind) {
      orphans.push({
        customerId: entry.customerId,
        points: entry.deltaPoints,
        reason: entry.reason,
        referenceType: entry.referenceType,
        referenceId: entry.referenceId,
        kind,
      });
      orphanMembers.add(entry.customerId);
    }
  }

  const order: EarnSourceKey[] = [
    'purchase',
    'birthday',
    'referral',
    'topup',
    'campaign',
    'import',
    'backfill',
    'other',
  ];

  return {
    membersWithPoints: withPoints.size,
    membersWithoutPurchases: [...withPoints].filter(
      (id) => !input.membersWithPurchases.has(id),
    ).length,
    sources: order
      .map((key) => ({
        key,
        label: EARN_SOURCE_LABELS[key],
        members: bySource.get(key)?.members.size ?? 0,
        points: bySource.get(key)?.points ?? 0,
      }))
      .filter((s) => s.members > 0),
    orphans: {
      entries: orphans.length,
      points: orphans.reduce((s, o) => s + o.points, 0),
      members: orphanMembers.size,
      sample: [...orphans]
        .sort((a, b) => b.points - a.points)
        .slice(0, SAMPLE_SIZE),
    },
  };
}

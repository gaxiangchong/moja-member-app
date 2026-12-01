import {
  buildPointsProvenance,
  earnSource,
  type LedgerEarn,
} from './points-provenance';

const earn = (over: Partial<LedgerEarn> = {}): LedgerEarn => ({
  customerId: 'm1',
  deltaPoints: 10,
  reason: 'shop_order_purchase',
  referenceType: 'customer_order',
  referenceId: 'o1',
  ...over,
});

const run = (
  earns: LedgerEarn[],
  over: {
    membersWithPoints?: string[];
    membersWithPurchases?: string[];
    orders?: [string, string][];
    receipts?: [string, string][];
  } = {},
) =>
  buildPointsProvenance({
    membersWithPoints: over.membersWithPoints ?? ['m1'],
    membersWithPurchases: new Set(over.membersWithPurchases ?? ['m1']),
    earns,
    knownOrderIds: new Map(over.orders ?? [['o1', 'm1']]),
    knownReceiptIds: new Map(over.receipts ?? []),
  });

describe('telling the sources of points apart', () => {
  it('reads the source from the reason, then the reference', () => {
    expect(earnSource(earn())).toBe('purchase');
    expect(earnSource(earn({ reason: 'salesplay_purchase' }))).toBe('purchase');
    expect(earnSource(earn({ reason: 'birthday_reward' }))).toBe('birthday');
    expect(earnSource(earn({ reason: 'referral_reward' }))).toBe('referral');
    expect(earnSource(earn({ reason: 'wallet_topup_bonus' }))).toBe('topup');
    expect(
      earnSource(earn({ reason: 'anything', referenceType: 'import' })),
    ).toBe('import');
    expect(
      earnSource(earn({ reason: 'anything', referenceType: 'backfill' })),
    ).toBe('backfill');
    expect(earnSource(earn({ reason: 'Goodwill', referenceType: null }))).toBe(
      'other',
    );
  });

  it('totals points and members per source', () => {
    const report = run([
      earn({ deltaPoints: 20 }),
      earn({
        reason: 'birthday_reward',
        referenceType: null,
        referenceId: null,
        deltaPoints: 150,
      }),
    ]);
    expect(report.sources).toEqual([
      { key: 'purchase', label: 'A purchase', members: 1, points: 20 },
      { key: 'birthday', label: 'Birthday gift', members: 1, points: 150 },
    ]);
  });
});

describe('points with nothing behind them', () => {
  it('leaves a purchase alone when its order is really theirs', () => {
    const report = run([earn()]);
    expect(report.orphans).toMatchObject({ entries: 0, points: 0, members: 0 });
  });

  it('flags a purchase whose order has been deleted', () => {
    const report = run([earn({ referenceId: 'gone' })]);
    expect(report.orphans).toMatchObject({
      entries: 1,
      points: 10,
      members: 1,
    });
    expect(report.orphans.sample[0]).toMatchObject({
      kind: 'missing',
      referenceId: 'gone',
    });
  });

  it('flags a purchase that belongs to another member', () => {
    // A receipt relinked to someone else leaves the points where they were.
    const report = run(
      [
        earn({
          reason: 'salesplay_purchase',
          referenceType: 'pos_receipt',
          referenceId: 'r1',
        }),
      ],
      { receipts: [['r1', 'someone-else']] },
    );
    expect(report.orphans.sample[0]).toMatchObject({ kind: 'other_member' });
  });

  it('flags a purchase entry with no reference at all', () => {
    const report = run([earn({ referenceId: null })]);
    expect(report.orphans.sample[0]).toMatchObject({ kind: 'unreferenced' });
  });

  it('never calls a birthday gift an orphan', () => {
    // It has no purchase behind it and is not supposed to.
    const report = run([
      earn({
        reason: 'birthday_reward',
        referenceType: null,
        referenceId: null,
      }),
    ]);
    expect(report.orphans.entries).toBe(0);
  });

  it('ignores members who no longer hold any points', () => {
    const report = run(
      [earn({ customerId: 'spent-it-all', referenceId: 'gone' })],
      {
        membersWithPoints: ['m1'],
      },
    );
    expect(report.orphans.entries).toBe(0);
  });
});

describe('members holding points with nothing to show for them', () => {
  it('counts those with no order and no receipt', () => {
    const report = run(
      [
        earn({ customerId: 'm1' }),
        earn({
          customerId: 'm2',
          reason: 'birthday_reward',
          referenceType: null,
          referenceId: null,
        }),
      ],
      { membersWithPoints: ['m1', 'm2'], membersWithPurchases: ['m1'] },
    );
    expect(report.membersWithPoints).toBe(2);
    expect(report.membersWithoutPurchases).toBe(1);
  });
});

import { MemberSpendService } from './member-spend.service';

const member = (
  id: string,
  storedCents: number | null,
  over: Partial<{ displayName: string | null }> = {},
) => ({
  id,
  phoneE164: `+6010000000${id.slice(-1)}`,
  displayName: over.displayName ?? `Member ${id}`,
  storedWallet:
    storedCents === null ? null : { lifetimeSpentCents: storedCents },
});

const receipt = (
  id: string,
  customerId: string,
  netCents: number,
  over: Partial<{
    originOnlineOrderId: string | null;
    rawPayload: unknown;
  }> = {},
) => ({
  id,
  customerId,
  netCents,
  originOnlineOrderId: over.originOnlineOrderId ?? null,
  rawPayload: over.rawPayload ?? {
    receipt_id: id,
    receipt_type: 'SALE',
    net_amount: netCents / 100,
  },
});

function setup(opts: {
  members: ReturnType<typeof member>[];
  orders?: { customerId: string; _sum: { totalCents: number } }[];
  receipts?: ReturnType<typeof receipt>[];
}) {
  const upserts: { customerId: string; cents: number }[] = [];
  const prisma = {
    customerOrder: {
      groupBy: jest.fn().mockResolvedValue(opts.orders ?? []),
    },
    posReceipt: {
      findMany: jest.fn().mockResolvedValue(opts.receipts ?? []),
    },
    customer: { findMany: jest.fn().mockResolvedValue(opts.members) },
    storedWallet: {
      upsert: jest.fn().mockImplementation((args: never) => {
        const a = args as unknown as {
          where: { customerId: string };
          update: { lifetimeSpentCents: number };
        };
        upserts.push({
          customerId: a.where.customerId,
          cents: a.update.lifetimeSpentCents,
        });
        return Promise.resolve({});
      }),
    },
  };
  return { service: new MemberSpendService(prisma as never), prisma, upserts };
}

describe('repairing a member’s lifetime spend', () => {
  it('adds the in-store receipts an online-only total is missing', async () => {
    const { service, upserts } = setup({
      members: [member('m1', 12_270)],
      orders: [{ customerId: 'm1', _sum: { totalCents: 12_270 } }],
      receipts: [receipt('r1', 'm1', 4_200)],
    });

    const preview = await service.recalculate(true);
    expect(preview).toMatchObject({
      dryRun: true,
      membersChecked: 1,
      membersCorrected: 1,
      differenceCents: 4_200,
    });
    expect(preview.sample[0]).toMatchObject({
      customerId: 'm1',
      storedCents: 12_270,
      actualCents: 16_470,
    });
    // A preview writes nothing.
    expect(upserts).toEqual([]);

    const applied = await service.recalculate(false);
    expect(applied.membersCorrected).toBe(1);
    expect(upserts).toEqual([{ customerId: 'm1', cents: 16_470 }]);
  });

  it('leaves a member alone when the stored total is already right', async () => {
    const { service, upserts } = setup({
      members: [member('m1', 16_470)],
      orders: [{ customerId: 'm1', _sum: { totalCents: 12_270 } }],
      receipts: [receipt('r1', 'm1', 4_200)],
    });
    const result = await service.recalculate(false);
    expect(result.membersCorrected).toBe(0);
    expect(result.differenceCents).toBe(0);
    expect(upserts).toEqual([]);
  });

  it('ignores receipts that settle an online order, so nothing counts twice', async () => {
    const { service, upserts } = setup({
      members: [member('m1', 12_270)],
      orders: [{ customerId: 'm1', _sum: { totalCents: 12_270 } }],
      receipts: [receipt('r1', 'm1', 12_270, { originOnlineOrderId: 'o1' })],
    });
    expect((await service.recalculate(false)).membersCorrected).toBe(0);
    expect(upserts).toEqual([]);
  });

  it('ignores a receipt voided in SalesPlay', async () => {
    const { service } = setup({
      members: [member('m1', 0)],
      receipts: [
        receipt('r1', 'm1', 4_200, {
          rawPayload: { receipt_id: 'r1', receipt_type: 'VOID' },
        }),
      ],
    });
    expect((await service.recalculate(true)).membersCorrected).toBe(0);
  });

  it('takes back spend a member no longer has, and starts a wallet if there is none', async () => {
    // An order cancelled after payment is never deducted as it happens.
    const { service, upserts } = setup({
      members: [member('m1', 9_900), member('m2', null)],
      orders: [{ customerId: 'm2', _sum: { totalCents: 5_000 } }],
    });
    const result = await service.recalculate(false);
    expect(result.membersCorrected).toBe(2);
    expect(result.differenceCents).toBe(-9_900 + 5_000);
    expect(upserts).toEqual([
      { customerId: 'm1', cents: 0 },
      { customerId: 'm2', cents: 5_000 },
    ]);
  });
});

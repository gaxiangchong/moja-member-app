import { SalesplayWebhookService } from './salesplay-webhook.service';

/** A SalesPlay receipt payload in the shape the parser expects. */
const payload = (over: Record<string, unknown> = {}) => ({
  receipt_id: 'SP-1',
  receipt_number: 'R-1',
  receipt_type: 'SALE',
  business_date: '2026-11-20',
  customer_phone: '+60109531593',
  net_amount: 42,
  gross_amount: 42,
  items: [{ item_name: 'Earl Grey Slice', qty: 1, unit_price: 42 }],
  ...over,
});

function setup(opts: { member?: string | null } = {}) {
  const memberId = opts.member === undefined ? 'm1' : opts.member;
  const prisma = {
    posReceipt: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'receipt-row-1' }),
    },
    customerOrder: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
    },
    customer: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          memberId ? { id: memberId, salesplayCustomerId: null } : null,
        ),
      update: jest.fn().mockResolvedValue({}),
    },
    loyaltyLedgerEntry: { findFirst: jest.fn().mockResolvedValue(null) },
    storedWallet: { upsert: jest.fn().mockResolvedValue({}) },
  };
  const config = { get: jest.fn().mockReturnValue(undefined) };
  const loyalty = {
    getWalletSummary: jest.fn().mockResolvedValue({ lifetimeEarnedPoints: 0 }),
    adjustPoints: jest.fn().mockResolvedValue({}),
    appendLedgerEntry: jest.fn().mockResolvedValue({}),
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const shopCatalog = {
    salesplayCodeIndex: jest.fn().mockResolvedValue(new Map()),
  };
  const productStock = {
    consumeForOrderLines: jest.fn().mockResolvedValue({}),
  };
  const campaignAutomation = {
    runFirstPurchaseTrigger: jest.fn().mockResolvedValue(0),
  };
  const service = new SalesplayWebhookService(
    config as never,
    prisma as never,
    loyalty as never,
    audit as never,
    shopCatalog as never,
    productStock as never,
    campaignAutomation as never,
  );
  return { service, prisma };
}

/** What the member's lifetime spend was moved by, or null when untouched. */
function spendIncrement(
  prisma: ReturnType<typeof setup>['prisma'],
): number | null {
  const call = prisma.storedWallet.upsert.mock.calls[0] as
    | unknown[]
    | undefined;
  if (!call) return null;
  const args = call[0] as {
    update: { lifetimeSpentCents: { increment: number } };
  };
  return args.update.lifetimeSpentCents.increment;
}

describe('an in-store sale adds to what the member has spent', () => {
  it('records the receipt total against the member', async () => {
    const { service, prisma } = setup();
    await expect(service.ingestReceipt(payload(), 'WEBHOOK')).resolves.toBe(
      true,
    );
    expect(spendIncrement(prisma)).toBe(4200);
  });

  it('records nothing for a walk-in we cannot match to a member', async () => {
    const { service, prisma } = setup({ member: null });
    await service.ingestReceipt(payload({ customer_phone: null }), 'WEBHOOK');
    expect(spendIncrement(prisma)).toBeNull();
  });

  it('records nothing twice for a receipt already ingested', async () => {
    const { service, prisma } = setup();
    prisma.posReceipt.findUnique.mockResolvedValue({ id: 'receipt-row-1' });
    await expect(service.ingestReceipt(payload(), 'WEBHOOK')).resolves.toBe(
      false,
    );
    expect(spendIncrement(prisma)).toBeNull();
  });

  it('records nothing for a void', async () => {
    const { service, prisma } = setup();
    await service.ingestReceipt(payload({ receipt_type: 'VOID' }), 'WEBHOOK');
    expect(spendIncrement(prisma)).toBeNull();
  });

  it('records nothing when the receipt settles one of our online orders', async () => {
    const { service, prisma } = setup();
    prisma.customerOrder.findFirst.mockResolvedValue({ id: 'order-1' });
    await service.ingestReceipt(
      payload({ system_unique_id: 'SP-ONLINE-1' }),
      'WEBHOOK',
    );
    expect(spendIncrement(prisma)).toBeNull();
  });
});

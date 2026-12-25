import { CustomersService } from './customers.service';

/**
 * Two payments can reach one order at once — a Xendit webhook and the client
 * polling the same intent, say. Only one of them may credit the purchase.
 */
function makeService(opts: { claimed: number; status?: string }) {
  const order = {
    id: 'o1',
    customerId: 'c1',
    status: opts.status ?? 'pending_payment',
    totalCents: 15_900,
    deliveryFeeCents: 0,
    scheduledDate: null,
    lines: [{ productId: 'cake', variantLabel: '6 inch', qty: 1 }],
  };
  const tx = {
    customerOrder: {
      findFirst: jest.fn().mockResolvedValue(order),
      updateMany: jest.fn().mockResolvedValue({ count: opts.claimed }),
      update: jest.fn().mockResolvedValue(order),
    },
    storedWallet: { upsert: jest.fn().mockResolvedValue({}) },
    loyaltyWallet: {
      findUnique: jest.fn().mockResolvedValue({ lifetimeEarnedPoints: 0 }),
    },
  };
  const svc = Object.create(CustomersService.prototype) as unknown as Record<
    string,
    unknown
  > &
    CustomersService;
  const s = svc as unknown as Record<string, unknown>;
  s.prisma = {
    $transaction: (fn: (t: typeof tx) => unknown) => fn(tx),
  };
  s.config = { get: jest.fn().mockReturnValue('0.5') };
  s.productStock = { consumeForOrderLines: jest.fn().mockResolvedValue({}) };
  s.loyalty = {
    appendLedgerEntry: jest.fn().mockResolvedValue({ balanceAfter: 79 }),
  };
  s.logger = { log: jest.fn(), error: jest.fn(), warn: jest.fn() };
  s.orderNotices = { notify: jest.fn(), notifyStaffNewOrder: jest.fn() };
  s.campaignAutomation = {
    runFirstPurchaseTrigger: jest.fn().mockResolvedValue(0),
    runMinPurchaseTrigger: jest.fn().mockResolvedValue(0),
  };
  s.pushShopOrderToSalesplay = jest.fn();
  s.maybeRewardReferrerOnFirstOrder = jest.fn().mockResolvedValue(undefined);
  return { svc: svc as CustomersService, tx };
}

describe('finalising a paid order exactly once', () => {
  it('claims the order with the status flip, not a read', async () => {
    const { svc, tx } = makeService({ claimed: 1 });
    await svc.finalizeShopOrderAfterPayment('o1');
    expect(tx.customerOrder.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', status: 'pending_payment' },
      data: { status: 'placed' },
    });
    // The claim is the only thing that moves the status.
    expect(tx.customerOrder.update).not.toHaveBeenCalled();
  });

  it('credits the purchase when it wins the claim', async () => {
    const { svc, tx } = makeService({ claimed: 1 });
    await svc.finalizeShopOrderAfterPayment('o1');
    expect(tx.storedWallet.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: { lifetimeSpentCents: { increment: 15_900 } },
      }),
    );
    expect(tx.customerOrder.findFirst).toHaveBeenCalled();
  });

  it('credits nothing when another caller claimed it first', async () => {
    // The order still read as pending_payment — the other caller had not
    // committed yet — so only the conditional update can tell them apart.
    const { svc, tx } = makeService({ claimed: 0 });
    await svc.finalizeShopOrderAfterPayment('o1');
    expect(tx.storedWallet.upsert).not.toHaveBeenCalled();
    expect(
      (svc as unknown as { productStock: { consumeForOrderLines: jest.Mock } })
        .productStock.consumeForOrderLines,
    ).not.toHaveBeenCalled();
    expect(
      (svc as unknown as { loyalty: { appendLedgerEntry: jest.Mock } }).loyalty
        .appendLedgerEntry,
    ).not.toHaveBeenCalled();
  });

  it('does nothing at all for an order that is already placed', async () => {
    const { svc, tx } = makeService({ claimed: 0, status: 'placed' });
    await svc.finalizeShopOrderAfterPayment('o1');
    expect(tx.customerOrder.updateMany).not.toHaveBeenCalled();
    expect(tx.storedWallet.upsert).not.toHaveBeenCalled();
  });
});

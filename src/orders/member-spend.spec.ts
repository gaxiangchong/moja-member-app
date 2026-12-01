import { SPEND_ORDER_STATUSES, receiptCountsAsSpend } from './member-spend';

describe('which orders count towards spend', () => {
  it('counts an order only once it is paid for', () => {
    expect(SPEND_ORDER_STATUSES).toEqual([
      'placed',
      'preparing',
      'ready',
      'completed',
    ]);
    expect(SPEND_ORDER_STATUSES).not.toContain('pending_payment');
    expect(SPEND_ORDER_STATUSES).not.toContain('cancelled');
  });
});

describe('which in-store receipts count towards spend', () => {
  it('counts an ordinary sale', () => {
    expect(receiptCountsAsSpend({ receiptType: 'SALE' }, null)).toBe(true);
    expect(receiptCountsAsSpend({ receiptType: 'sale' }, null)).toBe(true);
    // SalesPlay does not always send a type.
    expect(receiptCountsAsSpend({}, null)).toBe(true);
  });

  it('does not count the in-store settlement of one of our online orders', () => {
    // The order already counted when it was paid; counting the receipt too
    // would charge the member's total twice for one cake.
    expect(receiptCountsAsSpend({ receiptType: 'SALE' }, 'order-1')).toBe(
      false,
    );
  });

  it('does not count a receipt deleted in SalesPlay', () => {
    expect(receiptCountsAsSpend({ isDeleted: true }, null)).toBe(false);
  });

  it('does not count a void or a return', () => {
    expect(receiptCountsAsSpend({ receiptType: 'VOID' }, null)).toBe(false);
    expect(receiptCountsAsSpend({ receiptType: 'RETURN' }, null)).toBe(false);
  });
});

import { ORDER_STATUS } from './order-status';

/**
 * What counts towards a member's lifetime spend.
 *
 * Spend is the money a member has given us across both channels: paid online
 * orders and in-store SalesPlay receipts. One definition, used by the running
 * totals (`stored_wallets.lifetime_spent_cents`), by the recalculation that
 * repairs them, and by the per-member purchase history — so the number in the
 * customers list and the number in the member panel can never disagree.
 */

/** Statuses an online order only reaches once it has been paid for. */
export const SPEND_ORDER_STATUSES: string[] = [
  ORDER_STATUS.PLACED,
  ORDER_STATUS.PREPARING,
  ORDER_STATUS.READY,
  ORDER_STATUS.COMPLETED,
];

/** The parts of a parsed SalesPlay receipt the spend rule looks at. */
export type ReceiptSpendFacts = {
  isDeleted?: boolean;
  receiptType?: string | null;
};

/**
 * Whether an in-store receipt is a real sale that adds to the member's spend.
 *
 * Excluded: the in-store settlement of one of our own online orders (that order
 * already counted — otherwise it is counted twice), receipts deleted in
 * SalesPlay, and anything SalesPlay types as something other than a sale
 * (voids, returns). A refund arrives as a separate credit note and is not
 * deducted here, matching the points rule, which does not claw points back.
 */
export function receiptCountsAsSpend(
  receipt: ReceiptSpendFacts,
  originOnlineOrderId: string | null,
): boolean {
  if (originOnlineOrderId) return false;
  if (receipt.isDeleted) return false;
  const type = receipt.receiptType?.toUpperCase();
  return !type || type === 'SALE';
}

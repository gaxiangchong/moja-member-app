/**
 * Birthday voucher tenure gate.
 *
 * Membership is free, so without a gate someone can sign up during their
 * birthday month and spend a birthday voucher the same day, then never come
 * back. The gate makes a birthday voucher something a member has to have been
 * a member for: the account must be at least `minMembershipDays` old before
 * the voucher can be issued or spent.
 *
 * Admin-editable (Vouchers → Birthday eligibility), stored in `app_settings`.
 */

export type BirthdayGateSettings = {
  /** Days the account must exist before a birthday voucher counts. 0 = no gate. */
  minMembershipDays: number;
};

export const DEFAULT_BIRTHDAY_GATE: BirthdayGateSettings = {
  minMembershipDays: 90,
};

/** The gate switched off — only for code paths that deliberately skip it. */
export const NO_BIRTHDAY_GATE: BirthdayGateSettings = { minMembershipDays: 0 };

export const BIRTHDAY_GATE_LIMITS = { minDays: 0, maxDays: 365 } as const;

export class BirthdayGateSettingsError extends Error {}

function toInt(raw: unknown): number | null {
  const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  return typeof n === 'number' && Number.isInteger(n) ? n : null;
}

/** Validates admin input; throws with a message the admin can act on. */
export function normalizeBirthdayGate(input: unknown): BirthdayGateSettings {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<
    string,
    unknown
  >;
  const days = toInt(raw.minMembershipDays);
  if (
    days == null ||
    days < BIRTHDAY_GATE_LIMITS.minDays ||
    days > BIRTHDAY_GATE_LIMITS.maxDays
  ) {
    throw new BirthdayGateSettingsError(
      `Days as a member must be a whole number between ${BIRTHDAY_GATE_LIMITS.minDays} and ${BIRTHDAY_GATE_LIMITS.maxDays}.`,
    );
  }
  return { minMembershipDays: days };
}

/** The day the account is old enough, as a UTC instant. */
export function membershipGateOpensAt(
  memberSince: Date,
  minMembershipDays: number,
): Date {
  return new Date(memberSince.getTime() + minMembershipDays * 86_400_000);
}

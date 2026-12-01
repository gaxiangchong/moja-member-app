import {
  BIRTHDAY_GATE_LIMITS,
  BirthdayGateSettingsError,
  DEFAULT_BIRTHDAY_GATE,
  membershipGateOpensAt,
  normalizeBirthdayGate,
} from './birthday-gate';

describe('the birthday gate setting', () => {
  it('defaults to 90 days', () => {
    expect(DEFAULT_BIRTHDAY_GATE).toEqual({ minMembershipDays: 90 });
  });

  it('takes a whole number of days, as a number or a string', () => {
    expect(normalizeBirthdayGate({ minMembershipDays: 30 })).toEqual({
      minMembershipDays: 30,
    });
    expect(normalizeBirthdayGate({ minMembershipDays: '0' })).toEqual({
      minMembershipDays: 0,
    });
  });

  it('refuses anything that is not a whole number in range', () => {
    for (const bad of [
      {},
      { minMembershipDays: -1 },
      { minMembershipDays: BIRTHDAY_GATE_LIMITS.maxDays + 1 },
      { minMembershipDays: 7.5 },
      { minMembershipDays: 'ninety' },
      { minMembershipDays: null },
    ]) {
      expect(() => normalizeBirthdayGate(bad)).toThrow(
        BirthdayGateSettingsError,
      );
    }
  });

  it('works out the day the account is old enough', () => {
    expect(
      membershipGateOpensAt(new Date('2026-10-01T00:00:00Z'), 90).toISOString(),
    ).toBe('2026-12-30T00:00:00.000Z');
  });
});

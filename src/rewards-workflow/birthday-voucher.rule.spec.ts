import { BadRequestException } from '@nestjs/common';
import { NO_BIRTHDAY_GATE } from './birthday-gate';
import {
  assertBirthdayVoucherUsable,
  birthdayCampaignWindow,
  birthdayVoucherBlock,
  isBirthdayCampaign,
  membershipTenureBlock,
} from './birthday-voucher.rule';

const bday = (month: number, day: number) =>
  new Date(Date.UTC(1990, month - 1, day));
// 2026-10-01 08:00 in Malaysia.
const NOW = new Date('2026-10-01T00:00:00Z');

/** An account old enough for any gate used here. */
const LONG_STANDING = new Date('2020-01-01T00:00:00Z');
const GATE_90 = { minMembershipDays: 90 };

const member = (
  birthday: Date | null,
  memberSince: Date | null = LONG_STANDING,
) => ({
  birthday,
  memberSince,
});

const BIRTHDAY = {
  template: 'BIRTHDAY',
  autoCreditTrigger: 'BIRTHDAY',
  autoCreditThreshold: 30,
  voucherValidDays: 7,
};

describe('which campaigns count as birthday campaigns', () => {
  it('matches the template or the trigger', () => {
    expect(isBirthdayCampaign({ template: 'BIRTHDAY' })).toBe(true);
    expect(isBirthdayCampaign({ autoCreditTrigger: 'BIRTHDAY' })).toBe(true);
    expect(isBirthdayCampaign({ template: 'WELCOME' })).toBe(false);
    expect(isBirthdayCampaign(null)).toBe(false);
  });

  it('defaults to 30 days ahead and 7 after when the campaign sets neither', () => {
    expect(birthdayCampaignWindow({})).toEqual({ leadDays: 30, afterDays: 7 });
    expect(
      birthdayCampaignWindow({ autoCreditThreshold: 14, voucherValidDays: 30 }),
    ).toEqual({ leadDays: 14, afterDays: 30 });
  });
});

describe('using a birthday voucher', () => {
  it('is refused when the birthday is months away, and says when it opens', () => {
    const block = birthdayVoucherBlock(
      BIRTHDAY,
      member(bday(12, 21)),
      GATE_90,
      NOW,
    );
    expect(block).toMatchObject({
      code: 'BIRTHDAY_OUTSIDE_WINDOW',
      opensOn: '2026-11-21',
    });
    expect(block?.message).toContain('2026-11-21');
  });

  it('is refused when no birthday is on file', () => {
    expect(
      birthdayVoucherBlock(BIRTHDAY, member(null), GATE_90, NOW)?.code,
    ).toBe('BIRTHDAY_NOT_SET');
  });

  it('is allowed inside the window', () => {
    expect(
      birthdayVoucherBlock(BIRTHDAY, member(bday(10, 20)), GATE_90, NOW),
    ).toBeNull();
  });

  it('never gets in the way of other kinds of voucher', () => {
    expect(
      birthdayVoucherBlock(
        { template: 'WELCOME' },
        member(bday(12, 21), NOW),
        GATE_90,
        NOW,
      ),
    ).toBeNull();
    expect(
      birthdayVoucherBlock({ template: 'WELCOME' }, member(null), GATE_90, NOW),
    ).toBeNull();
  });

  it('throws the 400 the apps show the member', () => {
    expect(() =>
      assertBirthdayVoucherUsable(BIRTHDAY, member(bday(12, 21)), GATE_90, NOW),
    ).toThrow(BadRequestException);
    expect(() =>
      assertBirthdayVoucherUsable(BIRTHDAY, member(bday(10, 20)), GATE_90, NOW),
    ).not.toThrow();
  });
});

describe('the tenure gate', () => {
  it('refuses a member who signed up today, inside their birthday window', () => {
    const block = birthdayVoucherBlock(
      BIRTHDAY,
      member(bday(10, 20), NOW),
      GATE_90,
      NOW,
    );
    expect(block).toMatchObject({
      code: 'BIRTHDAY_TOO_NEW',
      opensOn: '2026-12-30',
    });
    expect(block?.message).toContain('90 days');
  });

  it('lets them through on the day the account is old enough', () => {
    // Signed up 90 days before NOW.
    const signedUp = new Date(NOW.getTime() - 90 * 86_400_000);
    expect(
      birthdayVoucherBlock(
        BIRTHDAY,
        member(bday(10, 20), signedUp),
        GATE_90,
        NOW,
      ),
    ).toBeNull();
    // One day short.
    expect(
      birthdayVoucherBlock(
        BIRTHDAY,
        member(bday(10, 20), new Date(signedUp.getTime() + 86_400_000)),
        GATE_90,
        NOW,
      )?.code,
    ).toBe('BIRTHDAY_TOO_NEW');
  });

  it('is off when the admin sets 0 days', () => {
    expect(
      birthdayVoucherBlock(
        BIRTHDAY,
        member(bday(10, 20), NOW),
        NO_BIRTHDAY_GATE,
        NOW,
      ),
    ).toBeNull();
    expect(membershipTenureBlock(NOW, NO_BIRTHDAY_GATE, NOW)).toBeNull();
  });

  it('fails closed when the caller did not load the signup date', () => {
    expect(membershipTenureBlock(null, GATE_90, NOW)?.code).toBe(
      'BIRTHDAY_TOO_NEW',
    );
    expect(membershipTenureBlock(null, NO_BIRTHDAY_GATE, NOW)).toBeNull();
  });

  it('is reported only once the birthday window is open', () => {
    // Too new AND months from their birthday: the window is the nearer reason.
    expect(
      birthdayVoucherBlock(BIRTHDAY, member(bday(12, 21), NOW), GATE_90, NOW)
        ?.code,
    ).toBe('BIRTHDAY_OUTSIDE_WINDOW');
  });
});

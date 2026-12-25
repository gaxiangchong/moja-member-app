import { BadRequestException } from '@nestjs/common';
import { shopCalendarYmd } from '../bento/bento-shop-date.util';
import { birthdayWindow } from '../common/birthday.util';
import {
  membershipGateOpensAt,
  type BirthdayGateSettings,
} from './birthday-gate';

/** How far ahead of the birthday a voucher is usable when a campaign sets no value. */
export const BIRTHDAY_DEFAULT_LEAD_DAYS = 30;
const BIRTHDAY_DEFAULT_AFTER_DAYS = 7;

type CampaignLike = {
  template?: string | null;
  autoCreditTrigger?: string | null;
  autoCreditThreshold?: number | null;
  voucherValidDays?: number | null;
};

/** The member facts the birthday rule is judged on. */
export type BirthdayMember = {
  birthday: Date | null;
  /** The account's `createdAt`; the tenure gate is measured from it. */
  memberSince: Date | null;
};

/** A birthday campaign is one made from the Birthday template or triggered by birthdays. */
export function isBirthdayCampaign(
  campaign: CampaignLike | null | undefined,
): boolean {
  return (
    campaign?.template === 'BIRTHDAY' ||
    campaign?.autoCreditTrigger === 'BIRTHDAY'
  );
}

/** Days before and after the birthday that the campaign's vouchers are usable. */
export function birthdayCampaignWindow(campaign: CampaignLike): {
  leadDays: number;
  afterDays: number;
} {
  return {
    leadDays:
      campaign.autoCreditThreshold && campaign.autoCreditThreshold > 0
        ? campaign.autoCreditThreshold
        : BIRTHDAY_DEFAULT_LEAD_DAYS,
    afterDays:
      campaign.voucherValidDays && campaign.voucherValidDays > 0
        ? campaign.voucherValidDays
        : BIRTHDAY_DEFAULT_AFTER_DAYS,
  };
}

export type BirthdayVoucherBlock = {
  code: 'BIRTHDAY_NOT_SET' | 'BIRTHDAY_OUTSIDE_WINDOW' | 'BIRTHDAY_TOO_NEW';
  message: string;
  /** `yyyy-mm-dd` the voucher becomes usable, when that is known. */
  opensOn?: string;
};

/**
 * Whether the account is old enough for a birthday voucher, or null when the
 * gate is off. A member with no `memberSince` fails the gate on purpose: it is
 * a caller that did not load `createdAt`, and letting it through would be a
 * silent bypass.
 */
export function membershipTenureBlock(
  memberSince: Date | null,
  gate: BirthdayGateSettings,
  now: Date = new Date(),
): BirthdayVoucherBlock | null {
  const days = gate.minMembershipDays;
  if (days <= 0) return null;
  if (!memberSince) {
    return {
      code: 'BIRTHDAY_TOO_NEW',
      message: `A birthday voucher needs ${days} days of membership.`,
    };
  }
  const opensAt = membershipGateOpensAt(memberSince, days);
  if (opensAt.getTime() <= now.getTime()) return null;
  const opensOn = shopCalendarYmd(opensAt);
  return {
    code: 'BIRTHDAY_TOO_NEW',
    message: `A birthday voucher needs ${days} days of membership. This account reaches that on ${opensOn}.`,
    opensOn,
  };
}

/**
 * Why a birthday voucher cannot be used right now, or null when it can (or when
 * the campaign is not a birthday one). Birthday vouchers are only meant for the
 * stretch around the member's birthday, so a member whose birthday is months
 * away — or who has not given one — must not be able to spend it. On top of
 * that the account has to be old enough (the admin-set tenure gate), so signing
 * up during your birthday month does not earn one the same day.
 */
export function birthdayVoucherBlock(
  campaign: CampaignLike | null | undefined,
  member: BirthdayMember,
  gate: BirthdayGateSettings,
  now: Date = new Date(),
): BirthdayVoucherBlock | null {
  if (!campaign || !isBirthdayCampaign(campaign)) return null;
  const { leadDays, afterDays } = birthdayCampaignWindow(campaign);
  if (!member.birthday) {
    return {
      code: 'BIRTHDAY_NOT_SET',
      message:
        'Add your birthday to your profile to use this birthday voucher.',
    };
  }
  const window = birthdayWindow(member.birthday, leadDays, afterDays, now);
  if (!window.open) {
    return {
      code: 'BIRTHDAY_OUTSIDE_WINDOW',
      message: `This birthday voucher can be used from ${window.opensOn} — ${leadDays} days before your birthday.`,
      opensOn: window.opensOn,
    };
  }
  return membershipTenureBlock(member.memberSince, gate, now);
}

/** Throws the 400 the apps show to the member when the voucher is not usable yet. */
export function assertBirthdayVoucherUsable(
  campaign: CampaignLike | null | undefined,
  member: BirthdayMember,
  gate: BirthdayGateSettings,
  now: Date = new Date(),
): void {
  const block = birthdayVoucherBlock(campaign, member, gate, now);
  if (block) throw new BadRequestException(block);
}

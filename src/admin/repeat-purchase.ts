import { shopCalendarYmd } from '../bento/bento-shop-date.util';

/**
 * Whether members come back — the number that says if the loyalty programme is
 * working at all. A shop can look healthy on takings while every sale is a
 * first and last visit.
 *
 * A "visit" is a day a member bought something, in store or online. Two
 * receipts on one day are one visit: a split bill at the counter is not the
 * member coming back.
 */

const DAY_MS = 86_400_000;

/** How long a first-time buyer is given to return before we judge them. */
export const RETURN_WINDOW_DAYS = 90;

/** Cohort months shown, newest first. */
const MAX_COHORTS = 12;

export type PurchaseEvent = { customerId: string; occurredAt: Date };
export type RepeatMemberFacts = { customerId: string; signupAt: Date };

export type RepeatPurchaseReport = {
  buyers: number;
  /** Bought on exactly one day. */
  once: number;
  twice: number;
  threePlus: number;
  /** Share of buyers who came back at least once, 0–100. */
  repeatRatePercent: number;
  /** Days from first visit to second, for those who returned. */
  medianDaysToReturn: number | null;
  returnWindows: { key: string; label: string; members: number }[];
  cohorts: {
    /** Signup month, `yyyy-mm`. */
    month: string;
    members: number;
    buyers: number;
    /**
     * Buyers whose first visit was long enough ago to have had the full window
     * to return. Everyone else is still inside it and cannot be judged yet.
     */
    judged: number;
    returned: number;
    returnRatePercent: number | null;
  }[];
};

const RETURN_BANDS = [
  { key: 'week', label: 'Within a week', maxDays: 7 },
  { key: 'month', label: 'Within a month', maxDays: 30 },
  { key: 'quarter', label: 'Within three months', maxDays: 90 },
  { key: 'later', label: 'Later than that', maxDays: null },
] as const;

function median(sorted: number[]): number | null {
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function percent(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}

/** Midnight of the shop day a purchase falls on, as a UTC instant. */
function visitDayMs(at: Date): number {
  return Date.parse(`${shopCalendarYmd(at)}T00:00:00Z`);
}

export function buildRepeatPurchaseReport(input: {
  members: RepeatMemberFacts[];
  purchases: PurchaseEvent[];
  now?: Date;
}): RepeatPurchaseReport {
  const now = input.now ?? new Date();
  const visitDays = new Map<string, Set<number>>();
  for (const p of input.purchases) {
    const days = visitDays.get(p.customerId) ?? new Set<number>();
    days.add(visitDayMs(p.occurredAt));
    visitDays.set(p.customerId, days);
  }

  let once = 0;
  let twice = 0;
  let threePlus = 0;
  const gaps: number[] = [];
  const bandCounts = new Map<string, number>(
    RETURN_BANDS.map((b) => [b.key, 0]),
  );
  /** customerId → first visit, and the gap to the second when there is one. */
  const firstVisit = new Map<
    string,
    { atMs: number; gapDays: number | null }
  >();

  for (const [customerId, days] of visitDays) {
    const sorted = [...days].sort((a, b) => a - b);
    if (sorted.length === 1) once++;
    else if (sorted.length === 2) twice++;
    else threePlus++;

    let gapDays: number | null = null;
    if (sorted.length >= 2) {
      gapDays = Math.round((sorted[1] - sorted[0]) / DAY_MS);
      gaps.push(gapDays);
      const band =
        RETURN_BANDS.find((b) => b.maxDays !== null && gapDays! <= b.maxDays) ??
        RETURN_BANDS[RETURN_BANDS.length - 1];
      bandCounts.set(band.key, (bandCounts.get(band.key) ?? 0) + 1);
    }
    firstVisit.set(customerId, { atMs: sorted[0], gapDays });
  }

  const buyers = visitDays.size;
  gaps.sort((a, b) => a - b);

  // Cohorts: everyone who signed up in a month, and how many of that month's
  // buyers came back inside the window. A buyer whose first visit is more
  // recent than the window has not had the chance yet, so they are left out of
  // the rate rather than counted as a failure.
  const byMonth = new Map<
    string,
    { members: number; buyers: number; judged: number; returned: number }
  >();
  for (const m of input.members) {
    const month = shopCalendarYmd(m.signupAt).slice(0, 7);
    const row = byMonth.get(month) ?? {
      members: 0,
      buyers: 0,
      judged: 0,
      returned: 0,
    };
    row.members++;
    const first = firstVisit.get(m.customerId);
    if (first) {
      row.buyers++;
      const matured = now.getTime() - first.atMs >= RETURN_WINDOW_DAYS * DAY_MS;
      const returnedInWindow =
        first.gapDays !== null && first.gapDays <= RETURN_WINDOW_DAYS;
      // Someone who already came back is judged whenever they did it.
      if (matured || returnedInWindow) {
        row.judged++;
        if (returnedInWindow) row.returned++;
      }
    }
    byMonth.set(month, row);
  }

  const cohorts = [...byMonth.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, MAX_COHORTS)
    .map(([month, r]) => ({
      month,
      members: r.members,
      buyers: r.buyers,
      judged: r.judged,
      returned: r.returned,
      returnRatePercent: r.judged > 0 ? percent(r.returned, r.judged) : null,
    }));

  return {
    buyers,
    once,
    twice,
    threePlus,
    repeatRatePercent: percent(twice + threePlus, buyers),
    medianDaysToReturn: median(gaps),
    returnWindows: RETURN_BANDS.map((b) => ({
      key: b.key,
      label: b.label,
      members: bandCounts.get(b.key) ?? 0,
    })),
    cohorts,
  };
}

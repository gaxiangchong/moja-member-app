import {
  buildRepeatPurchaseReport,
  type PurchaseEvent,
  type RepeatMemberFacts,
} from './repeat-purchase';

const NOW = new Date('2026-12-01T00:00:00Z');
const day = (ymd: string) => new Date(`${ymd}T06:00:00Z`);

const member = (customerId: string, signup: string): RepeatMemberFacts => ({
  customerId,
  signupAt: day(signup),
});
const bought = (customerId: string, ymd: string): PurchaseEvent => ({
  customerId,
  occurredAt: day(ymd),
});

const run = (members: RepeatMemberFacts[], purchases: PurchaseEvent[]) =>
  buildRepeatPurchaseReport({ members, purchases, now: NOW });

describe('how often members come back', () => {
  it('counts buyers by how many days they bought on', () => {
    const report = run(
      [
        member('a', '2026-01-10'),
        member('b', '2026-01-10'),
        member('c', '2026-01-10'),
      ],
      [
        bought('a', '2026-02-01'),
        bought('b', '2026-02-01'),
        bought('b', '2026-03-01'),
        bought('c', '2026-02-01'),
        bought('c', '2026-03-01'),
        bought('c', '2026-04-01'),
      ],
    );
    expect(report).toMatchObject({
      buyers: 3,
      once: 1,
      twice: 1,
      threePlus: 1,
      repeatRatePercent: 67,
    });
  });

  it('treats two purchases on one day as one visit, not a return', () => {
    // A split bill at the counter is not the member coming back.
    const report = run(
      [member('a', '2026-01-10')],
      [bought('a', '2026-02-01'), bought('a', '2026-02-01')],
    );
    expect(report).toMatchObject({ buyers: 1, once: 1, twice: 0 });
    expect(report.medianDaysToReturn).toBeNull();
  });

  it('measures the gap from the first visit to the second', () => {
    const report = run(
      [member('a', '2026-01-01'), member('b', '2026-01-01')],
      [
        bought('a', '2026-02-01'),
        bought('a', '2026-02-11'), // 10 days
        bought('b', '2026-02-01'),
        bought('b', '2026-03-03'), // 30 days
      ],
    );
    expect(report.medianDaysToReturn).toBe(20);
    const windows = Object.fromEntries(
      report.returnWindows.map((w) => [w.key, w.members]),
    );
    expect(windows).toEqual({ week: 0, month: 2, quarter: 0, later: 0 });
  });

  it('counts a return later than three months in its own band', () => {
    const report = run(
      [member('a', '2026-01-01')],
      [bought('a', '2026-02-01'), bought('a', '2026-08-01')],
    );
    expect(report.returnWindows.find((w) => w.key === 'later')?.members).toBe(
      1,
    );
  });

  it('says nothing rather than zero when no one has bought', () => {
    const report = run([member('a', '2026-01-01')], []);
    expect(report).toMatchObject({ buyers: 0, repeatRatePercent: 0 });
    expect(report.medianDaysToReturn).toBeNull();
  });
});

describe('signup cohorts', () => {
  it('groups members by the month they joined', () => {
    const report = run(
      [
        member('a', '2026-01-10'),
        member('b', '2026-01-20'),
        member('c', '2026-02-05'),
      ],
      [bought('a', '2026-01-15'), bought('a', '2026-01-20')],
    );
    const jan = report.cohorts.find((c) => c.month === '2026-01');
    expect(jan).toMatchObject({
      members: 2,
      buyers: 1,
      judged: 1,
      returned: 1,
    });
    expect(report.cohorts.find((c) => c.month === '2026-02')).toMatchObject({
      members: 1,
      buyers: 0,
      returnRatePercent: null,
    });
  });

  it('leaves a first-time buyer out of the rate until the window has passed', () => {
    // Bought for the first time a week ago: they have not failed to return,
    // they have not had the chance. Counting them would drag the month down.
    const report = run(
      [member('a', '2026-11-01')],
      [bought('a', '2026-11-24')],
    );
    const nov = report.cohorts.find((c) => c.month === '2026-11');
    expect(nov).toMatchObject({
      buyers: 1,
      judged: 0,
      returnRatePercent: null,
    });
  });

  it('judges a buyer whose window has passed without a return', () => {
    const report = run(
      [member('a', '2026-01-01')],
      [bought('a', '2026-02-01')],
    );
    expect(report.cohorts[0]).toMatchObject({
      buyers: 1,
      judged: 1,
      returned: 0,
      returnRatePercent: 0,
    });
  });

  it('judges someone who came back quickly, window passed or not', () => {
    const report = run(
      [member('a', '2026-11-01')],
      [bought('a', '2026-11-20'), bought('a', '2026-11-25')],
    );
    expect(report.cohorts[0]).toMatchObject({
      judged: 1,
      returned: 1,
      returnRatePercent: 100,
    });
  });

  it('shows the newest months first', () => {
    const report = run(
      [
        member('a', '2026-01-01'),
        member('b', '2026-03-01'),
        member('c', '2026-02-01'),
      ],
      [],
    );
    expect(report.cohorts.map((c) => c.month)).toEqual([
      '2026-03',
      '2026-02',
      '2026-01',
    ]);
  });
});

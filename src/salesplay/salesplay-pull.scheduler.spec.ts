import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { ReportingSettingsService } from '../admin/reporting-settings.service';
import {
  SalesplayPullService,
  startOfTodayMyt,
} from './salesplay-pull.service';
import { SalesplayService } from './salesplay.service';
import { SalesplayWebhookService } from './salesplay-webhook.service';

function configWith(values: Record<string, string>): ConfigService {
  return {
    get: (k: string) => values[k],
    getOrThrow: (k: string) => {
      if (values[k] == null) throw new Error(`missing ${k}`);
      return values[k];
    },
  } as unknown as ConfigService;
}

function makeService(
  env: Record<string, string>,
  lastPulledAt: Date | null,
): { service: SalesplayPullService; findUnique: jest.Mock } {
  const findUnique = jest
    .fn()
    .mockResolvedValue(
      lastPulledAt ? { lastPulledAt, lastWebhookAt: null } : null,
    );
  const prisma = {
    salesplaySyncState: { findUnique },
  } as unknown as PrismaService;
  const salesplay = { isConfigured: () => true } as unknown as SalesplayService;
  const webhook = {} as unknown as SalesplayWebhookService;
  const reporting = {
    getSalesStartDate: () => null,
  } as unknown as ReportingSettingsService;

  return {
    service: new SalesplayPullService(
      configWith(env),
      prisma,
      salesplay,
      webhook,
      reporting,
    ),
    findUnique,
  };
}

const ON = { SALESPLAY_RECONCILE_ENABLED: 'true' };

describe('startOfTodayMyt', () => {
  /** The MYT wall clock at an instant, read independently of the code above. */
  function wallClockMyt(d: Date): string {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kuala_Lumpur',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(d);
  }

  it('lands exactly on midnight in Malaysia', () => {
    // The bug this replaces returned 08:00 MYT, so "today" began eight hours
    // late and the daily gate reopened every tick until morning.
    expect(wallClockMyt(startOfTodayMyt())).toBe('00:00:00');
  });

  it('is the most recent such midnight, never a future one', () => {
    const start = startOfTodayMyt().getTime();
    expect(start).toBeLessThanOrEqual(Date.now());
    expect(Date.now() - start).toBeLessThan(24 * 60 * 60 * 1000);
  });
});

describe('reconcileTick', () => {
  const realEnv = process.env.NODE_ENV;
  beforeAll(() => {
    // The tick short-circuits under NODE_ENV=test so jest runs never call out.
    process.env.NODE_ENV = 'development';
  });
  afterAll(() => {
    process.env.NODE_ENV = realEnv;
  });

  it('does nothing while the scheduled reconcile is switched off', async () => {
    const { service, findUnique } = makeService({}, null);
    const spy = jest.spyOn(service, 'reconcile').mockResolvedValue({} as never);
    await service.reconcileTick();
    expect(findUnique).not.toHaveBeenCalled();
    expect(spy).not.toHaveBeenCalled();
  });

  it('pulls immediately when nothing has ever been pulled', async () => {
    const { service } = makeService(ON, null);
    const spy = jest.spyOn(service, 'reconcile').mockResolvedValue({} as never);
    await service.reconcileTick();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('skips the tick once today (MYT) has already been reconciled', async () => {
    const { service } = makeService(
      ON,
      new Date(startOfTodayMyt().getTime() + 60_000),
    );
    const spy = jest.spyOn(service, 'reconcile').mockResolvedValue({} as never);
    await service.reconcileTick();
    expect(spy).not.toHaveBeenCalled();
  });

  it('pulls on the first tick of a new MYT day', async () => {
    // Yesterday's run, a minute before the local day rolled over.
    const { service } = makeService(
      ON,
      new Date(startOfTodayMyt().getTime() - 60_000),
    );
    const spy = jest.spyOn(service, 'reconcile').mockResolvedValue({} as never);
    await service.reconcileTick();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('does not re-run through the small hours after a midnight pull', async () => {
    // The regression this guards. startOfTodayMyt() used to return 08:00 MYT,
    // so a run at 00:05 was not "today" yet and every 5-minute tick pulled
    // again until morning: 96 reconciles a night instead of one, which is the
    // traffic SalesPlay's rate-limit warning was about.
    //
    // The clock is pinned to literal UTC instants rather than derived from
    // startOfTodayMyt(), so this cannot agree with the arithmetic it tests.
    // MYT is UTC+8 all year: 16:05Z is 00:05 the next morning in Malaysia.
    const fivePastMidnightMyt = new Date('2026-03-09T16:05:00.000Z');
    jest.useFakeTimers({ now: fivePastMidnightMyt.getTime() });
    try {
      const { service } = makeService(ON, fivePastMidnightMyt);
      const spy = jest
        .spyOn(service, 'reconcile')
        .mockResolvedValue({} as never);

      for (const laterZ of [
        '2026-03-09T16:10:00.000Z', // 00:10 MYT
        '2026-03-09T18:00:00.000Z', // 02:00 MYT
        '2026-03-09T23:30:00.000Z', // 07:30 MYT — the old gate still gaped here
      ]) {
        jest.setSystemTime(Date.parse(laterZ));
        await service.reconcileTick();
      }

      expect(spy).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('swallows pull errors so one bad tick cannot kill the schedule', async () => {
    const { service } = makeService(ON, null);
    jest
      .spyOn(service, 'reconcile')
      .mockRejectedValue(new Error('SalesPlay 500'));
    await expect(service.reconcileTick()).resolves.toBeUndefined();
  });
});

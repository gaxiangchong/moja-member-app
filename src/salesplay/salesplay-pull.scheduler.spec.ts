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

describe('reconcile interval', () => {
  it('defaults to daily, because webhooks are the real-time path', () => {
    const { service } = makeService(ON, null);
    expect(service.reconcileIntervalHours()).toBe(24);
  });

  it('honours an explicit interval at or above the floor', () => {
    expect(
      makeService(
        { ...ON, SALESPLAY_RECONCILE_INTERVAL_HOURS: '6' },
        null,
      ).service.reconcileIntervalHours(),
    ).toBe(6);
  });

  it('clamps anything under an hour to the floor', () => {
    // Fine-grained polling is what drew SalesPlay's rate-limit warning, so an
    // environment asking for it is overruled rather than obeyed.
    for (const v of ['0.5', '0.01']) {
      expect(
        makeService(
          { ...ON, SALESPLAY_RECONCILE_INTERVAL_HOURS: v },
          null,
        ).service.reconcileIntervalHours(),
      ).toBe(1);
    }
  });

  it('falls back to daily for nonsense or non-positive values', () => {
    for (const v of ['abc', '0', '-3', '']) {
      expect(
        makeService(
          { ...ON, SALESPLAY_RECONCILE_INTERVAL_HOURS: v },
          null,
        ).service.reconcileIntervalHours(),
      ).toBe(24);
    }
  });
});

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

  it('skips a tick when the last pull is younger than the interval', async () => {
    // Two hours ago, daily interval -> not due. Under the old hourly default
    // this would have pulled, which is the traffic SalesPlay complained of.
    const { service } = makeService(ON, new Date(Date.now() - 2 * 3600_000));
    const spy = jest.spyOn(service, 'reconcile').mockResolvedValue({} as never);
    await service.reconcileTick();
    expect(spy).not.toHaveBeenCalled();
  });

  it('pulls once the interval has elapsed', async () => {
    // 25 hours ago, daily interval -> due. The 5-minute tick exists so this
    // lands promptly rather than drifting a whole extra poll period.
    const { service } = makeService(ON, new Date(Date.now() - 25 * 3600_000));
    const spy = jest.spyOn(service, 'reconcile').mockResolvedValue({} as never);
    await service.reconcileTick();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('respects a shorter configured interval, down to the floor', async () => {
    const env = { ...ON, SALESPLAY_RECONCILE_INTERVAL_HOURS: '2' };
    const { service } = makeService(env, new Date(Date.now() - 3 * 3600_000));
    const spy = jest.spyOn(service, 'reconcile').mockResolvedValue({} as never);
    await service.reconcileTick();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('swallows pull errors so one bad tick cannot kill the schedule', async () => {
    const { service } = makeService(ON, null);
    jest
      .spyOn(service, 'reconcile')
      .mockRejectedValue(new Error('SalesPlay 500'));
    await expect(service.reconcileTick()).resolves.toBeUndefined();
  });
});

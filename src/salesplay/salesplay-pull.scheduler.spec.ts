import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { ReportingSettingsService } from '../admin/reporting-settings.service';
import { SalesplayPullService } from './salesplay-pull.service';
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

/** UTC-midnight Date for the current Asia/Kuala_Lumpur calendar day. */
function startOfTodayMyt(): Date {
  const shifted = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return new Date(
    Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      shifted.getUTCDate(),
    ),
  );
}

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

  it('swallows pull errors so one bad tick cannot kill the schedule', async () => {
    const { service } = makeService(ON, null);
    jest
      .spyOn(service, 'reconcile')
      .mockRejectedValue(new Error('SalesPlay 500'));
    await expect(service.reconcileTick()).resolves.toBeUndefined();
  });
});

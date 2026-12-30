import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { SalesplayService } from './salesplay.service';

/** Minimal ConfigService backed by a plain map. */
function configWith(values: Record<string, string>): ConfigService {
  return {
    get: (k: string) => values[k],
    getOrThrow: (k: string) => {
      if (values[k] == null) throw new Error(`missing ${k}`);
      return values[k];
    },
  } as unknown as ConfigService;
}

/** Prisma stub — these tests use the static-token path, which never hits it. */
const prismaStub = {
  appSetting: {
    findUnique: jest.fn().mockResolvedValue(null),
    upsert: jest.fn().mockResolvedValue(null),
  },
} as unknown as PrismaService;

const ENABLED = { SALESPLAY_ENABLED: '1', SALESPLAY_ACCESS_TOKEN: 'tok' };

/**
 * Stubs the GET-with-JSON-body transport. SalesPlay reads list filters from a
 * raw JSON body on GET requests (per its official Postman collection), so the
 * service bypasses fetch() — tests hook the transport method instead.
 */
type TransportReply = {
  status: number;
  text: string;
  headers: Record<string, string | string[] | undefined>;
};

function spyTransport(svc: SalesplayService): jest.SpyInstance {
  return jest.spyOn(
    svc as unknown as {
      getWithJsonBody: (...args: unknown[]) => Promise<TransportReply>;
    },
    'getWithJsonBody',
  );
}

function mockTransport(
  svc: SalesplayService,
  body: unknown,
  status = 200,
): jest.SpyInstance {
  return spyTransport(svc).mockResolvedValue({
    status,
    text: JSON.stringify(body),
    headers: {},
  });
}

/** Replies in order, one per call. */
function mockTransportSequence(
  svc: SalesplayService,
  replies: Array<Partial<TransportReply> & { status: number }>,
): jest.SpyInstance {
  const spy = spyTransport(svc);
  for (const r of replies) {
    spy.mockResolvedValueOnce({
      status: r.status,
      text: r.text ?? '{}',
      headers: r.headers ?? {},
    });
  }
  return spy;
}

/**
 * SalesPlay allows 300 requests per 300 seconds and answers 429 beyond that.
 * Three callers read lists, and before this they paginated as fast as the
 * network allowed — which is what prompted SalesPlay's warning. These cover
 * the gate that now gets in the way.
 */
describe('SalesplayService list rate limiting', () => {
  afterEach(() => jest.restoreAllMocks());

  const PACED = { ...ENABLED, SALESPLAY_MIN_REQUEST_INTERVAL_MS: '60' };

  it('defaults to just over one request a second', () => {
    const svc = new SalesplayService(configWith(ENABLED), prismaStub);
    expect(svc.listMinIntervalMs()).toBe(1100);
  });

  it('spaces consecutive list requests by the configured gap', async () => {
    const svc = new SalesplayService(configWith(PACED), prismaStub);
    mockTransport(svc, { receipts: [] });

    const startedAt = Date.now();
    await svc.getReceiptsPage({});
    await svc.getReceiptsPage({});
    await svc.getReceiptsPage({});

    // Three requests means two gaps; allow a little timer slack.
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(110);
  });

  it('paces requests made concurrently, not just sequential ones', async () => {
    const svc = new SalesplayService(configWith(PACED), prismaStub);
    mockTransport(svc, { receipts: [] });

    const startedAt = Date.now();
    await Promise.all([
      svc.getReceiptsPage({}),
      svc.getReceiptsPage({}),
      svc.getCreditNotesPage({}),
    ]);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(110);
  });

  it('waits out a 429 and retries', async () => {
    const svc = new SalesplayService(configWith(PACED), prismaStub);
    const spy = mockTransportSequence(svc, [
      { status: 429 },
      {
        status: 200,
        text: JSON.stringify({ receipts: [{ receipt_id: 'R1' }] }),
      },
    ]);

    const page = await svc.getReceiptsPage({});
    expect(spy).toHaveBeenCalledTimes(2);
    expect(page).toEqual({ items: [{ receipt_id: 'R1' }], nextCursor: null });
  });

  it('honours Retry-After when SalesPlay sends one', async () => {
    const svc = new SalesplayService(configWith(PACED), prismaStub);
    mockTransportSequence(svc, [
      { status: 429, headers: { 'retry-after': '0.2' } },
      { status: 200, text: JSON.stringify({ receipts: [] }) },
    ]);

    const startedAt = Date.now();
    await svc.getReceiptsPage({});
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(180);
  });

  it('gives up rather than hammering when 429 keeps coming', async () => {
    const svc = new SalesplayService(
      configWith({ ...ENABLED, SALESPLAY_MIN_REQUEST_INTERVAL_MS: '1' }),
      prismaStub,
    );
    const spy = spyTransport(svc).mockResolvedValue({
      status: 429,
      text: 'rate limited',
      headers: {},
    });

    expect(await svc.getReceiptsPage({})).toBeNull();
    // The first attempt plus a bounded number of retries, then it stops.
    expect(spy).toHaveBeenCalledTimes(4);
  });
});

describe('SalesplayService.getReceiptsPage', () => {
  afterEach(() => jest.restoreAllMocks());

  it('returns empty when SalesPlay is not configured (no API call)', async () => {
    const svc = new SalesplayService(configWith({}), prismaStub);
    const spy = mockTransport(svc, {});
    expect(await svc.getReceiptsPage({})).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it('extracts items and forward cursor from a { receipts, next_cursor } envelope', async () => {
    const svc = new SalesplayService(configWith(ENABLED), prismaStub);
    mockTransport(svc, {
      receipts: [{ receipt_id: 'R1' }, { receipt_id: 'R2' }],
      next_cursor: 'CURSOR-2',
    });
    const page = await svc.getReceiptsPage({});
    expect(page).toEqual({
      items: [{ receipt_id: 'R1' }, { receipt_id: 'R2' }],
      nextCursor: 'CURSOR-2',
    });
  });

  it('handles a { success: { receipts }, paging: { next } } envelope', async () => {
    const svc = new SalesplayService(configWith(ENABLED), prismaStub);
    mockTransport(svc, {
      success: { receipts: [{ receipt_id: 'R3' }] },
      paging: { next: 'C3' },
    });
    const page = await svc.getReceiptsPage({});
    expect(page?.items).toHaveLength(1);
    expect(page?.nextCursor).toBe('C3');
  });

  it('treats a missing cursor as the last page', async () => {
    const svc = new SalesplayService(configWith(ENABLED), prismaStub);
    mockTransport(svc, { receipts: [{ receipt_id: 'R4' }] });
    const page = await svc.getReceiptsPage({});
    expect(page?.nextCursor).toBeNull();
  });

  it('returns null (not throw) on an HTTP error', async () => {
    const svc = new SalesplayService(configWith(ENABLED), prismaStub);
    mockTransport(svc, { error: 'nope' }, 500);
    expect(await svc.getReceiptsPage({})).toBeNull();
  });

  it('sends the filters in the JSON body of the request', async () => {
    const svc = new SalesplayService(
      configWith({ ...ENABLED, SALESPLAY_SHOP_ID: 'SHOP-9' }),
      prismaStub,
    );
    const spy = mockTransport(svc, { receipts: [] });
    await svc.getReceiptsPage({
      cursor: 'CUR',
      fromDate: '2026-01-01 00:00:00',
      limit: 100,
    });
    const [url, , body] = spy.mock.calls[0] as [
      string,
      string,
      Record<string, string>,
    ];
    expect(url).toContain('/receipts');
    expect(body.limit).toBe('100');
    expect(body.cursor).toBe('CUR');
    expect(body.created_at_min).toBe('2026-01-01 00:00:00');
    expect(body.shop_id).toBe('SHOP-9');
    expect(typeof body.created_at_max).toBe('string');
  });

  it('pulls credit notes from /credit_note_and_refund', async () => {
    const svc = new SalesplayService(configWith(ENABLED), prismaStub);
    const spy = mockTransport(svc, { credit_notes: [] });
    await svc.getCreditNotesPage({});
    const [url] = spy.mock.calls[0] as [string];
    expect(url).toContain('/credit_note_and_refund');
  });
});

describe('SalesplayService.pushOnlineOrder', () => {
  afterEach(() => jest.restoreAllMocks());

  const ONLINE_ENABLED = { ...ENABLED, SALESPLAY_SHOP_ID: 'SHOP-1' };

  const orderInput = (
    lines: {
      productId: string;
      salesplayProductCode?: string | null;
    }[],
  ) => ({
    orderId: 'order-1',
    orderNumber: 1001,
    totalCents: 16800,
    placedAt: new Date('2026-07-01T04:00:00Z'),
    fulfillmentSummaryLines: [],
    lines: lines.map((l) => ({
      productId: l.productId,
      name: 'Burnt Basque Cheesecake',
      variantLabel: null,
      unitPriceCents: 16800,
      qty: 1,
      salesplayProductCode: l.salesplayProductCode,
    })),
    customer: { displayName: 'Test Member', phoneE164: '+60123456789', email: null },
  });

  function mockFetch() {
    const spy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      text: async () =>
        JSON.stringify({ success: { system_unique_id: 'SP-1' } }),
    } as unknown as Response);
    return spy;
  }

  it('sends the mapped SalesPlay product code as product_code', async () => {
    const svc = new SalesplayService(configWith(ONLINE_ENABLED), prismaStub);
    const spy = mockFetch();
    await svc.pushOnlineOrder(
      orderInput([{ productId: 'wc-basque', salesplayProductCode: 'SP-BASQUE' }]),
    );
    const payload = JSON.parse(
      (spy.mock.calls[0][1] as RequestInit).body as string,
    );
    expect(payload.order_items[0].product_code).toBe('SP-BASQUE');
  });

  it('falls back to the catalog product id when no SalesPlay code is mapped', async () => {
    const svc = new SalesplayService(configWith(ONLINE_ENABLED), prismaStub);
    const spy = mockFetch();
    await svc.pushOnlineOrder(
      orderInput([{ productId: 'wc-basque', salesplayProductCode: null }]),
    );
    const payload = JSON.parse(
      (spy.mock.calls[0][1] as RequestInit).body as string,
    );
    expect(payload.order_items[0].product_code).toBe('wc-basque');
  });
});

import { ConfigService } from '@nestjs/config';
import { generateKeyPairSync } from 'node:crypto';
import { PushService } from './push.service';

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

function configFrom(values: Record<string, string>): ConfigService {
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}

/** A service account whose key really signs, so the JWT step is exercised. */
function account(extra: Record<string, string> = {}) {
  return {
    FCM_PROJECT_ID: 'moja-test',
    FCM_CLIENT_EMAIL: 'push@moja-test.iam.gserviceaccount.com',
    FCM_PRIVATE_KEY: PEM,
    ...extra,
  };
}

type FetchCall = { url: string; init: RequestInit };

/**
 * Answers the OAuth token request, then each FCM send with the next queued
 * reply. Returns the calls for inspection.
 */
function mockFetch(sendReplies: Array<{ status: number; body?: string }>) {
  const calls: FetchCall[] = [];
  const queue = [...sendReplies];
  global.fetch = jest.fn((url: unknown, init: unknown) => {
    calls.push({ url: String(url), init: init as RequestInit });
    if (String(url).includes('oauth2.googleapis.com')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({ access_token: 'at-123', expires_in: 3600 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    }
    const next = queue.shift() ?? { status: 200 };
    return Promise.resolve(
      new Response(next.body ?? '{}', { status: next.status }),
    );
  }) as unknown as typeof fetch;
  return calls;
}

describe('PushService', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  describe('configuration', () => {
    it('is off when no service account is set', () => {
      expect(new PushService(configFrom({})).isConfigured()).toBe(false);
    });

    it('is off when only some of the three fields are set', () => {
      const svc = new PushService(configFrom({ FCM_PROJECT_ID: 'moja-test' }));
      expect(svc.isConfigured()).toBe(false);
    });

    it('reads the downloaded service-account JSON', () => {
      const json = JSON.stringify({
        project_id: 'moja-test',
        client_email: 'push@moja-test.iam.gserviceaccount.com',
        private_key: PEM,
      });
      const svc = new PushService(
        configFrom({ FCM_SERVICE_ACCOUNT_JSON: json }),
      );
      expect(svc.isConfigured()).toBe(true);
    });

    it('reads that JSON base64-encoded, as a host env var usually holds it', () => {
      const json = JSON.stringify({
        project_id: 'moja-test',
        client_email: 'push@moja-test.iam.gserviceaccount.com',
        private_key: PEM,
      });
      const svc = new PushService(
        configFrom({
          FCM_SERVICE_ACCOUNT_JSON: Buffer.from(json).toString('base64'),
        }),
      );
      expect(svc.isConfigured()).toBe(true);
    });

    it('sends nothing when it is not configured', async () => {
      const calls = mockFetch([]);
      const svc = new PushService(configFrom({}));

      await expect(svc.send(['tok-a'], msg())).resolves.toEqual({
        sent: 0,
        staleTokens: [],
      });
      expect(calls).toHaveLength(0);
    });
  });

  describe('sending', () => {
    it('posts one FCM request per token, with the tap payload', async () => {
      const calls = mockFetch([{ status: 200 }, { status: 200 }]);
      const svc = new PushService(configFrom(account()));

      const result = await svc.send(['tok-a', 'tok-b'], msg());

      expect(result).toEqual({ sent: 2, staleTokens: [] });
      const sends = calls.filter((c) => c.url.includes('fcm.googleapis.com'));
      expect(sends).toHaveLength(2);
      expect(sends[0].url).toContain('/v1/projects/moja-test/messages:send');
      const body = JSON.parse(sends[0].init.body as string) as {
        message: Record<string, unknown>;
      };
      expect(body.message).toMatchObject({
        token: 'tok-a',
        notification: { title: 'Order #42 is ready', body: 'Come and get it.' },
        data: { tab: 'orders', orderNumber: '42' },
      });
    });

    it('mints the access token once for a batch', async () => {
      const calls = mockFetch([{ status: 200 }, { status: 200 }]);
      const svc = new PushService(configFrom(account()));

      await svc.send(['tok-a', 'tok-b'], msg());

      const tokenCalls = calls.filter((c) =>
        c.url.includes('oauth2.googleapis.com'),
      );
      expect(tokenCalls).toHaveLength(1);
    });

    it('reuses the cached access token across sends', async () => {
      const calls = mockFetch([{ status: 200 }, { status: 200 }]);
      const svc = new PushService(configFrom(account()));

      await svc.send(['tok-a'], msg());
      await svc.send(['tok-b'], msg());

      expect(
        calls.filter((c) => c.url.includes('oauth2.googleapis.com')),
      ).toHaveLength(1);
    });

    it('de-duplicates and ignores blank tokens', async () => {
      const calls = mockFetch([{ status: 200 }]);
      const svc = new PushService(configFrom(account()));

      const result = await svc.send(['tok-a', ' tok-a ', '  '], msg());

      expect(result.sent).toBe(1);
      expect(
        calls.filter((c) => c.url.includes('fcm.googleapis.com')),
      ).toHaveLength(1);
    });

    it('reports an unregistered token as stale so the caller drops it', async () => {
      mockFetch([{ status: 404, body: '{"error":{"status":"NOT_FOUND"}}' }]);
      const svc = new PushService(configFrom(account()));

      const result = await svc.send(['tok-a'], msg());

      expect(result).toEqual({ sent: 0, staleTokens: ['tok-a'] });
    });

    it('reports a malformed token as stale', async () => {
      mockFetch([
        { status: 400, body: '{"error":{"status":"INVALID_ARGUMENT"}}' },
      ]);
      const svc = new PushService(configFrom(account()));

      expect((await svc.send(['tok-a'], msg())).staleTokens).toEqual(['tok-a']);
    });

    it('keeps the token when FCM is merely down', async () => {
      mockFetch([{ status: 503, body: 'unavailable' }]);
      const svc = new PushService(configFrom(account()));

      expect(await svc.send(['tok-a'], msg())).toEqual({
        sent: 0,
        staleTokens: [],
      });
    });

    it('reports partial success and does not throw', async () => {
      mockFetch([
        { status: 200 },
        { status: 404, body: 'UNREGISTERED' },
        { status: 500, body: 'boom' },
      ]);
      const svc = new PushService(configFrom(account()));

      expect(await svc.send(['a', 'b', 'c'], msg())).toEqual({
        sent: 1,
        staleTokens: ['b'],
      });
    });

    it('does not throw when the network fails', async () => {
      global.fetch = jest.fn((url: unknown) => {
        if (String(url).includes('oauth2')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ access_token: 'at', expires_in: 3600 }),
              { status: 200 },
            ),
          );
        }
        return Promise.reject(new Error('ECONNRESET'));
      }) as unknown as typeof fetch;
      const svc = new PushService(configFrom(account()));

      expect(await svc.send(['tok-a'], msg())).toEqual({
        sent: 0,
        staleTokens: [],
      });
    });

    it('sends nothing when the token request is rejected', async () => {
      global.fetch = jest.fn(() =>
        Promise.resolve(new Response('bad key', { status: 400 })),
      ) as unknown as typeof fetch;
      const svc = new PushService(configFrom(account()));

      expect(await svc.send(['tok-a'], msg())).toEqual({
        sent: 0,
        staleTokens: [],
      });
    });
  });

  it('accepts a PEM pasted with escaped newlines, as .env holds it', async () => {
    const calls = mockFetch([{ status: 200 }]);
    const svc = new PushService(
      configFrom(account({ FCM_PRIVATE_KEY: PEM.replace(/\n/g, '\\n') })),
    );

    // A key that did not parse would throw in the signer and send nothing.
    expect((await svc.send(['tok-a'], msg())).sent).toBe(1);
    expect(calls.some((c) => c.url.includes('oauth2.googleapis.com'))).toBe(
      true,
    );
  });
});

function msg() {
  return {
    label: 'order_ready',
    title: 'Order #42 is ready',
    body: 'Come and get it.',
    data: { tab: 'orders', orderNumber: '42' },
  };
}

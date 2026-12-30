import { ConfigService } from '@nestjs/config';
import { EmailService } from './email.service';
import { NotificationTapService } from './notification-tap.service';

function build(values: Record<string, string>, simulator: boolean) {
  const config = {
    get: (key: string) =>
      key === 'SIMULATOR_ENABLED'
        ? simulator
          ? 'true'
          : 'false'
        : values[key],
  } as unknown as ConfigService;
  const tap = new NotificationTapService(config);
  return { email: new EmailService(config, tap), tap };
}

const CONFIGURED = {
  RESEND_API_KEY: 'rk-test',
  RECEIPT_EMAIL_FROM: 'shop@example.com',
};

const message = {
  to: 'member@example.com',
  subject: 'Your order is ready',
  html: '<p>Ready</p>',
  text: 'Ready',
  label: 'order_ready',
  audience: 'member' as const,
};

describe('EmailService', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  describe('shouldAttempt', () => {
    it('is false with no transport and no simulator', () => {
      expect(build({}, false).email.shouldAttempt()).toBe(false);
    });

    it('is true with no transport when the simulator is on', () => {
      expect(build({}, true).email.shouldAttempt()).toBe(true);
    });

    it('is true whenever the transport is configured', () => {
      expect(build(CONFIGURED, false).email.shouldAttempt()).toBe(true);
    });
  });

  it('reports an unconfigured send to the tap, body and all', async () => {
    const { email, tap } = build({}, true);
    global.fetch = jest.fn() as unknown as typeof fetch;

    await expect(email.send(message)).resolves.toBe(false);

    expect(global.fetch).not.toHaveBeenCalled();
    const [only] = tap.list();
    expect(only).toMatchObject({
      channel: 'email',
      audience: 'member',
      to: 'member@example.com',
      label: 'order_ready',
      subject: 'Your order is ready',
      text: 'Ready',
      delivered: false,
    });
    expect(only.detail).toMatch(/RESEND_API_KEY/);
  });

  it('records a delivered send', async () => {
    const { email, tap } = build(CONFIGURED, true);
    global.fetch = jest.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ id: 'e-1' }), { status: 200 }),
      ),
    ) as unknown as typeof fetch;

    await expect(email.send(message)).resolves.toBe(true);
    expect(tap.list()[0]).toMatchObject({ delivered: true, detail: null });
  });

  it('records the provider\u2019s own reason when a send is rejected', async () => {
    const { email, tap } = build(CONFIGURED, true);
    global.fetch = jest.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({ error: { message: 'domain not verified' } }),
          {
            status: 403,
          },
        ),
      ),
    ) as unknown as typeof fetch;

    await expect(email.send(message)).resolves.toBe(false);
    expect(tap.list()[0].detail).toMatch(/domain not verified/);
  });

  it('still sends when the simulator is off \u2014 the tap is the only thing that stops', async () => {
    const { email, tap } = build(CONFIGURED, false);
    global.fetch = jest.fn(() =>
      Promise.resolve(new Response('{}', { status: 200 })),
    ) as unknown as typeof fetch;

    await expect(email.send(message)).resolves.toBe(true);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(tap.list()).toEqual([]);
  });
});

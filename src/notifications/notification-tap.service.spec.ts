import { ConfigService } from '@nestjs/config';
import { NotificationTapService } from './notification-tap.service';

function tap(enabled: boolean): NotificationTapService {
  return new NotificationTapService({
    get: () => (enabled ? 'true' : 'false'),
  } as unknown as ConfigService);
}

const note = (
  over: Partial<Parameters<NotificationTapService['record']>[0]> = {},
) => ({
  channel: 'email' as const,
  audience: 'member' as const,
  to: 'member@example.com',
  label: 'order_ready',
  subject: 'Your order is ready',
  text: 'Come and collect it.',
  delivered: true,
  detail: null,
  ...over,
});

describe('NotificationTapService', () => {
  it('records nothing at all unless the simulator is on', () => {
    const off = tap(false);
    expect(off.enabled).toBe(false);
    off.record(note());
    expect(off.list()).toEqual([]);
  });

  it('keeps what was recorded, oldest first, with an id and a timestamp', () => {
    const on = tap(true);
    on.record(note({ subject: 'first' }));
    on.record(note({ subject: 'second' }));
    const items = on.list();
    expect(items.map((i) => i.subject)).toEqual(['first', 'second']);
    expect(items[0].id).toBe(1);
    expect(items[1].id).toBe(2);
    expect(Number.isNaN(Date.parse(items[0].at))).toBe(false);
  });

  it('returns only what is newer than sinceId, so the console can poll', () => {
    const on = tap(true);
    on.record(note({ subject: 'a' }));
    on.record(note({ subject: 'b' }));
    expect(on.list(1).map((i) => i.subject)).toEqual(['b']);
    expect(on.list(2)).toEqual([]);
  });

  it('keeps an undelivered message, with the reason, since that is the point', () => {
    const on = tap(true);
    on.record(
      note({
        delivered: false,
        detail: 'Not sent: RESEND_API_KEY is missing.',
      }),
    );
    const [only] = on.list();
    expect(only.delivered).toBe(false);
    expect(only.detail).toMatch(/RESEND_API_KEY/);
    expect(only.text).toBe('Come and collect it.');
  });

  it('truncates a long body rather than holding a whole marketing email', () => {
    const on = tap(true);
    on.record(note({ text: 'x'.repeat(9000) }));
    const [only] = on.list();
    expect(only.text.length).toBeLessThan(4100);
    expect(only.text.endsWith('\u2026')).toBe(true);
  });

  it('drops the oldest once the buffer is full, and ids keep climbing', () => {
    const on = tap(true);
    for (let i = 0; i < 320; i += 1) on.record(note({ subject: `n${i}` }));
    const items = on.list();
    expect(items).toHaveLength(300);
    expect(items[0].subject).toBe('n20');
    expect(items[items.length - 1].id).toBe(320);
  });

  it('empties on clear', () => {
    const on = tap(true);
    on.record(note());
    on.clear();
    expect(on.list()).toEqual([]);
  });
});

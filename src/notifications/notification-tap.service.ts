import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { envFlagTrue } from '../config/env-flags';

export type TappedChannel = 'email' | 'whatsapp' | 'push';

/** Who the message was for, so the console can split staff from member. */
export type TappedAudience = 'member' | 'staff' | 'unknown';

export type TappedNotification = {
  id: number;
  at: string;
  channel: TappedChannel;
  audience: TappedAudience;
  /** Address, phone, or "3 device(s)" for push. */
  to: string;
  /** Event name, e.g. order_ready, staff_order_alert, receipt. */
  label: string | null;
  subject: string | null;
  /** Plain-text body, trimmed to keep the buffer small. */
  text: string;
  /** True when the provider accepted it. False when unconfigured or failed. */
  delivered: boolean;
  /** Why it was not delivered, when that is known. */
  detail: string | null;
};

export type RecordNotificationInput = Omit<TappedNotification, 'id' | 'at'>;

const CAPACITY = 300;
const MAX_TEXT = 4000;

/**
 * Records every outbound notification so the simulator console can show what
 * the shop and the member would have received.
 *
 * Off unless SIMULATOR_ENABLED=true: `record` returns immediately, so the
 * production send path pays one boolean check. Nothing is persisted — the
 * buffer is in memory and dies with the process.
 *
 * This is what makes the console useful without any Resend, WhatsApp or FCM
 * credentials: an unconfigured sender still reports the message it would have
 * sent, with `delivered: false` and the reason.
 */
@Injectable()
export class NotificationTapService {
  private readonly items: TappedNotification[] = [];
  private nextId = 1;
  private readonly on: boolean;

  constructor(config: ConfigService) {
    this.on = envFlagTrue(config.get<string>('SIMULATOR_ENABLED'));
  }

  get enabled(): boolean {
    return this.on;
  }

  record(input: RecordNotificationInput): void {
    if (!this.on) return;
    const text = input.text ?? '';
    this.items.push({
      id: this.nextId++,
      at: new Date().toISOString(),
      ...input,
      text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\u2026` : text,
    });
    if (this.items.length > CAPACITY) {
      this.items.splice(0, this.items.length - CAPACITY);
    }
  }

  /** Newest last. `sinceId` lets the console poll for just the new ones. */
  list(sinceId = 0): TappedNotification[] {
    if (!sinceId) return [...this.items];
    return this.items.filter((n) => n.id > sinceId);
  }

  clear(): void {
    this.items.length = 0;
  }
}

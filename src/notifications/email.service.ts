import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  NotificationTapService,
  type TappedAudience,
} from './notification-tap.service';

type ResendSendResponse = {
  id?: string;
  error?: {
    message?: string;
    name?: string;
  };
};

export interface SendEmailOptions {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Optional override for the From header. Falls back to RECEIPT_EMAIL_FROM, then OTP_EMAIL_FROM. */
  from?: string;
  /** Event name for the simulator feed, e.g. staff_order_alert. Not sent. */
  label?: string;
  /** Who this is for, for the simulator feed. Not sent. */
  audience?: TappedAudience;
}

/**
 * Generic transactional email sender (Resend HTTP API).
 *
 * Mirrors the env conventions used by EmailOtpService so the same Resend key
 * can serve both OTPs and receipts without duplication. From/subject lookup:
 *   from   = options.from ?? RECEIPT_EMAIL_FROM ?? OTP_EMAIL_FROM
 *   prefix = RECEIPT_EMAIL_SUBJECT_PREFIX ?? OTP_EMAIL_SUBJECT_PREFIX ?? 'Moja Maison'
 *
 * Methods never throw on transport failure; they log and return false so
 * callers (e.g. webhook handlers) don't fail a successful payment because of
 * email delivery hiccups. Configuration errors (missing key/from) are also
 * logged-and-skipped.
 */
@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly tap: NotificationTapService,
  ) {}

  isConfigured(): boolean {
    const key = this.config.get<string>('RESEND_API_KEY')?.trim();
    const from =
      this.config.get<string>('RECEIPT_EMAIL_FROM')?.trim() ||
      this.config.get<string>('OTP_EMAIL_FROM')?.trim();
    return Boolean(key && from);
  }

  /**
   * Whether a caller that would otherwise skip on `isConfigured()` should go
   * ahead and call `send` anyway. True in the simulator, so an unconfigured
   * transport still reports the message it would have sent.
   */
  shouldAttempt(): boolean {
    return this.isConfigured() || this.tap.enabled;
  }

  getSubjectPrefix(): string {
    return (
      this.stripWrappingQuotes(
        this.config.get<string>('RECEIPT_EMAIL_SUBJECT_PREFIX') ?? '',
      ) ||
      this.stripWrappingQuotes(
        this.config.get<string>('OTP_EMAIL_SUBJECT_PREFIX') ?? '',
      ) ||
      'Moja Maison'
    );
  }

  /**
   * Sends, then reports the attempt to the simulator tap whether or not it
   * went out — a console run with no Resend key still shows the message.
   */
  async send(options: SendEmailOptions): Promise<boolean> {
    const outcome = await this.deliver(options);
    this.tap.record({
      channel: 'email',
      audience: options.audience ?? 'unknown',
      to: options.to,
      label: options.label ?? null,
      subject: options.subject,
      text: options.text,
      delivered: outcome.ok,
      detail: outcome.detail,
    });
    return outcome.ok;
  }

  private async deliver(
    options: SendEmailOptions,
  ): Promise<{ ok: boolean; detail: string | null }> {
    const apiKey = this.stripWrappingQuotes(
      this.config.get<string>('RESEND_API_KEY') ?? '',
    );
    const from = this.stripWrappingQuotes(
      options.from ??
        this.config.get<string>('RECEIPT_EMAIL_FROM') ??
        this.config.get<string>('OTP_EMAIL_FROM') ??
        '',
    );

    if (!apiKey || !from) {
      this.logger.warn(
        'EmailService.send skipped: RESEND_API_KEY and a from address (RECEIPT_EMAIL_FROM or OTP_EMAIL_FROM) are required.',
      );
      return {
        ok: false,
        detail: 'Not sent: RESEND_API_KEY or a from address is missing.',
      };
    }

    if (!options.to.trim()) {
      this.logger.warn('EmailService.send skipped: empty recipient address.');
      return { ok: false, detail: 'Not sent: no recipient address.' };
    }

    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [options.to],
          subject: options.subject,
          html: options.html,
          text: options.text,
        }),
      });

      let payload: ResendSendResponse | null = null;
      try {
        payload = (await res.json()) as ResendSendResponse;
      } catch {
        payload = null;
      }

      if (!res.ok || payload?.error) {
        const detail = payload?.error?.message || `HTTP ${res.status}`;
        this.logger.error(
          `Resend send failed (to=${options.to}, subject="${options.subject}"): ${detail}`,
        );
        return { ok: false, detail: `Resend rejected it: ${detail}` };
      }
      return { ok: true, detail: null };
    } catch (err) {
      this.logger.error(
        `Resend send threw (to=${options.to}, subject="${options.subject}"): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return {
        ok: false,
        detail: `Resend threw: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  // Some hosts (e.g. Render's env UI) keep surrounding quotes as part of the
  // value, unlike dotenv which strips them. Defensive normalization mirroring
  // EmailOtpService.
  private stripWrappingQuotes(value: string): string {
    const trimmed = value.trim();
    if (trimmed.length >= 2) {
      const first = trimmed[0];
      const last = trimmed[trimmed.length - 1];
      if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
        return trimmed.slice(1, -1).trim();
      }
    }
    return trimmed;
  }
}

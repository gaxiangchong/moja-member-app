import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NotificationTapService } from './notification-tap.service';
import { createSign } from 'node:crypto';

/** One notification, already written for the member. */
export type PushMessage = {
  /** Short label for logs, e.g. `order_ready`. */
  label: string;
  title: string;
  body: string;
  /**
   * Query parameters the app replays on tap, e.g. `{ tab: 'orders' }`. FCM
   * only carries strings, so numbers must be stringified by the caller.
   */
  data?: Record<string, string>;
};

export type PushSendResult = {
  sent: number;
  /** Tokens FCM reported as dead; the caller should delete them. */
  staleTokens: string[];
};

type ServiceAccount = {
  projectId: string;
  clientEmail: string;
  privateKey: string;
};

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
/** Refresh a little early; Google's tokens last an hour. */
const TOKEN_SKEW_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Sends Firebase Cloud Messaging notifications over the HTTP v1 API.
 *
 * Credentials come from a Firebase service account, as either
 * `FCM_SERVICE_ACCOUNT_JSON` (the downloaded JSON, or its base64) or the three
 * fields `FCM_PROJECT_ID` / `FCM_CLIENT_EMAIL` / `FCM_PRIVATE_KEY`. With none
 * of those set the service is simply off and `send` reports nothing sent, so a
 * deployment without Firebase behaves exactly as before.
 *
 * The access token is minted here from the service-account key rather than
 * through the Firebase Admin SDK: the whole need is one signed JWT and one
 * POST, and the SDK would add a large dependency to do it.
 *
 * Never throws. A failed notification must not roll back a kitchen status
 * change or a captured payment.
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);
  private accessToken: { value: string; expiresAt: number } | null = null;
  /** Shared across concurrent sends so one mint serves them all. */
  private pendingToken: Promise<string | null> | null = null;

  constructor(
    private readonly config: ConfigService,
    private readonly tap: NotificationTapService,
  ) {}

  isConfigured(): boolean {
    return this.serviceAccount() !== null;
  }

  /**
   * Whether a caller that would otherwise skip on `isConfigured()` should go
   * ahead and call `send` anyway. True in the simulator, so an unconfigured
   * Firebase project still reports the push it would have sent.
   */
  shouldAttempt(): boolean {
    return this.isConfigured() || this.tap.enabled;
  }

  /**
   * Delivers one message to many tokens. Each token is a separate FCM request
   * (the v1 API has no multicast endpoint); they go out together.
   *
   * Tokens FCM rejects as unregistered or malformed come back in
   * `staleTokens` — those are gone for good and should be deleted, as opposed
   * to a 5xx or a network error, which is worth keeping the token for.
   */
  async send(tokens: string[], message: PushMessage): Promise<PushSendResult> {
    const unique = [...new Set(tokens.map((t) => t.trim()).filter(Boolean))];
    if (unique.length === 0) return { sent: 0, staleTokens: [] };

    const outcome = await this.deliver(unique, message);
    this.tap.record({
      channel: 'push',
      audience: 'member',
      to: `${unique.length} device(s)`,
      label: message.label,
      subject: message.title,
      text: message.body,
      delivered: outcome.result.sent > 0,
      detail: outcome.detail,
    });
    return outcome.result;
  }

  private async deliver(
    unique: string[],
    message: PushMessage,
  ): Promise<{ result: PushSendResult; detail: string | null }> {
    const account = this.serviceAccount();
    if (!account) {
      this.logger.warn(
        `Push ${message.label} skipped: no Firebase service account configured.`,
      );
      return {
        result: { sent: 0, staleTokens: [] },
        detail: 'Not sent: no Firebase service account configured.',
      };
    }

    const token = await this.getAccessToken(account);
    if (!token) {
      return {
        result: { sent: 0, staleTokens: [] },
        detail: 'Not sent: could not mint an FCM access token.',
      };
    }

    const results = await Promise.all(
      unique.map((device) =>
        this.sendOne(account.projectId, token, device, message),
      ),
    );

    const staleTokens = unique.filter((_, i) => results[i] === 'stale');
    const sent = results.filter((r) => r === 'sent').length;
    if (sent > 0) {
      this.logger.log(
        `Push ${message.label} sent to ${sent}/${unique.length} device(s).`,
      );
    }
    return {
      result: { sent, staleTokens },
      detail:
        sent === unique.length
          ? null
          : `${sent}/${unique.length} delivered; ${staleTokens.length} token(s) dead.`,
    };
  }

  private async sendOne(
    projectId: string,
    accessToken: string,
    deviceToken: string,
    message: PushMessage,
  ): Promise<'sent' | 'stale' | 'failed'> {
    const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(
      projectId,
    )}/messages:send`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: {
            token: deviceToken,
            notification: { title: message.title, body: message.body },
            data: message.data ?? {},
            android: {
              priority: 'high',
              notification: {
                // Collapses repeats of the same event into one notification.
                tag: message.label,
                // Opens the app's own launcher activity, where the JS handler
                // reads `data` and routes. Capacitor needs this to deliver the
                // tap as `pushNotificationActionPerformed`.
                clickAction: 'FCM_PLUGIN_ACTIVITY',
              },
            },
          },
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (res.ok) return 'sent';

      const text = await res.text();
      if (this.isStale(res.status, text)) {
        this.logger.log(
          `Push ${message.label}: dropping a device token FCM no longer knows.`,
        );
        return 'stale';
      }
      this.logger.warn(`Push ${message.label} failed (${res.status}): ${text}`);
      return 'failed';
    } catch (err) {
      this.logger.warn(
        `Push ${message.label} failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return 'failed';
    }
  }

  /**
   * Whether FCM is saying this token will never work again, rather than that
   * the send failed this time. 404 UNREGISTERED is an uninstalled app or a
   * rotated token; 400 INVALID_ARGUMENT on the token is a malformed one.
   */
  private isStale(status: number, body: string): boolean {
    if (status === 404) return true;
    if (status !== 400) return false;
    return /UNREGISTERED|INVALID_ARGUMENT/.test(body);
  }

  private async getAccessToken(
    account: ServiceAccount,
  ): Promise<string | null> {
    const cached = this.accessToken;
    if (cached && cached.expiresAt - TOKEN_SKEW_MS > Date.now()) {
      return cached.value;
    }
    // Several notices can go out at once; mint once and let them share it.
    this.pendingToken ??= this.mintAccessToken(account).finally(() => {
      this.pendingToken = null;
    });
    return this.pendingToken;
  }

  private async mintAccessToken(
    account: ServiceAccount,
  ): Promise<string | null> {
    try {
      const now = Math.floor(Date.now() / 1000);
      const claims = {
        iss: account.clientEmail,
        scope: SCOPE,
        aud: TOKEN_URL,
        iat: now,
        exp: now + 3600,
      };
      const header = { alg: 'RS256', typ: 'JWT' };
      const unsigned = `${b64url(JSON.stringify(header))}.${b64url(
        JSON.stringify(claims),
      )}`;
      const signer = createSign('RSA-SHA256');
      signer.update(unsigned);
      const signature = signer.sign(account.privateKey).toString('base64url');

      const res = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion: `${unsigned}.${signature}`,
        }).toString(),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) {
        this.logger.error(
          `Firebase token request failed (${res.status}): ${await res.text()}`,
        );
        return null;
      }
      const json = (await res.json()) as {
        access_token?: string;
        expires_in?: number;
      };
      if (!json.access_token) {
        this.logger.error('Firebase token response had no access_token.');
        return null;
      }
      this.accessToken = {
        value: json.access_token,
        expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000,
      };
      return json.access_token;
    } catch (err) {
      this.logger.error(
        `Firebase token request failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  private serviceAccount(): ServiceAccount | null {
    const raw = this.config.get<string>('FCM_SERVICE_ACCOUNT_JSON')?.trim();
    if (raw) {
      const parsed = parseServiceAccountJson(raw);
      if (parsed) return parsed;
      this.logger.error(
        'FCM_SERVICE_ACCOUNT_JSON is set but is not a Firebase service-account key.',
      );
      return null;
    }
    const projectId = this.config.get<string>('FCM_PROJECT_ID')?.trim();
    const clientEmail = this.config.get<string>('FCM_CLIENT_EMAIL')?.trim();
    const privateKey = this.config.get<string>('FCM_PRIVATE_KEY')?.trim();
    if (!projectId || !clientEmail || !privateKey) return null;
    return { projectId, clientEmail, privateKey: normalizeKey(privateKey) };
  }
}

function b64url(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

/**
 * `.env` cannot hold a real newline, so the PEM is usually pasted with `\n`
 * escapes. Turn those back into newlines, or the key will not parse.
 */
function normalizeKey(key: string): string {
  const unquoted = key.replace(/^"(.*)"$/s, '$1');
  return unquoted.includes('\\n') ? unquoted.replace(/\\n/g, '\n') : unquoted;
}

/** Accepts the downloaded service-account JSON, raw or base64-encoded. */
function parseServiceAccountJson(raw: string): ServiceAccount | null {
  const text = raw.startsWith('{')
    ? raw
    : Buffer.from(raw, 'base64').toString('utf8');
  try {
    const json = JSON.parse(text) as Record<string, unknown>;
    const projectId = asString(json.project_id);
    const clientEmail = asString(json.client_email);
    const privateKey = asString(json.private_key);
    if (!projectId || !clientEmail || !privateKey) return null;
    return { projectId, clientEmail, privateKey: normalizeKey(privateKey) };
  } catch {
    return null;
  }
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

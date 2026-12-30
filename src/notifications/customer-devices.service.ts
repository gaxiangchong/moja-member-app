import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export type DevicePlatform = 'android' | 'ios' | 'web';

export type RegisterDeviceInput = {
  customerId: string;
  token: string;
  platform: DevicePlatform;
  appVersion?: string | null;
};

/**
 * The member's registered push targets.
 *
 * A registration token belongs to one app install, and FCM rotates it, so a
 * member can hold several rows and a row can outlive the install it came from.
 * Rows are removed on sign-out, and when FCM reports a token as dead.
 */
@Injectable()
export class CustomerDevicesService {
  private readonly logger = new Logger(CustomerDevicesService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Records a token for this member, or moves it over if another member's
   * install reported it — the same phone signed in as someone else must not
   * keep receiving the previous member's orders.
   */
  async register(input: RegisterDeviceInput): Promise<void> {
    const token = input.token.trim();
    if (!token) return;
    const appVersion = input.appVersion?.trim() || null;
    await this.prisma.customerDevice.upsert({
      where: { token },
      create: {
        customerId: input.customerId,
        token,
        platform: input.platform,
        appVersion,
      },
      update: {
        customerId: input.customerId,
        platform: input.platform,
        appVersion,
        lastSeenAt: new Date(),
      },
    });
  }

  /** Drops a token on sign-out. Scoped to the member, so one session cannot
   * silence another member's device by guessing a token. */
  async unregister(customerId: string, token: string): Promise<void> {
    const trimmed = token.trim();
    if (!trimmed) return;
    await this.prisma.customerDevice.deleteMany({
      where: { customerId, token: trimmed },
    });
  }

  /** Every token to notify for this member. */
  async tokensFor(customerId: string): Promise<string[]> {
    const rows = await this.prisma.customerDevice.findMany({
      where: { customerId },
      select: { token: true },
    });
    return rows.map((r) => r.token);
  }

  /** Removes tokens FCM has reported as gone. Never throws. */
  async forget(tokens: string[]): Promise<void> {
    if (tokens.length === 0) return;
    try {
      await this.prisma.customerDevice.deleteMany({
        where: { token: { in: tokens } },
      });
    } catch (err) {
      this.logger.warn(
        `Could not drop ${tokens.length} stale push token(s): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /** What the member's own app shows about its registration, for support. */
  async listFor(customerId: string): Promise<
    Array<{
      id: string;
      platform: string;
      appVersion: string | null;
      lastSeenAt: Date;
    }>
  > {
    return this.prisma.customerDevice.findMany({
      where: { customerId },
      select: {
        id: true,
        platform: true,
        appVersion: true,
        lastSeenAt: true,
      },
      orderBy: { lastSeenAt: 'desc' },
    });
  }
}

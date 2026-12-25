import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  BirthdayGateSettingsError,
  DEFAULT_BIRTHDAY_GATE,
  normalizeBirthdayGate,
  type BirthdayGateSettings,
} from './birthday-gate';

const SETTINGS_KEY = 'birthday_voucher_gate';

/** Admin-controlled tenure gate for birthday vouchers, in `app_settings`. */
@Injectable()
export class BirthdayGateService {
  private readonly logger = new Logger(BirthdayGateService.name);

  constructor(private readonly prisma: PrismaService) {}

  async getSettings(): Promise<BirthdayGateSettings> {
    const row = await this.prisma.appSetting.findUnique({
      where: { key: SETTINGS_KEY },
    });
    if (!row) return { ...DEFAULT_BIRTHDAY_GATE };
    try {
      return normalizeBirthdayGate(row.value);
    } catch (err) {
      // A bad stored value must not let everyone through: fall back to the
      // default gate rather than to no gate at all.
      this.logger.error(
        `${SETTINGS_KEY} is invalid and was ignored: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { ...DEFAULT_BIRTHDAY_GATE };
    }
  }

  async setSettings(input: unknown): Promise<BirthdayGateSettings> {
    let next: BirthdayGateSettings;
    try {
      next = normalizeBirthdayGate(input);
    } catch (err) {
      throw new BadRequestException({
        code: 'BIRTHDAY_GATE_INVALID',
        message:
          err instanceof BirthdayGateSettingsError
            ? err.message
            : 'The setting is invalid.',
      });
    }
    await this.prisma.appSetting.upsert({
      where: { key: SETTINGS_KEY },
      create: {
        key: SETTINGS_KEY,
        value: next as unknown as Prisma.InputJsonValue,
      },
      update: { value: next as unknown as Prisma.InputJsonValue },
    });
    return next;
  }
}

import { CanActivate, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { simulatorDisabledReason } from './simulator-enabled';

/**
 * Second lock on the simulator. The module already leaves its controller out
 * when the flag is off, so this should never fire — it is here so a future
 * refactor that registers the controller unconditionally cannot quietly open
 * an unauthenticated way to place orders and move money.
 *
 * Answers 404 rather than 403: a host that is not running the simulator should
 * look like a host that has never heard of it.
 */
@Injectable()
export class SimulatorGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(): boolean {
    const reason = simulatorDisabledReason({
      SIMULATOR_ENABLED: this.config.get<string>('SIMULATOR_ENABLED'),
      NODE_ENV: this.config.get<string>('NODE_ENV'),
      READINESS_ALLOW_UNSAFE: this.config.get<string>('READINESS_ALLOW_UNSAFE'),
    });
    if (reason) throw new NotFoundException();
    return true;
  }
}

import { envFlagTrue } from '../config/env-flags';

export type SimulatorEnv = {
  SIMULATOR_ENABLED?: string;
  NODE_ENV?: string;
  READINESS_ALLOW_UNSAFE?: string;
};

/**
 * Why the simulator is off, or null when it is on.
 *
 * Two gates, because this console places orders, moves them through the
 * kitchen and grants points without anyone signing in:
 *
 *  1. SIMULATOR_ENABLED must be explicitly true. Absent means off.
 *  2. NODE_ENV must not be production. A production host that sets the flag
 *     by accident still gets nothing, unless READINESS_ALLOW_UNSAFE is on
 *     too — the same escape hatch the readiness gate uses for a staged
 *     cut-over, so a staging box running NODE_ENV=production can opt in.
 */
export function simulatorDisabledReason(env: SimulatorEnv): string | null {
  if (!envFlagTrue(env.SIMULATOR_ENABLED)) {
    return 'SIMULATOR_ENABLED is not true.';
  }
  const production = (env.NODE_ENV ?? '').trim().toLowerCase() === 'production';
  if (production && !envFlagTrue(env.READINESS_ALLOW_UNSAFE)) {
    return 'Refusing to run the simulator with NODE_ENV=production (set READINESS_ALLOW_UNSAFE=true if this is a staging host).';
  }
  return null;
}

export function simulatorEnabled(env: SimulatorEnv): boolean {
  return simulatorDisabledReason(env) === null;
}

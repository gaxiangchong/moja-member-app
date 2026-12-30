import { simulatorDisabledReason, simulatorEnabled } from './simulator-enabled';

describe('simulator gate', () => {
  it('is off when the flag is absent', () => {
    expect(simulatorEnabled({})).toBe(false);
    expect(simulatorDisabledReason({})).toMatch(/SIMULATOR_ENABLED/);
  });

  it('is off for anything but a true-ish flag', () => {
    for (const value of ['false', '0', 'no', 'off', '', ' ', 'maybe']) {
      expect(simulatorEnabled({ SIMULATOR_ENABLED: value })).toBe(false);
    }
  });

  it('accepts the spellings the rest of the config uses', () => {
    for (const value of ['true', 'TRUE', '1', 'yes', 'on', ' true ']) {
      expect(simulatorEnabled({ SIMULATOR_ENABLED: value })).toBe(true);
    }
  });

  it('refuses production even when the flag is set', () => {
    const reason = simulatorDisabledReason({
      SIMULATOR_ENABLED: 'true',
      NODE_ENV: 'production',
    });
    expect(reason).toMatch(/NODE_ENV=production/);
  });

  it('lets a staging host on NODE_ENV=production opt in explicitly', () => {
    expect(
      simulatorEnabled({
        SIMULATOR_ENABLED: 'true',
        NODE_ENV: 'production',
        READINESS_ALLOW_UNSAFE: 'true',
      }),
    ).toBe(true);
  });

  it('does not treat other environments as production', () => {
    for (const env of ['development', 'test', 'staging', undefined]) {
      expect(
        simulatorEnabled({ SIMULATOR_ENABLED: 'true', NODE_ENV: env }),
      ).toBe(true);
    }
  });

  it('ignores READINESS_ALLOW_UNSAFE when the flag itself is off', () => {
    expect(
      simulatorEnabled({ READINESS_ALLOW_UNSAFE: 'true', NODE_ENV: 'test' }),
    ).toBe(false);
  });
});

import { describe, it, expect, beforeEach } from 'vitest';
import { resolveTier1ChannelConsent } from '@dorkos/shared/telemetry-consent';
import type { ConfigStore } from '../../../config-commands.js';
import {
  HELP_TEXT,
  runTelemetryStatus,
  runTelemetryEnable,
  runTelemetryDisable,
  type TelemetryCommandIO,
  type TelemetryDeps,
} from '../telemetry.js';

/** Minimal in-memory ConfigStore that understands `telemetry.*` dot paths. */
function createMockStore(initial: Record<string, unknown> = {}): ConfigStore & {
  telemetry: Record<string, unknown>;
} {
  const telemetry: Record<string, unknown> = { ...initial };
  return {
    telemetry,
    path: '/tmp/config.json',
    getAll: () => ({ telemetry }) as never,
    getDot: (key: string) => {
      if (!key.startsWith('telemetry.')) return undefined;
      return telemetry[key.slice('telemetry.'.length)];
    },
    setDot: (key: string, value: unknown) => {
      if (key.startsWith('telemetry.')) telemetry[key.slice('telemetry.'.length)] = value;
      return {};
    },
    reset: () => {},
    validate: () => ({ valid: true }),
  };
}

/** Collects output lines for assertions. */
function createIo(): { io: TelemetryCommandIO; lines: string[]; errors: string[] } {
  const lines: string[] = [];
  const errors: string[] = [];
  return {
    lines,
    errors,
    io: { log: (m) => lines.push(m), error: (m) => errors.push(m) },
  };
}

function makeDeps(
  store: ReturnType<typeof createMockStore>,
  env: Record<string, string | undefined> = {}
): TelemetryDeps & { lines: string[] } {
  const { io, lines } = createIo();
  return { store, env, io, lines };
}

describe('runTelemetryEnable', () => {
  let store: ReturnType<typeof createMockStore>;
  beforeEach(() => {
    store = createMockStore();
  });

  it('turns on all channels and records the decision', () => {
    const deps = makeDeps(store);
    const code = runTelemetryEnable(deps);
    expect(code).toBe(0);
    expect(store.telemetry).toMatchObject({
      install: true,
      heartbeat: true,
      errorReporting: true,
      userHasDecided: true,
    });
    expect(deps.lines.join('\n')).toContain('Enabled all telemetry channels');
  });

  it('turns on a single channel via --channel and still records the decision', () => {
    const deps = makeDeps(store);
    runTelemetryEnable(deps, 'heartbeat');
    expect(store.telemetry.heartbeat).toBe(true);
    // A first answer stores the Tier 1 channels it does not name off (DOR-4400).
    expect(store.telemetry.install).toBe(false);
    expect(store.telemetry.usage).toBe(false);
    expect(store.telemetry.errorReporting).toBeUndefined();
    expect(store.telemetry.userHasDecided).toBe(true);
  });

  it('maps the "errors" channel to telemetry.errorReporting', () => {
    const deps = makeDeps(store);
    runTelemetryEnable(deps, 'errors');
    expect(store.telemetry.errorReporting).toBe(true);
  });

  it('warns when a kill switch would suppress the newly enabled channel', () => {
    const deps = makeDeps(store, { DO_NOT_TRACK: '1' });
    runTelemetryEnable(deps);
    expect(deps.lines.join('\n')).toContain('kill switch');
  });
});

describe('runTelemetryDisable', () => {
  it('turns off all channels and records the decision', () => {
    const store = createMockStore({ install: true, heartbeat: true, errorReporting: true });
    const deps = makeDeps(store);
    runTelemetryDisable(deps);
    expect(store.telemetry).toMatchObject({
      install: false,
      heartbeat: false,
      errorReporting: false,
      userHasDecided: true,
    });
  });

  it('turns off a single channel via --channel', () => {
    const store = createMockStore({ install: true, heartbeat: true });
    const deps = makeDeps(store);
    runTelemetryDisable(deps, 'install');
    expect(store.telemetry.install).toBe(false);
    // Nobody had answered, so a stored "on" for heartbeat was never a yes (DOR-4400).
    expect(store.telemetry.heartbeat).toBe(false);
    expect(store.telemetry.userHasDecided).toBe(true);
  });

  it('turns off a single channel and leaves an earlier answer for the others', () => {
    const store = createMockStore({ install: true, heartbeat: true, userHasDecided: true });
    runTelemetryDisable(makeDeps(store), 'install');
    expect(store.telemetry.install).toBe(false);
    expect(store.telemetry.heartbeat).toBe(true);
  });
});

const INFORMED = { version: '0.169.0', informed: true, cardShown: false, valuesStored: true };

describe('runTelemetryStatus', () => {
  it('says how many payloads failed their check and were never sent, and only then', () => {
    const quiet = makeDeps(createMockStore({ userHasDecided: true }));
    runTelemetryStatus({ ...quiet, drops: null });
    expect(quiet.lines.join('\n')).not.toContain('never sent');

    const deps = makeDeps(createMockStore({ userHasDecided: true }));
    runTelemetryStatus({
      ...deps,
      drops: { since: '2026-12-18T10:00:00.000Z', counts: { heartbeat_sent: 2, $exception: 1 } },
    });
    expect(deps.lines).toContain(
      '3 events failed their check since 2026-12-18 and were never sent: heartbeat_sent (2), $exception (1).'
    );
  });

  it('shows the config value for each channel and the decision gate', () => {
    const store = createMockStore({
      install: true,
      heartbeat: false,
      errorReporting: false,
      userHasDecided: true,
    });
    const deps = makeDeps(store);
    const code = runTelemetryStatus(deps);
    expect(code).toBe(0);
    const out = deps.lines.join('\n');
    expect(out).toContain('Install events');
    expect(out).toContain('config: true');
    expect(out).toContain('made a telemetry choice');
    // An answer holds for every build, so there is nothing to differ.
    expect(out).not.toContain('app can differ');
  });

  it('flags that a kill switch forces enabled channels off', () => {
    const store = createMockStore({ install: true, userHasDecided: true });
    const deps = makeDeps(store, { DORKOS_TELEMETRY_DISABLED: 'true' });
    runTelemetryStatus(deps);
    const out = deps.lines.join('\n');
    expect(out).toContain('forced off by env');
    expect(out).toContain('kill switch');
  });

  it('prints what it did before the ADR while the per-build default is off, and that the app can differ', () => {
    const store = createMockStore({ userHasDecided: false, channelNotice: INFORMED });
    const off = makeDeps(store);
    runTelemetryStatus(off);
    expect(off.lines).toEqual([
      'Telemetry status',
      '',
      '  Install events    off (config: false)',
      '  Daily ping        off (config: false)',
      '  Crash reports     off (config: false)',
      '  Feature usage     off (config: false)',
      '',
      'You have not chosen yet, so DorkOS will ask on first run.',
      'This shows what the dorkos command does. The DorkOS app can differ: check Settings › Privacy & data there.',
      '',
      'Config file: /tmp/config.json',
    ]);
  });

  it('shows channels the build default holds on, the account link, and what the build does', () => {
    const deps = makeDeps(
      createMockStore({
        userHasDecided: false,
        channelNotice: INFORMED,
        heartbeat: false,
        usage: true,
      })
    );
    runTelemetryStatus({ ...deps, channelDefault: 'inform' });
    const out = deps.lines.join('\n');
    expect(out).toMatch(/Feature usage\s+on {2}\(on by this build's default\)/);
    // A false in the file is off, and status says so.
    expect(out).toMatch(/Daily ping\s+off \(config: false\)/);
    expect(out).toMatch(/Tied to account\s+on/);
    expect(out).toContain('shares by default');
  });

  it('keeps a stored no to linking, and says a gated build asks first', () => {
    const store = createMockStore({
      userHasDecided: false,
      channelNotice: INFORMED,
      linkAnalyticsToAccount: false,
    });
    const deps = makeDeps(store);
    runTelemetryStatus({ ...deps, channelDefault: 'choice' });
    const out = deps.lines.join('\n');
    expect(out).toMatch(/Tied to account\s+off/);
    expect(out).toMatch(/Feature usage\s+off/);
    expect(out).toContain('nothing is sent until you say yes');
  });

  it('notes debug mode when DORKOS_TELEMETRY_DEBUG is on', () => {
    const store = createMockStore({ userHasDecided: false });
    const deps = makeDeps(store, { DORKOS_TELEMETRY_DEBUG: '1' });
    runTelemetryStatus(deps);
    expect(deps.lines.join('\n')).toContain('Debug mode is on');
  });

  it('shows stored "on" channels as off until the person chooses (DOR-4400)', () => {
    const store = createMockStore({
      install: true,
      heartbeat: true,
      usage: true,
      userHasDecided: false,
    });
    const deps = makeDeps(store);
    runTelemetryStatus(deps);
    const rows = deps.lines.filter((line) => /Install events|Daily ping|Feature usage/.test(line));
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row).toMatch(/\soff \(off until you choose\)$/);
  });

  it('says the user has not chosen yet when undecided', () => {
    const store = createMockStore({});
    const deps = makeDeps(store);
    runTelemetryStatus(deps);
    expect(deps.lines.join('\n')).toContain('have not chosen yet');
  });
});

// DOR-4400 Security M1: a first answer about one channel is not a yes to the others.
describe('a first answer never switches on what nobody said yes to', () => {
  const caseOne = () =>
    createMockStore({ install: true, heartbeat: true, usage: true, userHasDecided: false });

  it('`enable errors` on an unanswered all-on file stores install, heartbeat and usage off', () => {
    const store = caseOne();
    runTelemetryEnable(makeDeps(store), 'errors');
    expect(store.telemetry).toMatchObject({
      errorReporting: true,
      install: false,
      heartbeat: false,
      usage: false,
      userHasDecided: true,
    });
  });

  it('`disable heartbeat` on an unanswered all-on file stores the other two off too', () => {
    const store = caseOne();
    runTelemetryDisable(makeDeps(store), 'heartbeat');
    expect(store.telemetry).toMatchObject({ install: false, heartbeat: false, usage: false });
  });

  it.each(['install', 'heartbeat', 'usage'] as const)(
    '`disable %s` stops it on a build that shares until somebody answers',
    (channel) => {
      const store = createMockStore({
        install: true,
        heartbeat: true,
        usage: true,
        userHasDecided: false,
        channelNotice: INFORMED,
      });
      const isOn = () => resolveTier1ChannelConsent(store.telemetry, channel, {}, 'inform');
      expect(isOn()).toBe(true);
      runTelemetryDisable({ ...makeDeps(store), channelDefault: 'inform' }, channel);
      expect(isOn()).toBe(false);
    }
  );

  it('`enable install` keeps that yes and stores the other two off', () => {
    const store = caseOne();
    runTelemetryEnable(makeDeps(store), 'install');
    expect(store.telemetry).toMatchObject({ install: true, heartbeat: false, usage: false });
  });

  it('leaves an earlier answer alone', () => {
    const store = createMockStore({
      install: true,
      heartbeat: true,
      usage: true,
      userHasDecided: true,
    });
    runTelemetryEnable(makeDeps(store), 'errors');
    expect(store.telemetry).toMatchObject({ install: true, heartbeat: true, usage: true });
  });
});

describe('the words a person reads', () => {
  it('calls the heartbeat channel the daily ping, except where a command takes its name', () => {
    // "heartbeat" is the channel's name on the command line; prose says "daily
    // ping" everywhere (DOR-4999).
    expect(HELP_TEXT).toContain('daily ping');
    const prose = HELP_TEXT.replaceAll('--channel heartbeat', '').replace(
      'heartbeat (the daily ping)',
      ''
    );
    expect(prose).not.toMatch(/heartbeat/i);
  });
});

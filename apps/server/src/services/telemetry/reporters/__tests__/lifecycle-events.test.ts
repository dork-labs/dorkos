/**
 * The lifecycle, onboarding and command-line choice events the install funnel
 * sends (DOR-5002). Runs against the real usage reporter with a dispatcher
 * double, so "sent" means handed to the dispatcher, with only the event's
 * allowed properties.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { TELEMETRY_CLI_CHOICE_FILENAME } from '@dorkos/shared/telemetry-product-events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DeliverTelemetry } from '../../sink/telemetry-kinds.js';
import { FUNNEL_STATE_FILENAME, noteRestartRequested } from '../funnel-state.js';

/** Where `funnel-state.ts` leaves its restart note for the desktop entry. */
const DESKTOP_RESTART_NOTE = Symbol.for('dorkos.desktop.noteRestartRequested');
import { startInstallFunnel, type FunnelConfig } from '../install-funnel.js';
import {
  flushUsageEvents,
  registerUsageReporter,
  shutdownUsageReporter,
} from '../usage-reporter.js';

interface SentEvent {
  event: string;
  properties: Record<string, unknown>;
}

let dorkHome: string;
let stops: Array<() => void>;
let deliver: ReturnType<typeof vi.fn<DeliverTelemetry>>;

beforeEach(() => {
  dorkHome = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecycle-events-'));
  stops = [];
  deliver = vi.fn<DeliverTelemetry>().mockResolvedValue(undefined);
});

afterEach(async () => {
  for (const stop of stops) stop();
  await shutdownUsageReporter();
  fs.rmSync(dorkHome, { recursive: true, force: true });
});

/** A stand-in config: onboarding settings plus a change feed the test fires. */
function fakeConfig() {
  const listeners = new Set<(change: { sections: readonly string[] }) => void>();
  const telemetry = { userHasDecided: true, usage: true };
  const onboarding = {
    completedSteps: [] as string[],
    completedAt: '2026-12-01T08:00:00Z' as string | null,
    dismissedAt: null,
    firstRunPath: null as string | null,
  };
  const config = {
    get: (key: string) =>
      key === 'runtimes'
        ? { codex: { enabled: false }, opencode: { enabled: false } }
        : key === 'telemetry'
          ? telemetry
          : onboarding,
    onChange: (listener: (change: { sections: readonly string[] }) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as FunnelConfig;
  return {
    config,
    onboarding,
    telemetry,
    change: (next: Partial<typeof onboarding>) => {
      Object.assign(onboarding, {
        ...next,
        completedSteps: [...(next.completedSteps ?? onboarding.completedSteps)],
      });
      listeners.forEach((listener) => listener({ sections: ['onboarding'] }));
    },
  };
}

/** Start the server as a boot would: register the reporter, then the funnel. */
function boot(
  version: string,
  cfg = fakeConfig(),
  extra: { regionGated?: () => boolean } = {}
): ReturnType<typeof fakeConfig> {
  registerUsageReporter({
    enabled: true,
    isConsentLive: () => true,
    dorkHome,
    dorkosVersion: version,
    deliver,
  });
  stops.push(
    startInstallFunnel({
      dorkHome,
      config: cfg.config,
      now: () => new Date('2026-12-09T10:00:00Z'),
      dorkosVersion: version,
      installChannel: 'npm',
      ...extra,
    })
  );
  return cfg;
}

/** Flush and return every event handed on so far, minus the boot's `app_started`. */
async function sent(): Promise<SentEvent[]> {
  await flushUsageEvents();
  return deliver.mock.calls
    .flatMap(([, events]) => events as SentEvent[])
    .map(({ event, properties }) => ({ event, properties }))
    .filter((e) => !['app_started', 'instance_active', 'first_run_completed'].includes(e.event));
}

/** Shut down the way a graceful stop does, then forget what was sent. */
async function stop(): Promise<void> {
  for (const s of stops.splice(0)) s();
  await shutdownUsageReporter();
  deliver.mockClear();
}

describe('app_updated', () => {
  it('is sent once on the first start of a new version, with only from, to and channel', async () => {
    boot('0.146.0');
    expect(await sent()).toEqual([]);
    await stop();

    boot('0.147.0');
    const events = await sent();
    expect(events).toEqual([
      {
        event: 'app_updated',
        properties: {
          from: '0.146.0',
          to: '0.147.0',
          channel: 'npm',
          $process_person_profile: false,
        },
      },
    ]);
    await stop();

    boot('0.147.0');
    expect(await sent()).toEqual([]);
  });

  it('is still sent after an old install first starts the funnel', async () => {
    const cfg = fakeConfig();
    cfg.onboarding.completedAt = '2026-06-01T00:00:00Z';
    boot('0.146.0', cfg);
    await stop();
    boot('0.147.0', cfg);
    expect((await sent()).map((e) => e.event)).toEqual(['app_updated']);
  });

  it('is never sent for a version that is not plain x.y.z', async () => {
    boot('0.146.0');
    await stop();
    boot('0.0.0-dev');
    expect(await sent()).toEqual([]);
  });
});

describe('server_restarted', () => {
  it('says unclean when the last run never shut down', async () => {
    boot('0.147.0');
    await flushUsageEvents();
    // No graceful shutdown: the record still says running.
    for (const s of stops.splice(0)) s();
    deliver.mockClear();
    boot('0.147.0');
    expect(await sent()).toEqual([
      {
        event: 'server_restarted',
        properties: { reason: 'unclean', $process_person_profile: false },
      },
    ]);
  });

  it('says requested after a restart someone asked for', async () => {
    boot('0.147.0');
    noteRestartRequested();
    await stop();
    boot('0.147.0');
    expect(await sent()).toEqual([
      {
        event: 'server_restarted',
        properties: { reason: 'requested', $process_person_profile: false },
      },
    ]);
  });

  it('says requested after the desktop app restarts or updates it', async () => {
    boot('0.147.0');
    // The desktop entry's path in: its shutdown message, marked a restart.
    const note = (globalThis as Record<symbol, unknown>)[DESKTOP_RESTART_NOTE] as () => void;
    note();
    await stop();
    boot('0.147.0');
    expect(await sent()).toEqual([
      {
        event: 'server_restarted',
        properties: { reason: 'requested', $process_person_profile: false },
      },
    ]);
  });

  it('is not sent after a plain stop', async () => {
    boot('0.147.0');
    await stop();
    boot('0.147.0');
    expect(await sent()).toEqual([]);
    const state = JSON.parse(fs.readFileSync(path.join(dorkHome, FUNNEL_STATE_FILENAME), 'utf8'));
    expect(state.run).toBe('running');
  });
});

describe('onboarding events', () => {
  it('sends each step once, the Welcome pick, and the finish once', async () => {
    const cfg = fakeConfig();
    cfg.onboarding.completedAt = null;
    boot('0.147.0', cfg);

    cfg.change({ firstRunPath: 'own' });
    cfg.change({ completedSteps: ['power'] });
    cfg.change({ completedSteps: ['power', 'meet-dorkbot'] });
    cfg.change({ completedSteps: ['power', 'meet-dorkbot'] });
    cfg.change({ completedAt: '2026-12-09T10:05:00Z' });
    cfg.change({ completedAt: '2026-12-09T10:06:00Z' });

    const events = (await sent()).map((e) => [e.event, e.properties.step ?? null]);
    expect(events).toEqual([
      ['onboarding_step_completed', 'welcome'],
      ['onboarding_step_completed', 'power'],
      ['onboarding_step_completed', 'meet-dorkbot'],
      ['onboarding_completed', null],
    ]);
  });
});

describe('a choice made on the command line', () => {
  it('is sent once with surface cli, and its note is removed', async () => {
    fs.writeFileSync(path.join(dorkHome, TELEMETRY_CLI_CHOICE_FILENAME), '{}\n');
    boot('0.147.0', fakeConfig(), { regionGated: () => true });
    expect(await sent()).toEqual([
      {
        event: 'telemetry_choice_made',
        properties: { surface: 'cli', regionGated: true, $process_person_profile: false },
      },
    ]);
    expect(fs.existsSync(path.join(dorkHome, TELEMETRY_CLI_CHOICE_FILENAME))).toBe(false);
    await stop();

    boot('0.147.0');
    expect(await sent()).toEqual([]);
  });

  it('is removed unreported when sharing was turned off since', async () => {
    fs.writeFileSync(path.join(dorkHome, TELEMETRY_CLI_CHOICE_FILENAME), '{}\n');
    const cfg = fakeConfig();
    cfg.telemetry.usage = false;
    boot('0.147.0', cfg);
    expect(await sent()).toEqual([]);
    expect(fs.existsSync(path.join(dorkHome, TELEMETRY_CLI_CHOICE_FILENAME))).toBe(false);
  });
});

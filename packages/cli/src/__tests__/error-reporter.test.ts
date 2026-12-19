/**
 * Tests for the CLI error-reporter adapter (DOR-318): reading opt-in consent
 * from config.json, the consent + env-kill-switch gate (no DSN anymore), and
 * that a live reporter sends a scrubbed `$exception` batch to the owned ingest.
 * Scrubbing/mapping are covered by the shared `@dorkos/shared/error-report` tests.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { telemetryInstallOs } from '@dorkos/shared/telemetry-envelope';

import {
  initCliErrorReporting,
  installCliErrorHandlers,
  readErrorReportingConsent,
  readTelemetryId,
  type CliErrorReporter,
} from '../lib/error-reporter.js';

// These tests intentionally set and read process.env kill switches / debug to
// exercise the gate, so the "read env via env.ts" rule does not apply here.

function makeDorkHome(config?: unknown): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-err-'));
  if (config !== undefined) {
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config), 'utf-8');
  }
  return dir;
}

describe('readErrorReportingConsent', () => {
  it('returns true only when telemetry.errorReporting === true', () => {
    expect(readErrorReportingConsent(makeDorkHome({ telemetry: { errorReporting: true } }))).toBe(
      true
    );
    expect(readErrorReportingConsent(makeDorkHome({ telemetry: { errorReporting: false } }))).toBe(
      false
    );
    expect(readErrorReportingConsent(makeDorkHome({ telemetry: {} }))).toBe(false);
  });

  it('returns false for a missing or corrupt config', () => {
    expect(readErrorReportingConsent(makeDorkHome())).toBe(false); // no file
    const dir = makeDorkHome();
    fs.writeFileSync(path.join(dir, 'config.json'), '{not json', 'utf-8');
    expect(readErrorReportingConsent(dir)).toBe(false);
  });
});

describe('readTelemetryId (DOR-5010)', () => {
  it('reads the usage-data id when there is one, never the install id', () => {
    const dir = makeDorkHome();
    fs.writeFileSync(path.join(dir, 'telemetry-install-id'), 'install-1');
    fs.writeFileSync(path.join(dir, 'telemetry-id'), 'usage-1\n');
    expect(readTelemetryId(dir)).toBe('usage-1');
  });

  it('uses the install id while the usage-data id has never been seeded', () => {
    const dir = makeDorkHome();
    fs.writeFileSync(path.join(dir, 'telemetry-install-id'), 'install-1');
    expect(readTelemetryId(dir)).toBe('install-1');
  });

  it('a forgotten id that is not remade yet gives a random id, not the install id', () => {
    const dir = makeDorkHome();
    fs.writeFileSync(path.join(dir, 'telemetry-install-id'), 'install-1');
    fs.writeFileSync(path.join(dir, 'telemetry-id.seeded'), '');
    const id = readTelemetryId(dir);
    expect(id).not.toBe('install-1');
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(fs.readdirSync(dir).sort()).toEqual(['telemetry-id.seeded', 'telemetry-install-id']);
  });
});

describe('initCliErrorReporting — consent + env gate', () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    delete process.env.DO_NOT_TRACK;
    delete process.env.DORKOS_TELEMETRY_DISABLED;
    delete process.env.DORKOS_TELEMETRY_DEBUG;
    delete process.env.DORKOS_TELEMETRY_SINK;
    process.env.DORKOS_DISTRIBUTION = savedEnv.DORKOS_DISTRIBUTION;
    if (savedEnv.DORKOS_DISTRIBUTION === undefined) delete process.env.DORKOS_DISTRIBUTION;
    process.env.NODE_ENV = savedEnv.NODE_ENV;
    vi.restoreAllMocks();
  });

  it('returns null when consent is false', () => {
    const dorkHome = makeDorkHome({ telemetry: { errorReporting: false } });
    expect(initCliErrorReporting({ dorkHome, version: '0.46.0' })).toBeNull();
  });

  it('returns null when an env kill switch is set, even if opted in', () => {
    process.env.DO_NOT_TRACK = '1';
    const dorkHome = makeDorkHome({ telemetry: { errorReporting: true } });
    expect(initCliErrorReporting({ dorkHome, version: '0.46.0' })).toBeNull();
  });

  it('returns a reporter when opted in and no kill switch is set (no DSN needed)', () => {
    const dorkHome = makeDorkHome({ telemetry: { errorReporting: true } });
    expect(initCliErrorReporting({ dorkHome, version: '0.46.0' })).not.toBeNull();
  });

  it('reports only while the telemetry sink is unset or dorkos, and fails closed otherwise', () => {
    const dorkHome = makeDorkHome({ telemetry: { errorReporting: true } });
    for (const sink of ['dorkos', ' DorkOS ']) {
      process.env.DORKOS_TELEMETRY_SINK = sink;
      expect(initCliErrorReporting({ dorkHome, version: '0.46.0' }), sink).not.toBeNull();
    }
    for (const sink of ['none', 'posthog', 'posthgo']) {
      process.env.DORKOS_TELEMETRY_SINK = sink;
      expect(initCliErrorReporting({ dorkHome, version: '0.46.0' }), sink).toBeNull();
    }
  });

  it('capture sends a scrubbed $exception batch to the owned ingest', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const dorkHome = makeDorkHome({ telemetry: { errorReporting: true } });

    const reporter = initCliErrorReporting({ dorkHome, version: '0.46.0' });
    await reporter!.capture(new Error('boom at /Users/alice/x with sk-abcdefgh12345678'));

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://dorkos.ai/api/telemetry/events');
    const body = (init.body as string) ?? '';
    expect(body).not.toContain('alice');
    expect(body).not.toContain('sk-abcdefgh12345678');
    expect(body).toContain('"event":"$exception"');
    expect(body).toContain('"surface":"cli"');
    vi.unstubAllGlobals();
  });

  it('capture names the install: its operating system and how the CLI was installed (DOR-5731)', async () => {
    const dorkHome = makeDorkHome({ telemetry: { errorReporting: true } });
    delete process.env.DORKOS_DISTRIBUTION;
    const cases = [
      ['/opt/homebrew/Cellar/dorkos/1.0.0/libexec/bin/cli.js', 'homebrew'],
      ['/usr/lib/node_modules/dorkos/dist/bin/cli.js', 'npm'],
      ['/srv/checkout/packages/cli/dist/bin/cli.js', 'other'],
    ] as const;
    for (const [entryPath, installChannel] of cases) {
      const fetchSpy = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
      vi.stubGlobal('fetch', fetchSpy);
      const reporter = initCliErrorReporting({ dorkHome, version: '0.46.0', entryPath });
      await reporter!.capture(new Error('boom'));
      const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      const { events } = JSON.parse(init.body as string) as { events: Record<string, unknown>[] };
      expect(events[0], entryPath).toMatchObject({
        installOs: telemetryInstallOs(process.platform),
        installChannel,
      });
    }
    // The one inherited kind kept is the Docker image's own.
    process.env.DORKOS_DISTRIBUTION = 'docker';
    const fetchSpy = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const entryPath = cases[1][0];
    await initCliErrorReporting({ dorkHome, version: '0.46.0', entryPath })!.capture(
      new Error('x')
    );
    expect(String((fetchSpy.mock.calls[0]![1] as RequestInit).body)).toContain(
      '"installChannel":"docker"'
    );
    vi.unstubAllGlobals();
  });

  it('capture in debug mode prints and sends nothing', async () => {
    process.env.DORKOS_TELEMETRY_DEBUG = '1';
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const writeSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const dorkHome = makeDorkHome({ telemetry: { errorReporting: true } });

    const reporter = initCliErrorReporting({ dorkHome, version: '0.46.0' });
    await reporter!.capture(new Error('boom'));

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(writeSpy).toHaveBeenCalledWith(expect.stringContaining('$exception'));
    vi.unstubAllGlobals();
  });
});

describe('installCliErrorHandlers', () => {
  const before = {
    ue: process.listenerCount('uncaughtException'),
    ur: process.listenerCount('unhandledRejection'),
  };

  afterEach(() => {
    // Ensure no leaked listeners between tests.
    expect(process.listenerCount('uncaughtException')).toBe(before.ue);
    expect(process.listenerCount('unhandledRejection')).toBe(before.ur);
  });

  it('adds handlers and the returned uninstall removes exactly them', () => {
    const reporter: CliErrorReporter = { capture: vi.fn().mockResolvedValue(undefined) };
    const uninstall = installCliErrorHandlers(reporter);
    expect(process.listenerCount('uncaughtException')).toBe(before.ue + 1);
    expect(process.listenerCount('unhandledRejection')).toBe(before.ur + 1);
    uninstall();
  });

  it('reporting OFF: no CLI handler is installed, so Node crash-on-rejection stands', () => {
    // Mirrors cli.ts: only install for a non-null reporter. initCliErrorReporting
    // returns null when reporting is off, so no listener is added and an
    // unhandled rejection keeps its default non-zero-exit behavior.
    const reporter: CliErrorReporter | null = null;
    const uninstall = reporter ? installCliErrorHandlers(reporter) : undefined;
    expect(uninstall).toBeUndefined();
    expect(process.listenerCount('unhandledRejection')).toBe(before.ur);
  });

  it('reporting ON: an unhandled rejection still exits non-zero, after attempting the send', async () => {
    const capture = vi.fn().mockResolvedValue(undefined);
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const priorRejection = process.listeners('unhandledRejection');
    const uninstall = installCliErrorHandlers({ capture });
    const added = process
      .listeners('unhandledRejection')
      .filter((l) => !priorRejection.includes(l));
    expect(added).toHaveLength(1);

    (added[0] as (reason: unknown) => void)(new Error('boom'));
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(1));
    // Send was attempted before the exit fired (fatal-flush, not dropped).
    expect(capture).toHaveBeenCalledTimes(1);

    uninstall();
    exitSpy.mockRestore();
    errSpy.mockRestore();
  });
});

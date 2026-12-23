/**
 * Tests for the anonymous daily heartbeat reporter.
 *
 * Covers the consent gate (the load-bearing "does NOT fire without consent"
 * guarantee), the daily-due cadence, and a privacy allow-list + no-PII check
 * on the exact payload. Mocks `node:fs/promises` (last-sent marker + instance
 * id never touch disk); a dispatcher double captures what is handed on.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import os from 'node:os';
import { UserConfigSchema } from '@dorkos/shared/config-schema';
import type { HeartbeatCountValues } from '@dorkos/shared/heartbeat-telemetry';
import { telemetryDropCounts } from '@dorkos/shared/telemetry-registry';

const { mockReadFile, mockWriteFile, mockMkdir } = vi.hoisted(() => ({
  mockReadFile: vi.fn(),
  mockWriteFile: vi.fn(),
  mockMkdir: vi.fn(),
}));

vi.mock('node:fs/promises', () => ({
  default: { readFile: mockReadFile, writeFile: mockWriteFile, mkdir: mockMkdir },
  readFile: mockReadFile,
  writeFile: mockWriteFile,
  mkdir: mockMkdir,
}));

import {
  buildHeartbeatPayload,
  isHeartbeatDue,
  maybeSendHeartbeat,
  registerHeartbeat,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_JITTER_MAX_MS,
  heartbeatCheckDelay,
  LAST_SENT_FILENAME,
  type HeartbeatOptions,
} from '../heartbeat-reporter.js';
import type { DeliverTelemetry } from '../../sink/telemetry-kinds.js';

const DORK_HOME = '/tmp/test-dork-home-heartbeat';
const DORKOS_VERSION = '9.9.9-heartbeat-test';

const ALLOWED_KEYS = [
  'instanceId',
  'dorkosVersion',
  'os',
  'runtimesConfigured',
  'tunnelEnabled',
  'cloudLinked',
  'counts',
] as const;

const counts: HeartbeatCountValues = { agents: 37, tasks: 2, relayAdapters: 1 };
/** The same counts as the heartbeat sends them: ranges only (DOR-5655). */
const sentCounts = { agents: '21-50', tasks: '2-5', relayAdapters: '1' };

let deliver = vi.fn<DeliverTelemetry>();

/** The heartbeat handed to the dispatcher on its first call, and its JSON. */
function handedOn(): { body: Record<string, unknown>; bodyString: string } {
  const [kind, payloads] = deliver.mock.calls[0];
  expect(kind).toBe('heartbeat');
  const body = payloads[0] as Record<string, unknown>;
  return { body, bodyString: JSON.stringify(body) };
}

function makeOptions(overrides: Partial<HeartbeatOptions> = {}): HeartbeatOptions {
  return {
    consent: true,
    isConsentLive: () => true,
    debug: false,
    dorkHome: DORK_HOME,
    dorkosVersion: DORKOS_VERSION,
    runtimesConfigured: ['claude-code', 'codex'],
    tunnelEnabled: false,
    cloudLinked: false,
    collectCounts: () => counts,
    deliver,
    ...overrides,
  };
}

describe('heartbeat-reporter', () => {
  beforeEach(() => {
    mockReadFile.mockReset();
    mockWriteFile.mockReset();
    mockMkdir.mockReset();
    mockMkdir.mockResolvedValue(undefined);
    mockWriteFile.mockResolvedValue(undefined);
    // Default: no instance-id file and no last-sent marker → generate id, due.
    mockReadFile.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));

    deliver = vi.fn<DeliverTelemetry>().mockResolvedValue(undefined);
  });

  describe('daily check', () => {
    it('waits a day plus full jitter, never less and never past the cap', () => {
      expect(heartbeatCheckDelay(() => 0)).toBe(HEARTBEAT_INTERVAL_MS);
      expect(heartbeatCheckDelay(() => 0.5)).toBe(
        HEARTBEAT_INTERVAL_MS + HEARTBEAT_JITTER_MAX_MS / 2
      );
      expect(heartbeatCheckDelay(() => 0.999999)).toBeLessThan(
        HEARTBEAT_INTERVAL_MS + HEARTBEAT_JITTER_MAX_MS
      );
      expect(heartbeatCheckDelay(() => -1)).toBe(HEARTBEAT_INTERVAL_MS);
      expect(heartbeatCheckDelay(() => 9)).toBe(HEARTBEAT_INTERVAL_MS + HEARTBEAT_JITTER_MAX_MS);
    });

    it('checks once a day, not hourly', async () => {
      vi.useFakeTimers();
      try {
        registerHeartbeat(makeOptions());
        await vi.advanceTimersByTimeAsync(0);
        const startup = deliver.mock.calls.length;
        mockReadFile.mockClear();
        await vi.advanceTimersByTimeAsync(23 * 60 * 60 * 1000);
        expect(mockReadFile).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000 + 1);
        expect(mockReadFile).toHaveBeenCalled();
        expect(deliver.mock.calls.length).toBeGreaterThan(startup);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('consent gate', () => {
    it('maybeSendHeartbeat hands nothing on and touches no disk when consent is false', async () => {
      const sent = await maybeSendHeartbeat(makeOptions({ consent: false }));

      expect(sent).toBe(false);
      expect(deliver).not.toHaveBeenCalled();
      expect(mockReadFile).not.toHaveBeenCalled();
      expect(mockWriteFile).not.toHaveBeenCalled();
    });

    it('registerHeartbeat does not fire or schedule anything when consent is false', async () => {
      const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
      const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');

      registerHeartbeat(makeOptions({ consent: false }));
      // Let any (incorrectly) scheduled microtask settle.
      await Promise.resolve();

      expect(deliver).not.toHaveBeenCalled();
      expect(mockReadFile).not.toHaveBeenCalled();
      expect(setIntervalSpy).not.toHaveBeenCalled();
      expect(setTimeoutSpy).not.toHaveBeenCalled();
      setIntervalSpy.mockRestore();
      setTimeoutSpy.mockRestore();
    });
  });

  describe('debug mode', () => {
    it('hands the heartbeat on but never writes the cadence marker', async () => {
      const sent = await maybeSendHeartbeat(makeOptions({ debug: true }));

      // The dispatcher prints it instead of sending it (its own tests cover that).
      expect(sent).toBe(true);
      expect(deliver).toHaveBeenCalledTimes(1);
      // The cadence marker is never written in debug mode, so the heartbeat can
      // be re-inspected on every start.
      const wroteMarker = mockWriteFile.mock.calls.some((c) =>
        String(c[0]).endsWith(LAST_SENT_FILENAME)
      );
      expect(wroteMarker).toBe(false);
    });
  });

  describe('cadence', () => {
    it('isHeartbeatDue is true when never sent', () => {
      expect(isHeartbeatDue(null, Date.now())).toBe(true);
    });

    it('isHeartbeatDue respects the daily interval', () => {
      const now = 1_000_000_000_000;
      expect(isHeartbeatDue(now - HEARTBEAT_INTERVAL_MS + 1, now)).toBe(false);
      expect(isHeartbeatDue(now - HEARTBEAT_INTERVAL_MS, now)).toBe(true);
    });

    it('does not send when a recent heartbeat exists', async () => {
      mockReadFile.mockResolvedValue(String(Date.now()));

      const sent = await maybeSendHeartbeat(makeOptions());

      expect(sent).toBe(false);
      expect(deliver).not.toHaveBeenCalled();
    });

    it('sends and records the timestamp when due', async () => {
      const sent = await maybeSendHeartbeat(makeOptions());

      expect(sent).toBe(true);
      expect(deliver).toHaveBeenCalledTimes(1);
      expect(handedOn().body.instanceId).toEqual(expect.any(String));
      // Records last-sent (writes both the new instance id and the marker).
      expect(mockWriteFile).toHaveBeenCalled();
    });
  });

  describe('privacy', () => {
    it('sends only allow-listed keys', async () => {
      await maybeSendHeartbeat(makeOptions());

      const { body } = handedOn();
      const allowed = new Set<string>(ALLOWED_KEYS);
      for (const key of Object.keys(body)) {
        expect(allowed.has(key)).toBe(true);
      }
      expect(body.counts).toEqual(sentCounts);
      expect(JSON.stringify(body.counts)).not.toContain('37');
      expect(body.dorkosVersion).toBe(DORKOS_VERSION);
    });

    it('never includes runtime PII (hostname, username, cwd)', async () => {
      const hostname = os.hostname();
      const username = os.userInfo().username;
      const cwd = process.cwd();

      await maybeSendHeartbeat(makeOptions());

      const { bodyString } = handedOn();
      expect(bodyString).not.toContain(hostname);
      expect(bodyString).not.toContain(username);
      expect(bodyString).not.toContain(cwd);
      expect(bodyString).not.toMatch(/"\/(?:Users|home|var|etc|opt)/);
    });

    // The profile never leaves the machine (spec user-profile-onboarding
    // §Privacy invariant). HeartbeatPayload is a closed interface with no
    // profile field; this pins that a config carrying a fully-populated
    // profile still contributes nothing profile-shaped to the wire body when
    // the inputs are derived from it the way the boot wiring does. What it
    // proves is exactly that: the sentinel values and the key `profile` are
    // absent from THIS body. A new payload field that reads the profile
    // through some other route is caught by the exact-shape pin in
    // `buildHeartbeatPayload emits exactly the allow-listed shape` below, not
    // by this test alone.
    it('a fully-populated profile never reaches the heartbeat wire body', async () => {
      const SENTINELS = [
        'SENTINEL-ROLE-hiring',
        'SENTINEL-TOOL-greenhouse',
        'SENTINEL-NAME-dalton',
      ];
      const config = UserConfigSchema.parse({
        version: 1,
        profile: {
          roles: [SENTINELS[0]],
          tools: [SENTINELS[1]],
          displayName: SENTINELS[2],
          rolePromptDismissedAt: '2026-07-29T00:00:00.000Z',
        },
        telemetry: { heartbeat: true, userHasDecided: true },
      });

      // Mirror the boot wiring: every heartbeat input that reads config is
      // derived from THIS config, so anything the payload could carry from a
      // profile-bearing config would show up here.
      await maybeSendHeartbeat(
        makeOptions({
          runtimesConfigured: ['claude-code'],
          tunnelEnabled: config.tunnel.enabled,
          cloudLinked: config.cloud.instanceToken != null,
        })
      );

      const { bodyString } = handedOn();
      for (const sentinel of SENTINELS) {
        expect(bodyString).not.toContain(sentinel);
      }
      const body = JSON.parse(bodyString) as Record<string, unknown>;
      expect(Object.keys(body)).not.toContain('profile');
      expect(bodyString.toLowerCase()).not.toContain('"profile"');
    });

    it('drops and counts a heartbeat the telemetry registry refuses, sending nothing', async () => {
      const before = telemetryDropCounts().heartbeat_sent ?? 0;
      await maybeSendHeartbeat(makeOptions({ runtimesConfigured: ['x'.repeat(65)] }));
      expect(deliver).not.toHaveBeenCalled();
      expect(telemetryDropCounts().heartbeat_sent).toBe(before + 1);
    });

    it('in debug mode names the failing fields, never their values', async () => {
      const writeSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      await maybeSendHeartbeat(
        makeOptions({ debug: true, runtimesConfigured: ['made-up-runtime'.padEnd(65, 'x')] })
      );
      const printed = writeSpy.mock.calls.map(([line]) => String(line)).join('');
      writeSpy.mockRestore();
      expect(printed).toContain(
        'dropped: heartbeat_sent, failed registry check at runtimesConfigured.0'
      );
      expect(printed).not.toContain('made-up-runtime');
    });
  });

  describe('buildHeartbeatPayload', () => {
    it('derives os from the running platform and passes fields through', () => {
      const payload = buildHeartbeatPayload({
        instanceId: 'id-1',
        dorkosVersion: DORKOS_VERSION,
        runtimesConfigured: ['claude-code'],
        tunnelEnabled: true,
        cloudLinked: true,
        counts,
      });
      expect(payload.os).toBe(`${process.platform}-${process.arch}`);
      expect(payload.tunnelEnabled).toBe(true);
      expect(payload.cloudLinked).toBe(true);
      expect(payload.instanceId).toBe('id-1');
    });

    // The exact-shape pin behind the privacy tests above: `toStrictEqual`
    // fails on ANY extra key, including one whose value happens to be
    // undefined — which JSON.stringify would silently drop from the wire
    // body, so the string-based sentinel checks alone could not see it.
    it('emits exactly the allow-listed shape, nothing more', () => {
      const payload = buildHeartbeatPayload({
        instanceId: 'id-1',
        dorkosVersion: DORKOS_VERSION,
        runtimesConfigured: ['claude-code'],
        tunnelEnabled: false,
        cloudLinked: false,
        counts,
      });
      expect(payload).toStrictEqual({
        instanceId: 'id-1',
        dorkosVersion: DORKOS_VERSION,
        os: `${process.platform}-${process.arch}`,
        runtimesConfigured: ['claude-code'],
        tunnelEnabled: false,
        cloudLinked: false,
        counts: sentCounts,
      });
    });
  });
});

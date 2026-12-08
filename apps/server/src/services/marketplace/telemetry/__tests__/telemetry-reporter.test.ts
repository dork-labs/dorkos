/**
 * Tests for the dorkos.ai marketplace telemetry reporter.
 *
 * Mocks `node:fs/promises` (so install-id reads/writes never touch disk) and
 * hands the reporter the real telemetry dispatcher over a fake `fetch` (so we
 * can assert the wire-format payload). Each test starts from a clean reporter
 * slot via `_resetTelemetryReporter()`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockReadFile, mockWriteFile, mockMkdir } = vi.hoisted(() => ({
  mockReadFile: vi.fn(),
  mockWriteFile: vi.fn(),
  mockMkdir: vi.fn(),
}));

vi.mock('node:fs/promises', () => ({
  default: {
    readFile: mockReadFile,
    writeFile: mockWriteFile,
    mkdir: mockMkdir,
  },
  readFile: mockReadFile,
  writeFile: mockWriteFile,
  mkdir: mockMkdir,
}));

import { InstallTelemetryEventSchema } from '@dorkos/shared/marketplace-install-telemetry';
import { telemetryDropCounts } from '@dorkos/shared/telemetry-registry';

import {
  _resetTelemetryReporter,
  reportInstallEvent,
  type InstallEvent,
} from '../telemetry-hook.js';
import { buildPayload, registerDorkosCommunityTelemetry } from '../telemetry-reporter.js';
import { createTelemetryDispatch } from '../../../telemetry/sink/telemetry-dispatch.js';
import type { DeliverTelemetry } from '../../../telemetry/sink/telemetry-kinds.js';

const DORK_HOME = '/tmp/test-dork-home';
const TELEMETRY_ENDPOINT = 'https://dorkos.ai/api/telemetry/install';
const DORKOS_VERSION = '1.2.3';

const sampleEvent: InstallEvent = {
  packageName: 'code-reviewer',
  marketplace: 'dorkos-community',
  fromPublicMarketplace: true,
  type: 'agent',
  outcome: 'success',
  durationMs: 4321,
  sourceType: 'relative-path',
};

const sampleFailureEvent: InstallEvent = {
  ...sampleEvent,
  outcome: 'failure',
  errorCode: 'NETWORK_ERROR',
};

describe('telemetry-reporter', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let deliver: DeliverTelemetry;

  beforeEach(() => {
    _resetTelemetryReporter();
    mockReadFile.mockReset();
    mockWriteFile.mockReset();
    mockMkdir.mockReset();
    mockMkdir.mockResolvedValue(undefined);
    mockWriteFile.mockResolvedValue(undefined);

    fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    deliver = createTelemetryDispatch({
      readEnv: () => ({}),
      readConsent: () => true,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
  });

  describe('registerDorkosCommunityTelemetry', () => {
    it('does NOT register a reporter when consent is false', async () => {
      registerDorkosCommunityTelemetry({
        consent: false,
        isConsentLive: () => true,
        dorkHome: DORK_HOME,
        dorkosVersion: DORKOS_VERSION,
        debug: false,
        deliver,
      });

      await reportInstallEvent(sampleEvent);

      expect(fetchMock).not.toHaveBeenCalled();
      expect(mockReadFile).not.toHaveBeenCalled();
      expect(mockWriteFile).not.toHaveBeenCalled();
    });

    it('registers a reporter that POSTs the correct URL and JSON body when consent is true', async () => {
      mockReadFile.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));

      registerDorkosCommunityTelemetry({
        consent: true,
        isConsentLive: () => true,
        dorkHome: DORK_HOME,
        dorkosVersion: DORKOS_VERSION,
        debug: false,
        deliver,
      });
      await reportInstallEvent(sampleEvent);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(TELEMETRY_ENDPOINT);
      expect(init.method).toBe('POST');
      expect((init.headers as Record<string, string>)['content-type']).toBe('application/json');

      const body = JSON.parse(init.body as string) as Record<string, unknown>;
      expect(body).toMatchObject({
        packageName: 'code-reviewer',
        marketplace: 'dorkos-community',
        type: 'agent',
        outcome: 'success',
        durationMs: 4321,
        dorkosVersion: DORKOS_VERSION,
        sourceType: 'relative-path',
      });
      expect(typeof body.installId).toBe('string');
      expect((body.installId as string).length).toBeGreaterThan(0);
    });

    // The contract with the site (DOR-4988): the body the reporter really POSTs
    // must pass the very schema `/api/telemetry/install` validates with, or
    // every event is a 400 and nothing is counted.
    it.each([
      ['a success', sampleEvent],
      ['a failure', sampleFailureEvent],
    ])('sends %s body the site route accepts', async (_label, event) => {
      mockReadFile.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));

      registerDorkosCommunityTelemetry({
        consent: true,
        isConsentLive: () => true,
        dorkHome: DORK_HOME,
        dorkosVersion: DORKOS_VERSION,
        debug: false,
        deliver,
      });
      await reportInstallEvent(event);

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const parsed = InstallTelemetryEventSchema.safeParse(JSON.parse(init.body as string));
      expect(parsed.error?.issues).toBeUndefined();
      expect(parsed.success).toBe(true);
    });

    it('drops and counts an event the telemetry registry refuses, sending nothing', async () => {
      mockReadFile.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      const before = telemetryDropCounts().package_installed ?? 0;

      registerDorkosCommunityTelemetry({
        consent: true,
        isConsentLive: () => true,
        dorkHome: DORK_HOME,
        dorkosVersion: DORKOS_VERSION,
        debug: false,
        deliver,
      });
      await reportInstallEvent({ ...sampleFailureEvent, errorCode: 'E'.repeat(80) });

      expect(fetchMock).not.toHaveBeenCalled();
      expect(telemetryDropCounts().package_installed).toBe(before + 1);
    });

    it('in debug mode names the failing field, never its value', async () => {
      mockReadFile.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      const writeSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);

      registerDorkosCommunityTelemetry({
        consent: true,
        isConsentLive: () => true,
        dorkHome: DORK_HOME,
        dorkosVersion: DORKOS_VERSION,
        debug: true,
        deliver,
      });
      await reportInstallEvent({
        ...sampleFailureEvent,
        errorCode: 'Could not reach acme-internal',
      });

      const printed = writeSpy.mock.calls.map(([line]) => String(line)).join('');
      writeSpy.mockRestore();
      expect(printed).toContain('dropped: package_installed, failed registry check at errorCode');
      expect(printed).not.toContain('acme-internal');
    });
  });

  // DOR-4993: a name from a private marketplace or a direct link can say what a
  // person or company is building. Only the public marketplaces DorkOS ships
  // with leave names as written; which ones those are is decided by name and
  // address in `buildInstallEvent` (see install-event.test.ts).
  describe('names from outside the public marketplaces', () => {
    const HASHED = /^h:[0-9a-f]{16}$/;
    const privateEvent: InstallEvent = {
      ...sampleEvent,
      packageName: 'acme-payroll-agent',
      marketplace: 'acme-internal',
      fromPublicMarketplace: false,
      sourceType: 'github',
    };

    it('sends a private marketplace package and its marketplace as stable hashes', () => {
      const payload = buildPayload(privateEvent, 'install-id', DORKOS_VERSION);
      const again = buildPayload(privateEvent, 'other-install', DORKOS_VERSION);

      expect(payload.packageName).toMatch(HASHED);
      expect(payload.marketplace).toMatch(HASHED);
      expect(payload.packageName).not.toBe(payload.marketplace);
      // Stable, so repeat installs of one package still count as one package.
      expect(again.packageName).toBe(payload.packageName);
      expect(JSON.stringify(payload)).not.toMatch(/acme/);
    });

    it('hashes the package name of a direct-link install but keeps the <direct> label', () => {
      const payload = buildPayload(
        { ...privateEvent, marketplace: '<direct>' },
        'install-id',
        DORKOS_VERSION
      );
      expect(payload.packageName).toMatch(HASHED);
      expect(payload.marketplace).toBe('<direct>');
    });

    it('keeps the fixed placeholders, which say nothing about the package', () => {
      for (const label of ['<local>', '<unresolved>']) {
        const payload = buildPayload(
          { ...privateEvent, packageName: label, marketplace: '<direct>' },
          'install-id',
          DORKOS_VERSION
        );
        expect(payload.packageName).toBe(label);
      }
    });

    it('hashes a long private name rather than marking it too long', () => {
      const payload = buildPayload(
        { ...privateEvent, packageName: 'x'.repeat(200) },
        'install-id',
        DORKOS_VERSION
      );
      expect(payload.packageName).toMatch(HASHED);
    });

    it('sends a hashed body the site route accepts', async () => {
      mockReadFile.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));

      registerDorkosCommunityTelemetry({
        consent: true,
        isConsentLive: () => true,
        dorkHome: DORK_HOME,
        dorkosVersion: DORKOS_VERSION,
        debug: false,
        deliver,
      });
      await reportInstallEvent(privateEvent);

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const parsed = InstallTelemetryEventSchema.safeParse(JSON.parse(init.body as string));
      expect(parsed.error?.issues).toBeUndefined();
      expect(parsed.data?.packageName).toMatch(HASHED);
    });
  });

  describe('buildPayload', () => {
    it('emits no PII fields beyond the documented contract', () => {
      const payload = buildPayload(sampleFailureEvent, 'install-id', DORKOS_VERSION);
      const allowedKeys = new Set([
        'packageName',
        'marketplace',
        'type',
        'outcome',
        'durationMs',
        'errorCode',
        'installId',
        'dorkosVersion',
        'sourceType',
      ]);
      for (const key of Object.keys(payload)) {
        expect(allowedKeys.has(key)).toBe(true);
      }
    });
  });
});

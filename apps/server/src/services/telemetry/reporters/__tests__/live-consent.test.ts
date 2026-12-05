/**
 * Every telemetry sender re-checks consent right before it sends (DOR-4406).
 *
 * Each sender starts with consent on, as at boot. Then the person turns the
 * channel off, and the next send must not reach the network: no restart
 * needed. The same case with consent still on proves each scenario really
 * sends, and a consent reader that throws counts as no.
 *
 * The edges are the only fakes: `fetch` (global, or the injected `fetchImpl`)
 * and a throwaway data folder for the anonymous install id.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  _resetTelemetryReporter,
  reportInstallEvent,
} from '../../../marketplace/telemetry/telemetry-hook.js';
import { registerDorkosCommunityTelemetry } from '../../../marketplace/telemetry/telemetry-reporter.js';
import {
  flushAiMetadata,
  registerAiMetadataReporter,
  reportAiTurn,
  shutdownAiMetadataReporter,
} from '../ai-metadata-reporter.js';
import { captureServerError, registerServerErrorReporting } from '../error-reporter.js';
import { maybeSendHeartbeat } from '../heartbeat-reporter.js';
import {
  flushUsageEvents,
  registerUsageReporter,
  reportUsageEvent,
  shutdownUsageReporter,
} from '../usage-reporter.js';

const VERSION = '9.9.9-live-consent-test';
const NEVER = 1_000_000_000;

let dorkHome: string;
let fetchMock: ReturnType<typeof vi.fn>;

/**
 * One sender: `start` registers it with consent on (as at boot) and may queue
 * work while consent holds; `send` then asks it to send.
 */
interface Sender {
  name: string;
  start: (live: () => boolean) => void;
  send: () => Promise<unknown>;
}

const senders: Sender[] = [
  {
    name: 'heartbeat',
    start: (live) => {
      heartbeatLive = live;
    },
    send: () =>
      maybeSendHeartbeat({
        consent: true,
        isConsentLive: heartbeatLive,
        debug: false,
        dorkHome,
        dorkosVersion: VERSION,
        runtimesConfigured: ['claude-code'],
        tunnelEnabled: false,
        cloudLinked: false,
        collectCounts: () => ({ agents: 1, tasks: 0, relayAdapters: 0 }),
      }),
  },
  {
    name: 'marketplace install',
    start: (live) =>
      registerDorkosCommunityTelemetry({
        consent: true,
        isConsentLive: live,
        dorkHome,
        dorkosVersion: VERSION,
        debug: false,
      }),
    send: () =>
      reportInstallEvent({
        packageName: 'made-up-package',
        marketplace: 'dorkos-community',
        fromPublicMarketplace: true,
        type: 'agent',
        outcome: 'success',
        durationMs: 1200,
        sourceType: 'relative-path',
      }),
  },
  {
    name: 'feature usage',
    start: (live) => {
      registerUsageReporter({
        enabled: true,
        isConsentLive: live,
        debug: false,
        dorkHome,
        dorkosVersion: VERSION,
        flushIntervalMs: NEVER,
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
      reportUsageEvent({ event: 'instance_active', properties: {} });
    },
    send: () => flushUsageEvents(),
  },
  {
    name: 'crash reports',
    start: (live) =>
      registerServerErrorReporting({
        consent: true,
        isConsentLive: live,
        version: VERSION,
        environment: 'test',
        cwd: dorkHome,
        dorkHome,
        debug: false,
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    send: () => captureServerError(new Error('made-up failure')),
  },
  {
    name: 'AI run summaries',
    start: (live) => {
      registerAiMetadataReporter({
        enabled: true,
        isConsentLive: live,
        debug: false,
        dorkHome,
        dorkosVersion: VERSION,
        flushIntervalMs: NEVER,
        fetchImpl: fetchMock as unknown as typeof fetch,
      });
      reportAiTurn({ runtime: 'claude-code', model: 'made-up-model', latencyMs: 900 });
    },
    send: () => flushAiMetadata(),
  },
];

let heartbeatLive: () => boolean = () => true;

beforeEach(() => {
  dorkHome = mkdtempSync(path.join(os.tmpdir(), 'dorkos-live-consent-'));
  fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(async () => {
  _resetTelemetryReporter();
  await shutdownUsageReporter();
  await shutdownAiMetadataReporter();
  registerServerErrorReporting({
    consent: false,
    isConsentLive: () => false,
    version: VERSION,
    environment: 'test',
    cwd: dorkHome,
    dorkHome,
    debug: false,
  });
  fetchMock.mockClear();
  vi.unstubAllGlobals();
  rmSync(dorkHome, { recursive: true, force: true });
});

describe.each(senders)('$name', (sender) => {
  it('sends while consent holds', async () => {
    sender.start(() => true);
    await sender.send();
    expect(fetchMock).toHaveBeenCalled();
  });

  it('sends nothing once the person turns it off, without a restart', async () => {
    let on = true;
    sender.start(() => on);
    on = false;
    await sender.send();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends nothing when consent cannot be read', async () => {
    let readable = true;
    sender.start(() => {
      if (readable) return true;
      throw new Error('made-up config read failure');
    });
    readable = false;
    await sender.send();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('heartbeat, second check', () => {
  it('sends nothing when consent is turned off while the counts are gathered', async () => {
    let on = true;
    const sent = await maybeSendHeartbeat({
      consent: true,
      isConsentLive: () => on,
      debug: false,
      dorkHome,
      dorkosVersion: VERSION,
      runtimesConfigured: ['claude-code'],
      tunnelEnabled: false,
      cloudLinked: false,
      collectCounts: () => {
        on = false;
        return { agents: 1, tasks: 0, relayAdapters: 0 };
      },
    });
    expect(sent).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

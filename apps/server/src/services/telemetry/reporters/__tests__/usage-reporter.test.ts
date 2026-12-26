/**
 * Tests for the anonymous feature-usage reporter (DOR-315).
 *
 * Covers the consent gate (`enabled: false` → nothing handed on; the call site
 * folds channel flag + env kill switch + the captured Tier 1 notice gate into
 * that one boolean — see `decideTier1Boot`), the batch-and-flush behavior,
 * graceful-shutdown flush, and a no-PII assertion on the exact batch.
 * `getOrCreateTelemetryId` is mocked so no disk is touched; a dispatcher double
 * captures what is handed on (the dispatcher has its own tests).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGetOrCreateTelemetryId, heldBy } = vi.hoisted(() => ({
  mockGetOrCreateTelemetryId: vi.fn(),
  // A forget holding sends back, when a test sets one.
  heldBy: { forget: undefined as Promise<void> | undefined },
}));

vi.mock('../../../../lib/identity/telemetry-id.js', () => ({
  getOrCreateTelemetryId: mockGetOrCreateTelemetryId,
  // Every install here was linked with its id sent; install-group.test.ts
  // covers a link that sent none (DOR-5723).
  telemetryIdLinkedAs: async () => true,
  accountLinkHeldUntilNextLink: async () => false,
  onTelemetryIdChange: () => () => {},
  sendUnderTelemetryId: async (_id: string, send: () => Promise<void>) => {
    await heldBy.forget;
    await send();
  },
}));

import {
  registerUsageReporter,
  reportUsageEvent,
  flushUsageEvents,
  shutdownUsageReporter,
} from '../usage-reporter.js';
import type { DeliverTelemetry } from '../../sink/telemetry-kinds.js';

const INSTANCE_ID = '7c6d2b9a-9f44-4f3a-bf67-3f3aa6bbf7c4';
const DORK_HOME = '/tmp/test-dork-home-usage';
const VERSION = '9.9.9-usage-test';

let deliver: ReturnType<typeof vi.fn<DeliverTelemetry>>;

function baseOptions(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    isConsentLive: () => true,
    dorkHome: DORK_HOME,
    dorkosVersion: VERSION,
    deliver,
    ...overrides,
  };
}

beforeEach(() => {
  deliver = vi.fn<DeliverTelemetry>().mockResolvedValue(undefined);
  mockGetOrCreateTelemetryId.mockResolvedValue(INSTANCE_ID);
});

afterEach(async () => {
  heldBy.forget = undefined;
  await shutdownUsageReporter();
  vi.clearAllMocks();
});

describe('usage reporter gating', () => {
  it('does NOT register a sender when enabled is false', async () => {
    registerUsageReporter(baseOptions({ enabled: false }));
    reportUsageEvent({
      event: 'app_started',
      properties: { os: 'linux-x64', runtimesConfigured: 1 },
    });
    await flushUsageEvents();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('reportUsageEvent is a no-op before registration', async () => {
    reportUsageEvent({ event: 'session_created', properties: { runtime: 'codex' } });
    registerUsageReporter(baseOptions());
    await flushUsageEvents();
    // Nothing was queued before registration, so no batch is sent.
    expect(deliver).not.toHaveBeenCalled();
  });
});

describe('batch + flush behavior', () => {
  it('enqueues events and flushes them as one batch', async () => {
    registerUsageReporter(baseOptions());
    reportUsageEvent({
      event: 'app_started',
      properties: { os: 'darwin-arm64', runtimesConfigured: 3 },
    });
    reportUsageEvent({ event: 'session_created', properties: { runtime: 'claude-code' } });

    await flushUsageEvents();

    expect(deliver).toHaveBeenCalledTimes(1);
    const [kind, events] = deliver.mock.calls[0] as [
      string,
      Array<{ event: string; distinctId: string; dorkosVersion: string }>,
    ];
    expect(kind).toBe('events');
    expect(events).toHaveLength(2);
    expect(events[0].distinctId).toBe(INSTANCE_ID);
    expect(events[0].dorkosVersion).toBe(VERSION);
  });

  it('flush is a no-op when the queue is empty', async () => {
    registerUsageReporter(baseOptions());
    await flushUsageEvents();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('drops a malformed event rather than sending it', async () => {
    registerUsageReporter(baseOptions());
    // Cast through unknown to smuggle an unknown property past the type checker.
    reportUsageEvent({
      event: 'session_created',
      properties: { runtime: 'codex', secret: '/Users/kai' },
    } as unknown as Parameters<typeof reportUsageEvent>[0]);
    await flushUsageEvents();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('swallows a delivery rejection without throwing', async () => {
    deliver.mockRejectedValueOnce(new Error('network down'));
    registerUsageReporter(baseOptions());
    reportUsageEvent({ event: 'session_created', properties: { runtime: 'codex' } });
    await expect(flushUsageEvents()).resolves.toBeUndefined();
  });

  it('flushes remaining events on shutdown', async () => {
    registerUsageReporter(baseOptions());
    reportUsageEvent({ event: 'session_created', properties: { runtime: 'opencode' } });
    await shutdownUsageReporter();
    expect(deliver).toHaveBeenCalledTimes(1);
    // A second shutdown is a no-op.
    await shutdownUsageReporter();
    expect(deliver).toHaveBeenCalledTimes(1);
  });
});

describe('person profiles (DOR-4989)', () => {
  type SentEvent = { event: string; properties: Record<string, unknown> };

  /** Report one of each usage event, flush, and return what reached the wire. */
  async function sendAll(): Promise<SentEvent[]> {
    reportUsageEvent({
      event: 'app_started',
      properties: { os: 'linux-x64', runtimesConfigured: 1 },
    });
    reportUsageEvent({ event: 'session_created', properties: { runtime: 'codex' } });
    reportUsageEvent({ event: 'first_run_completed', properties: {} });
    reportUsageEvent({ event: 'instance_active', properties: {} });
    await flushUsageEvents();
    return deliver.mock.calls.at(-1)![1] as SentEvent[];
  }

  it('marks every usage event anonymous when the install is not linked to an account', async () => {
    registerUsageReporter(baseOptions());
    const events = await sendAll();
    expect(events.map((e) => e.event)).toEqual([
      'app_started',
      'session_created',
      'first_run_completed',
      'instance_active',
    ]);
    for (const e of events) expect(e.properties.$process_person_profile).toBe(false);
  });

  it('leaves the mark off when linked with analytics linking on', async () => {
    registerUsageReporter(baseOptions({ isAnalyticsLinkedToAccount: () => true }));
    const events = await sendAll();
    expect(events).toHaveLength(4);
    for (const e of events) expect(e.properties).not.toHaveProperty('$process_person_profile');
  });

  it('reads the link at send time, not once at registration', async () => {
    let linked = false;
    registerUsageReporter(baseOptions({ isAnalyticsLinkedToAccount: () => linked }));
    reportUsageEvent({ event: 'session_created', properties: { runtime: 'codex' } });
    linked = true;
    const events = await sendAll();
    for (const e of events) expect(e.properties).not.toHaveProperty('$process_person_profile');

    linked = false;
    for (const e of await sendAll()) expect(e.properties.$process_person_profile).toBe(false);
  });

  it('drops a linked batch when the computer is unlinked while a forget holds it', async () => {
    let linked = true;
    let release!: () => void;
    heldBy.forget = new Promise((resolve) => (release = resolve));
    registerUsageReporter(baseOptions({ isAnalyticsLinkedToAccount: () => linked }));
    reportUsageEvent({ event: 'session_created', properties: { runtime: 'codex' } });
    const flushing = flushUsageEvents();
    // Long enough for the batch to be built as linked and reach the hold.
    await new Promise((resolve) => setTimeout(resolve, 10));
    linked = false;
    release();
    await flushing;
    expect(deliver).not.toHaveBeenCalled();
  });

  it('stays anonymous when the link check throws', async () => {
    registerUsageReporter(
      baseOptions({
        isAnalyticsLinkedToAccount: () => {
          throw new Error('link manager not ready');
        },
      })
    );
    for (const e of await sendAll()) expect(e.properties.$process_person_profile).toBe(false);
  });
});

describe('privacy — no PII on the wire', () => {
  it('the batch body carries only allowlisted event fields', async () => {
    registerUsageReporter(baseOptions());
    reportUsageEvent({ event: 'session_created', properties: { runtime: 'claude-code' } });
    await flushUsageEvents();

    const bodyStr = JSON.stringify(deliver.mock.calls[0][1]);
    for (const forbidden of ['cwd', 'path', 'prompt', 'email', 'hostname', 'username', 'token']) {
      expect(bodyStr).not.toContain(`"${forbidden}"`);
    }
    // Only the anonymous instance id appears as the identity.
    expect(bodyStr).toContain(INSTANCE_ID);
  });
});

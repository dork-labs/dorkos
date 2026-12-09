/**
 * The product-event helpers (DOR-5002): each turns what a service knows into
 * the event's closed values, sends nothing until a sink is plugged in, and
 * never throws into the caller.
 */
import type { TelemetryEventInput } from '@dorkos/shared/telemetry-events';
import { TelemetryEventInputSchema } from '@dorkos/shared/telemetry-events';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  reportAgentCreated,
  reportApprovalAnswered,
  reportChatOpened,
  reportConnectionGranted,
  reportScheduleCreated,
  reportScheduleRunCompleted,
  setProductEventSink,
  telemetryAgentTemplate,
  telemetryCadence,
  telemetryChatKind,
} from '../product-events.js';

let events: TelemetryEventInput[];

beforeEach(() => {
  events = [];
  setProductEventSink((event) => events.push(event));
});

afterEach(() => {
  setProductEventSink(null);
});

describe('product events', () => {
  it('sends nothing while no sink is plugged in', () => {
    setProductEventSink(null);
    reportChatOpened({ kind: 'interactive' });
    expect(events).toEqual([]);
  });

  it('never throws, even when the sink does', () => {
    setProductEventSink(() => {
      throw new Error('boom');
    });
    expect(() => reportChatOpened({ kind: 'interactive' })).not.toThrow();
  });

  it('builds only events the usage schema accepts', () => {
    reportAgentCreated({ templateSource: undefined, runtime: 'codex', fromMarketplace: false });
    reportApprovalAnswered('denied', '2026-12-09T10:00:00Z', () =>
      Date.parse('2026-12-09T10:00:12Z')
    );
    reportConnectionGranted('some-new-app', 'read-write');
    reportScheduleCreated('0 9 * * 1', 'agent-01');
    reportScheduleRunCompleted('failed', 650_000);
    expect(events).toEqual([
      { event: 'agent_created', properties: { template: 'blank', runtime: 'codex' } },
      { event: 'agent_approval_answered', properties: { outcome: 'deny', latency: '5-30s' } },
      { event: 'connection_granted', properties: { app: 'other', level: 'read-write' } },
      { event: 'schedule_created', properties: { cadence: 'weekly', target: 'agent' } },
      { event: 'schedule_run_completed', properties: { outcome: 'failed', duration: '10m+' } },
    ]);
    for (const event of events)
      expect(TelemetryEventInputSchema.safeParse(event).success).toBe(true);
  });

  it('skips a runtime off the list and a run status it does not name', () => {
    reportAgentCreated({ templateSource: undefined, runtime: 'test-mode', fromMarketplace: false });
    reportScheduleRunCompleted('running', 1000);
    expect(events).toEqual([]);
  });

  it('counts a marketplace agent and an unknown template as custom', () => {
    expect(telemetryAgentTemplate('github:dorkos-templates/nextjs')).toBe('nextjs');
    expect(telemetryAgentTemplate('github:someone/their-template')).toBe('custom');
    reportAgentCreated({
      templateSource: 'github:dorkos-templates/nextjs',
      runtime: 'claude-code',
      fromMarketplace: true,
    });
    expect(events[0]?.properties).toEqual({ template: 'custom', runtime: 'claude-code' });
  });
});

describe('telemetryChatKind', () => {
  it.each([
    [{ kind: 'interactive' } as const, 'direct'],
    [{ kind: 'room', externalAuthor: false } as const, 'room'],
    [{ kind: 'agent-launch' } as const, 'spin-off'],
    [{ kind: 'schedule' } as const, 'task'],
    [{ kind: 'resume' } as const, null],
    [{ kind: 'test-harness' } as const, null],
  ])('maps %o to %s', (origin, kind) => {
    expect(telemetryChatKind(origin)).toBe(kind);
  });
});

describe('telemetryCadence', () => {
  it.each([
    [undefined, 'manual'],
    ['*/5 * * * *', 'minutes'],
    ['15 * * * *', 'hourly'],
    ['0 9 * * *', 'daily'],
    ['0 9 * * 1', 'weekly'],
    ['0 9 * * 1-5', 'daily'],
    ['0 9 1 * *', 'monthly'],
    ['@daily', 'daily'],
    ['0 9 * 1 *', 'other'],
    ['not a cron', 'other'],
  ])('reads %s as %s', (cron, cadence) => {
    expect(telemetryCadence(cron)).toBe(cadence);
  });
});

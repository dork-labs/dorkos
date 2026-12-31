/**
 * The anonymous approval usage events (DOR-5002): one `agent_approval_requested`
 * per new request carrying only its tier, and one `agent_approval_answered` per
 * yes, no or expiry carrying only the outcome and a rough wait. Spending a yes
 * is not a second answer.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { approvals, eq, type Db } from '@dorkos/db';
import type { TelemetryEventInput } from '@dorkos/shared/telemetry-events';
import { ApprovalService, MIN_APPROVAL_TTL_MS } from '../approval-service.js';
import { eventFanOut } from '../../event-fan-out.js';
import { setProductEventSink } from '../../../../lib/telemetry-events/product-events.js';
import { BINDING } from './approval-service.fixtures.js';

describe('approval usage events', () => {
  let db: Db;
  let service: ApprovalService;
  let events: TelemetryEventInput[];

  beforeEach(() => {
    db = createTestDb();
    service = new ApprovalService(db, {
      ttlMs: MIN_APPROVAL_TTL_MS,
      describeCapability: () => ({ title: 'Uninstall a package', tier: 'act' }),
    });
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    events = [];
    setProductEventSink((e) => events.push(e));
  });

  afterEach(() => {
    setProductEventSink(null);
    vi.restoreAllMocks();
  });

  /** Ask once, and backdate the ask so the wait lands in a known bucket. */
  function ask(askedMsAgo: number) {
    const ticket = service.request({
      wholeRequest: { arguments: {} },
      ...BINDING,
      summary: 'Uninstall "sentry-monitor"',
    });
    db.update(approvals)
      .set({ createdAt: new Date(Date.now() - askedMsAgo).toISOString() })
      .where(eq(approvals.id, ticket.approvalId))
      .run();
    return ticket;
  }

  const answered = () => events.filter((e) => e.event === 'agent_approval_answered');

  it('reports a request with only its tier', () => {
    ask(0);
    expect(events).toEqual([{ event: 'agent_approval_requested', properties: { kind: 'act' } }]);
  });

  it('reports a yes once, with its rough wait, and not again when the yes is spent', () => {
    const ticket = ask(10_000);
    expect(service.grant(ticket.approvalId)).toBeUndefined();

    expect(answered()).toEqual([
      { event: 'agent_approval_answered', properties: { outcome: 'allow', latency: '5-30s' } },
    ]);

    expect(service.consume(ticket.token, BINDING).outcome).toBe('granted');
    expect(answered()).toHaveLength(1);
  });

  it('reports a no as deny', () => {
    const ticket = ask(45_000);
    expect(service.deny(ticket.approvalId)).toBeUndefined();

    expect(answered()).toEqual([
      { event: 'agent_approval_answered', properties: { outcome: 'deny', latency: '30s-2m' } },
    ]);
  });

  it('reports a request the sweep finds ran out as expired, once', () => {
    const ticket = ask(180_000);
    db.update(approvals)
      .set({ expiresAt: new Date(Date.now() - 1_000).toISOString() })
      .where(eq(approvals.id, ticket.approvalId))
      .run();

    expect(service.sweepExpired()).toBe(1);
    expect(service.sweepExpired()).toBe(0);

    expect(answered()).toEqual([
      { event: 'agent_approval_answered', properties: { outcome: 'expired', latency: '2-10m' } },
    ]);
  });
});

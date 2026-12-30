/** Stored decisions remain history while a real retirement closes cards and escalation. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import path from 'node:path';
import { retirementFixture, type RetirementFixture } from './fixture.js';
import { eventFanOut } from '../../../event-fan-out.js';
import { NotificationStore } from '../../../../notifications/notification-store.js';
import { PushSubscriptionStore } from '../../../../notifications/push-subscription-store.js';
import { WebPushChannel } from '../../../../notifications/channels/web-push.js';
import {
  EscalationService,
  setEscalationService,
} from '../../../../notifications/escalation-service.js';
import { capabilityApprovalKey } from '../../../../notifications/emitters/capability-approval.js';
let f: RetirementFixture;
let unsubscribe: (() => void) | undefined;
beforeEach(async () => {
  f = await retirementFixture();
});
afterEach(async () => {
  unsubscribe?.();
  unsubscribe = undefined;
  setEscalationService(null);
  await f.close();
});

describe('obsolete approval settlement projection', () => {
  it('retires the actual standing card and armed escalation exactly once without a history notification', () => {
    const pushes: unknown[] = [];
    const store = new NotificationStore(f.db);
    const channel = new WebPushChannel({
      dorkHome: path.dirname(f.file),
      subscriptions: new PushSubscriptionStore(f.db),
      sender: {
        async sendNotification(...args) {
          pushes.push(args);
          throw new Error('Unexpected external push');
        },
      },
    });
    const escalation = new EscalationService({ store, push: channel, readDelay: () => 2 });
    setEscalationService(escalation);
    const standing: unknown[] = [];
    unsubscribe = eventFanOut.subscribe((name, data) => {
      if (name === 'standing_resolved') standing.push(data);
    });
    const ticket = f.ask('fixture.old.delete', 'owned');
    expect(escalation.armedSubjects()).toEqual([capabilityApprovalKey(ticket.approvalId)]);
    expect(f.service.listPending().map((row) => row.approvalId)).toEqual([ticket.approvalId]);
    expect(f.service.retireRenamedActions(['fixture.old.delete'])).toBe(1);
    expect(escalation.armedSubjects()).toHaveLength(0);
    expect(f.service.listPending()).toHaveLength(0);
    expect(standing).toEqual([
      {
        kind: 'approval.pending',
        subjectKey: capabilityApprovalKey(ticket.approvalId),
        resolvedAt: expect.any(String),
      },
    ]);
    expect(f.service.retireRenamedActions(['fixture.old.delete'])).toBe(0);
    expect(standing).toHaveLength(1);
    expect(pushes).toHaveLength(0);
    expect(store.deliveriesForSubject(capabilityApprovalKey(ticket.approvalId))).toHaveLength(0);
  });

  it('preserves the historical person grant while validating an actual committed expired settlement', () => {
    const ticket = f.service.request({
      wholeRequest: { arguments: {} },
      capabilityId: 'fixture.old.delete',
      inputHash: 'owned',
      summary: 'Owned retired grant',
      requestingSession: { sessionId: 'owned-session', cwd: path.dirname(f.file) },
    });
    f.service.grant(ticket.approvalId, 'owned-person');
    const before = f.row(ticket.approvalId);
    expect(f.service.verdictDelivery(ticket.approvalId)?.verdict.outcome).toBe('granted');
    expect(f.service.verdictDelivery(ticket.approvalId, 'action_renamed')).toBeUndefined();
    expect(f.service.retireRenamedActions(['fixture.old.delete'])).toBe(1);
    expect(f.service.verdictDelivery(ticket.approvalId)?.verdict).toMatchObject({
      outcome: 'granted',
      endedAt: before.decidedAt,
    });
    expect(f.service.verdictDelivery(ticket.approvalId, 'action_renamed')?.verdict).toMatchObject({
      outcome: 'expired',
      endedAt: f.row(ticket.approvalId).expiresAt,
    });
    expect(f.row(ticket.approvalId)).toMatchObject({
      state: 'granted',
      decidedAt: before.decidedAt,
      decidedByUserId: 'owned-person',
    });
    f.reopen();
    expect(f.service.verdictDelivery(ticket.approvalId)?.verdict.outcome).toBe('granted');
    expect(f.service.verdictDelivery(ticket.approvalId, 'action_renamed')?.verdict.outcome).toBe(
      'expired'
    );
  });

  it('rejects an invalid expired context for pending, denied, unknown and sessionless rows', () => {
    const pending = f.service.request({
      wholeRequest: { arguments: {} },
      capabilityId: 'fixture.old.delete',
      inputHash: 'pending',
      summary: 'Owned pending',
      requestingSession: { sessionId: 'owned', cwd: path.dirname(f.file) },
    });
    expect(f.service.verdictDelivery(pending.approvalId, 'action_renamed')).toBeUndefined();
    const denied = f.service.request({
      wholeRequest: { arguments: {} },
      capabilityId: 'fixture.old.delete',
      inputHash: 'denied',
      summary: 'Owned denied',
      requestingSession: { sessionId: 'owned', cwd: path.dirname(f.file) },
    });
    f.service.deny(denied.approvalId);
    expect(f.service.verdictDelivery(denied.approvalId, 'action_renamed')).toBeUndefined();
    expect(f.service.verdictDelivery(denied.approvalId)?.verdict.outcome).toBe('denied');
    expect(f.service.verdictDelivery('unknown', 'action_renamed')).toBeUndefined();
    const sessionless = f.ask('fixture.old.delete', 'sessionless');
    f.service.retireRenamedActions(['fixture.old.delete']);
    expect(f.service.verdictDelivery(sessionless.approvalId, 'action_renamed')).toBeUndefined();
  });
});

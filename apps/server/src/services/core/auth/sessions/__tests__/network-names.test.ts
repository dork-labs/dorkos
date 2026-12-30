/**
 * @vitest-environment node
 *
 * The network names (DOR-5598): a value sent or stored under an earlier name
 * has a row here. The refusal code is the new one only. A stored value either
 * reads under the new name or keeps its name, with the reason.
 */
import { describe, expect, it } from 'vitest';
import { auditEvents, session } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { ApprovalServiceActionSchema } from '@dorkos/shared/approval-schemas';
import { PROBLEM_CODE_LIST } from '@dorkos/shared/problem';

import { AuditLog } from '../../../../record/audit/audit-log.js';
import { cannotAllowCard } from '../../../approvals/approval-completeness.js';
import { withServiceAction } from '../../../approvals/approval-storable.js';

const ACTION = {
  serviceId: 'gmail',
  serviceName: 'Gmail',
  accountLabel: 'work@example.com',
  actionName: 'Delete message',
  details: [],
};
/** The word a card kept before the rename. */
const EARLIER = 'wifi-open';

describe('the network names', () => {
  it('has one refusal code for a network caller', () => {
    const codes = PROBLEM_CODE_LIST.map((entry) => entry.code as string);
    expect(codes).toContain('not_from_network');
    expect(codes).not.toContain('not_from_wifi');
  });

  it('reads a card stored with the earlier word, whole, under the new one', () => {
    const { serviceAction } = withServiceAction(
      JSON.stringify({ ...ACTION, keptCardBecause: EARLIER })
    );
    expect(serviceAction).toEqual({ ...ACTION, keptCardBecause: 'network-open' });
  });

  it('lets a card stored with the earlier word, still waiting at the update, be allowed', () => {
    const waiting = {
      capabilityId: 'connectors.execute_write',
      inputHash: 'h',
      packageRequest: null,
      summary: 's',
      detail: null,
      serviceAction: JSON.stringify({ ...ACTION, keptCardBecause: EARLIER }),
      requestText: 'stored' as const,
    };
    expect(cannotAllowCard(waiting)).toBe(false);
    expect(cannotAllowCard({ ...waiting, serviceAction: '{"keptCardBecause":"elsewhere"}' })).toBe(
      true
    );
  });

  it('never takes the earlier word anywhere but a stored card', () => {
    expect(
      ApprovalServiceActionSchema.safeParse({ ...ACTION, keptCardBecause: EARLIER }).success
    ).toBe(false);
  });

  it('keeps the stored column name, so an earlier version still opens the database', () => {
    expect(session.networkAgentTurnsAt.name).toBe('wifi_agent_turns_at');
  });

  it('leaves an audit row written under the earlier action as it is, and the chain holds', () => {
    const db = createTestDb();
    const log = new AuditLog(db);
    const earlier = log.record({
      actor: { accountId: 'install:test', kind: 'person', name: 'Owner' },
      source: { surface: 'app' },
      action: 'auth.wifi_sign_in_approved',
      operation: 'auth',
      outcome: 'ok',
      summary: 'A sign-in from your network was approved on this computer',
    })!;
    expect(log.verify()).toMatchObject({ ok: true, checked: 1, lastHash: earlier.hash });
    expect(db.select().from(auditEvents).all()).toMatchObject([
      { id: earlier.id, action: 'auth.wifi_sign_in_approved' },
    ]);
  });
});

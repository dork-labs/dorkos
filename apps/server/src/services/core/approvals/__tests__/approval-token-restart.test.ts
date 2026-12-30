/**
 * K6d (spec `turns-survive-restarts` §8, DOR-5602): a yes given before a
 * restart, whose token a chat already holds, is still exactly that yes after
 * it. A new process over the same database spends it once, for the identical
 * call, and refuses it for anything else.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { ApprovalService } from '../approval-service.js';
import { eventFanOut } from '../../event-fan-out.js';

const shown = { capabilityId: 'files.delete', inputHash: 'delete:old.log' };
const changed = { capabilityId: 'files.delete', inputHash: 'delete:everything' };

describe('K6d: a token from before the restart', () => {
  let db: ReturnType<typeof createTestDb>;
  beforeEach(() => {
    db = createTestDb();
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  });
  afterEach(() => {
    db.$client.close();
    vi.restoreAllMocks();
  });

  it('works once for the identical call, and is refused for a changed one', () => {
    const before = new ApprovalService(db);
    const ticket = before.request({
      wholeRequest: { arguments: {} },
      ...shown,
      summary: 'Delete old.log',
    });
    expect(before.grant(ticket.approvalId)).toBeUndefined();

    const restarted = new ApprovalService(db);
    expect(restarted.consume(ticket.token, changed).outcome).toBe('mismatched');
    expect(restarted.consume(ticket.token, shown).outcome).toBe('granted');
    expect(restarted.consume(ticket.token, shown).outcome).toBe('consumed');
    expect(restarted.consume(ticket.token, changed).outcome).toBe('consumed');
  });
});

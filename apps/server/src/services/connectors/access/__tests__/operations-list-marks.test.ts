/**
 * The operations list never marks (fewer-asks §6): it answers DorkOS's own pinned operation
 * revisions from stored rows, and its errors are DorkOS's own words. Security's condition: the
 * answer holds revision fields only, and this file pins that field set. A later field carrying an
 * account's content (a label, a workspace name, an item) must mark again, so adding one fails here.
 * The harness is `allowance-harness.ts`.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { auditEvents, type Db } from '@dorkos/db';
import { marksOf } from '../../../core/turn-power/turn-levels.js';
import { marksHold } from '../../../core/turn-power/turn-marks.js';
import {
  resetMarkRecord,
  setTurnMarkedSink,
} from '../../../core/turn-power/mark-record/mark-record.js';
import { writeTurnMarkedRow } from '../../../record/audit/turn-marked-rows.js';
import { AuditLog } from '../../../record/audit/audit-log.js';
import { AccountIds } from '../../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../../record/audit/audit-trail.js';
import { AgentOperationsResponseSchema } from '../../spending/spend-tool-fields.js';
import { AGENT, TRACKER, useAllowanceHarness } from './allowance-harness.js';

/** What the list may say about each operation: revision fields and DorkOS's own money facts. */
const OPERATION_FIELDS = [
  'capabilityClassification',
  'inputSchema',
  'operationRevisionId',
  'operationSlug',
  'pricePerRun',
  'retryPolicy',
  'spendsMoney',
  'toolkit',
  'toolkitVersion',
];

/** What the list may say around them: the connection asked about and DorkOS's own note. */
const RESPONSE_FIELDS = ['connectionId', 'note', 'operations'];

describe('the operations list never marks (fewer-asks §6)', () => {
  const h = useAllowanceHarness();
  let auditDb: Db;

  const turnMarkedRows = () =>
    auditDb
      .select()
      .from(auditEvents)
      .all()
      .filter((row) => row.action === 'turn.marked');

  beforeEach(() => {
    auditDb = createTestDb();
    initAuditTrail({
      log: new AuditLog(auditDb),
      accounts: new AccountIds({ db: auditDb, installId: 'inst-1', readOwnerAccount: () => null }),
    });
    setTurnMarkedSink(writeTurnMarkedRow);
    resetMarkRecord();
  });

  afterEach(() => {
    setTurnMarkedSink(undefined);
    resetAuditTrail();
    resetMarkRecord();
  });

  it('leaves an unmarked turn unmarked, and writes no turn.marked row', async () => {
    const chat = await h.markedChat('team', null);
    await h.listOperations(chat, TRACKER);
    expect(marksHold(marksOf(chat, AGENT.agentPath))).toBe(false);
    expect(turnMarkedRows()).toEqual([]);
  });

  it('leaves an unmarked turn unmarked when the list fails', async () => {
    const chat = await h.markedChat('team', null);
    await expect(h.listOperations(chat, 'connection-not-given')).rejects.toBeDefined();
    expect(marksHold(marksOf(chat, AGENT.agentPath))).toBe(false);
    expect(turnMarkedRows()).toEqual([]);
  });

  it('still marks the turn that reads the account itself', async () => {
    // The kept rule beside it: an account read is the app's own content.
    const chat = await h.markedChat('team', { kind: 'connector', connectionId: TRACKER });
    expect(marksHold(marksOf(chat, AGENT.agentPath))).toBe(true);
    expect(turnMarkedRows()).toHaveLength(1);
  });

  // The stored rows' own answer is pinned exactly in `access-query-service.test.ts`; the tool's
  // strict output schema is pinned here, so a new field fails one of the two.
  it('declares revision fields only, so a new field must be classed before it ships', () => {
    const shape = AgentOperationsResponseSchema.shape;
    expect(Object.keys(shape).sort()).toEqual(RESPONSE_FIELDS);
    expect(Object.keys(shape.operations.element.shape).sort()).toEqual(OPERATION_FIELDS);
  });
});

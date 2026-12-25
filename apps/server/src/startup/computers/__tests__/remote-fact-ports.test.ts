/**
 * What the home writes down about runs its computers open and reports that
 * come ahead of its clock (step W17, C4 and R8): one audit row each, read by
 * whoever linked the computer, and one event on the computer's record.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@dorkos/db';
import { hostRefOf } from '@dorkos/shared/space-computers';
import { createTestDb } from '@dorkos/test-utils/db';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../../services/record/audit/audit-trail.js';
import { installSpaceComputerStore } from '../../../services/space-computers/index.js';
import { recordLateMark, recordRemoteRunOpened, recordReportsAhead } from '../remote-fact-ports.js';

const LINKER = 'acct_made_up_linker';
const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';

let db: Db;
let hostId: string;
let recordId: string;

beforeEach(() => {
  db = createTestDb();
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  const record = installSpaceComputerStore(db).createLinked({
    channelComputerId: 'box-made-up',
    name: 'Made-up box',
    kind: 'added',
    cloudComputerId: null,
    linkedBy: LINKER,
    made: 'linked',
  });
  recordId = record.id;
  hostId = hostRefOf(record.id);
});
afterEach(() => resetAuditTrail());

const rows = () =>
  db.$client
    .prepare(
      'select action, outcome, target_id, container_id, visibility, participants, reason from audit_events'
    )
    .all() as Record<string, string | null>[];

describe('a run a computer opened, or tried to (C4)', () => {
  it('names the computer, its boot, the chat, the run and the agent kept', () => {
    recordRemoteRunOpened({
      kind: 'opened',
      hostId,
      bootId: BOOT,
      sessionId: 'chat-1',
      runId: RUN,
      agentId: null,
    });
    const [row] = rows();
    expect(row).toMatchObject({
      action: 'hub.relay.run.opened',
      outcome: 'ok',
      target_id: RUN,
      container_id: hostId,
      visibility: 'participants',
    });
    expect(row!.participants).toContain(LINKER);
    expect(row!.reason).toBe(`boot ${BOOT}; chat chat-1; agent not synced`);
  });

  it('writes a refused one for whoever linked the computer only', () => {
    recordRemoteRunOpened({
      kind: 'refused',
      hostId,
      bootId: BOOT,
      sessionId: 'chat-1',
      runId: RUN,
      why: 'a run id already taken',
    });
    expect(rows()[0]).toMatchObject({
      action: 'hub.relay.run.refused',
      outcome: 'refused',
      visibility: 'participants',
    });
  });
});

describe('a mark that came after its run was over', () => {
  it('writes one audit row naming the run and the computer, for whoever linked it', () => {
    recordLateMark({ id: RUN, sessionId: 'chat-1' }, hostId);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({
      action: 'hub.relay.run.marked_late',
      outcome: 'ok',
      target_id: RUN,
      container_id: hostId,
      visibility: 'participants',
      reason: 'chat chat-1; came late',
    });
  });
});

describe('a computer’s reports ahead of the home’s clock (R8)', () => {
  it('writes one audit row and one event on its record', () => {
    recordReportsAhead(hostId);
    expect(rows()[0]).toMatchObject({ action: 'hub.relay.reports.ahead', outcome: 'refused' });
    const events = installSpaceComputerStore(db).get(recordId)!.events;
    expect(events.filter((event) => event.code === 'clock-ahead')).toHaveLength(1);
  });
});

/**
 * What the home writes down about runs its computers open and reports that
 * come ahead of its clock (step W17, C4 and R8): one audit row each, read by
 * whoever linked the computer, and one event on the computer's record.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@dorkos/db';
import { hostRefOf } from '@dorkos/shared/space-computers';
import { createTestDb } from '@dorkos/test-utils/db';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../../services/record/audit/audit-trail.js';
import { installAgentSync } from '../../../services/core/hub-relay/agent-sync/agent-sync.js';
import type { RemoteFactPorts } from '../../../services/runs/remote-runs/remote-facts.js';
import {
  MoveStore,
  PlacementSync,
  installSpaceComputerStore,
  spaceComputerStore,
} from '../../../services/space-computers/index.js';
import { startSpaceComputers } from '../../space-computers.js';
import {
  recordRemoteRunOpened,
  recordReportsAhead,
  remoteFactPorts,
} from '../remote-fact-ports.js';

const LINKER = 'acct_made_up_linker';
const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';
const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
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
      namedAgentId: null,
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
      namedAgentId: AGENT,
    });
    expect(rows()[0]).toMatchObject({
      action: 'hub.relay.run.refused',
      outcome: 'refused',
      visibility: 'participants',
    });
  });
});

describe('the agent of a run a computer opened', () => {
  let home: string;
  let placements: PlacementSync;
  let ports: RemoteFactPorts;
  const opened = () => {
    const { agentId } = ports.keepAgents(hostId, { agentId: AGENT });
    const event = { hostId, bootId: BOOT, sessionId: 'chat-1', runId: RUN, namedAgentId: AGENT };
    recordRemoteRunOpened({ kind: 'opened', ...event, agentId });
    return { agentId, reason: rows().at(-1)!.reason };
  };

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'dorkos-remote-fact-ports-'));
    await startSpaceComputers({ db, dorkHome: home, role: 'computer' });
    placements = new PlacementSync(db);
    placements.place(AGENT, recordId);
    placements.beginSync(recordId, AGENT, 1);
    placements.synced(recordId, AGENT, 1, { homePath: '/c/home', deskPath: '/c/desk' });
    ports = remoteFactPorts(db, () => 'box-made-up');
  });
  afterEach(() => {
    installAgentSync(null);
    rmSync(home, { recursive: true, force: true });
  });

  it('is kept while it is synced to that computer, by the reference the report came under', () => {
    expect(opened()).toEqual({
      agentId: AGENT,
      reason: `boot ${BOOT}; chat chat-1; agent ${AGENT}`,
    });
  });

  it('is not kept while it leaves that computer, and the row still names it (W18, C4)', () => {
    const toHostId = spaceComputerStore()!
      .all()
      .find((one) => one.kind === 'own')!.id;
    new MoveStore(db).begin({ agentId: AGENT, fromHostId: recordId, toHostId, askedBy: LINKER });
    placements.leaving(recordId, AGENT);
    expect(opened()).toEqual({
      agentId: null,
      reason: `boot ${BOOT}; chat chat-1; agent ${AGENT}, leaving this computer`,
    });
  });

  it('is only that computer’s word once it runs elsewhere, and the row says so', () => {
    placements.unplace(AGENT);
    expect(opened()).toEqual({
      agentId: null,
      reason: `boot ${BOOT}; chat chat-1; agent not synced; the computer named ${AGENT}`,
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

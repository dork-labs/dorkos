/**
 * Pausing and resuming an agent from another computer, over the home's tools server: real
 * `serve` calls over the real machine store, computer record, placement, run record, pause
 * service, registry and gate. The home holds every pause, so an agent's own computer cannot
 * lift it, and neither ever waits for a card.
 *
 * @vitest-environment node
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { agents, auditEvents, eq, turnRuns, type Db } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { hostRefOf } from '@dorkos/shared/space-computers';
import { createTestDb } from '@dorkos/test-utils/db';
import {
  composeRegistry,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../services/core/capabilities/index.js';
import { handComputerRecordRule } from '../../../services/core/capabilities/wire/wire-table.js';
import { ApprovalService } from '../../../services/core/approvals/index.js';
import {
  computerOwnerOver,
  setComputerOwner,
} from '../../../services/core/computer-owner/computer-owner.js';
import {
  initAgentIdentityService,
  resetAgentIdentityService,
} from '../../../services/core/agent-identity/agent-identity-service.js';
import type { WireToolsCall } from '../../../services/core/hub-relay/tools-receiver/index.js';
import { eventFanOut } from '../../../services/core/event-fan-out.js';
import type { AgentPauseService } from '../../../services/mesh/pause/agent-pause.js';
import { agentPauseDomain } from '../../../services/mesh/pause/pause-capabilities.js';
import {
  installPauseService,
  resetAgentPause,
} from '../../../services/mesh/pause/__tests__/pause-service.fixtures.js';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../../services/record/audit/audit-trail.js';
import { installRunRecord, uninstallRunRecord } from '../../../services/runs/index.js';
import { remoteRunOwner } from '../../../services/runs/wire-receipts/remote-owner.js';
import {
  PlacementSync,
  installSpaceComputerStore,
  writesComputerRecord,
} from '../../../services/space-computers/index.js';
import {
  createBackgroundCalls,
  setBackgroundCalls,
} from '../../agent-tool-reach/background-call-reads.js';
import { createWireToolsServer } from '../wire-tools-server.js';

const OWNER = 'acct_made_up_owner';
const SOMEONE_ELSE = 'acct_made_up_teammate';
const SCOUT = { id: '01HZY8X3K7Q4M2N6P9R5T1V0WB', name: 'scout', path: '/projects/scout' };
const ANA = { id: '01HZY8X3K7Q4M2N6P9R5T1V0WD', name: 'ana', path: '/projects/ana' };
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const PERSON = { accountId: OWNER, kind: 'person', name: 'Made-up owner' } as const;

// As startup does, once per process: the record's own rule for the wire table's first row.
handComputerRecordRule(writesComputerRecord);

let db: Db;
let approvals: ApprovalService;
let pauses: AgentPauseService;
let hostId: string;

beforeEach(async () => {
  db = createTestDb();
  const at = new Date().toISOString();
  for (const { id, name, path } of [SCOUT, ANA]) {
    db.insert(agents)
      .values({ id, name, projectPath: path, runtime: 'opencode', registeredAt: at, updatedAt: at })
      .run();
  }
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  const accounts = new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null });
  initAuditTrail({ log: new AuditLog(db), accounts });
  approvals = new ApprovalService(db);
  initCapabilityTierGate({ approvals });
  setComputerOwner(computerOwnerOver(() => OWNER));
  pauses = installPauseService({ db });
  await initAgentIdentityService(db).mint({ agentPath: SCOUT.path, displayName: 'Scout' });
});

afterEach(() => {
  resetAgentPause();
  resetCapabilityTierGate();
  setBackgroundCalls(undefined);
  uninstallRunRecord();
  setComputerOwner(undefined);
  resetAgentIdentityService();
  resetAuditTrail();
  vi.restoreAllMocks();
});

/** Link a computer by `linkedBy` and answer Scout's tool calls from a live run on it. */
function scoutOn(linkedBy: string) {
  const record = installSpaceComputerStore(db).createLinked({
    channelComputerId: 'box-made-up',
    name: 'Made-up box',
    kind: 'added',
    cloudComputerId: null,
    linkedBy,
    made: 'linked',
  });
  hostId = hostRefOf(record.id);
  new PlacementSync(db).place(SCOUT.id, record.id, new Date().toISOString());
  const store = installRunRecord(db, {
    epoch: '01BOOTEPOCH000000000000000',
    ownerHolds: () => true,
  });
  setBackgroundCalls(createBackgroundCalls({ db, homeOf: () => SCOUT.path }));
  const sessionId = randomUUID();
  const run = store.create({
    chatKey: sessionId,
    status: 'queued',
    openedBy: 'caller',
    origin: null,
  });
  db.update(turnRuns)
    .set({ status: 'running', agentId: SCOUT.id, ownerEpoch: remoteRunOwner(hostId, BOOT) })
    .where(eq(turnRuns.id, run.id))
    .run();
  const registry = composeRegistry([agentPauseDomain], {
    logger: noopLogger,
    agentPauseDeps: { pauses },
  });
  const server = createWireToolsServer({
    db,
    registry: () => registry,
    meshCore: () => ({ listWithPaths: () => [{ id: SCOUT.id, projectPath: SCOUT.path }] }) as never,
    approvals,
  });
  return (tool: 'pause_agent' | 'resume_agent', agentId: string) =>
    server.serve(
      {
        op: 'tools.call',
        agentId: SCOUT.id,
        sessionId,
        runId: run.id,
        tool,
        input: { agentId, reason: 'made-up reason' },
      } as WireToolsCall,
      new AbortController().signal,
      { hostId, bootId: BOOT, callId: ulid(Date.now()), agreed: [], hold: () => true }
    );
}

/** The audit rows for one action. */
const rowsOf = (action: string) =>
  db.select().from(auditEvents).where(eq(auditEvents.action, action)).all();

describe('pausing and resuming from another computer', () => {
  it('leaves a paused agent paused when its own computer asks to resume it', async () => {
    // The home holds the pause; the run on the computer carries no stop request.
    await pauses.pause(SCOUT.id, PERSON);
    const call = scoutOn(OWNER);
    expect(await call('resume_agent', SCOUT.id)).toMatchObject({ ok: false, code: 'not_your_run' });
    expect(pauses.isPaused(SCOUT.id)).toBeDefined();
    const [refused] = rowsOf('hub.relay.tools.refused');
    expect(refused).toMatchObject({
      outcome: 'refused',
      source: expect.stringContaining(hostId),
    });
    expect(rowsOf('agent.resumed')).toEqual([]);
  });

  it('pauses and resumes another agent from the owner’s computer, with no card', async () => {
    const call = scoutOn(OWNER);
    expect(await call('pause_agent', ANA.id)).toMatchObject({ ok: true });
    expect(pauses.isPaused(ANA.id)).toBeDefined();
    expect(await call('resume_agent', ANA.id)).toMatchObject({ ok: true });
    expect(pauses.isPaused(ANA.id)).toBeUndefined();
    expect(approvals.listPending()).toEqual([]);
    expect(rowsOf('agent.resumed')).toEqual([
      expect.objectContaining({
        actorKind: 'agent',
        actorName: 'Scout',
        source: expect.stringContaining(hostId),
        reason: 'made-up reason',
      }),
    ]);
  });

  it.each(['pause_agent', 'resume_agent'] as const)(
    'refuses %s from a computer someone else linked, and changes nothing',
    async (tool) => {
      if (tool === 'resume_agent') await pauses.pause(ANA.id, PERSON);
      const call = scoutOn(SOMEONE_ELSE);
      expect(await call(tool, ANA.id)).toMatchObject({ ok: false });
      expect(pauses.isPaused(ANA.id) !== undefined).toBe(tool === 'resume_agent');
      expect(approvals.listPending()).toEqual([]);
    }
  );
});

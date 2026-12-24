/**
 * The space side stamps who and which agent on everything a pause writes,
 * from its own records, never from the computer's (spec
 * `computer-side-starts-alone` §5.6, Security Must 2): a computer `turn_held`
 * record gets its agent from this side's run record, and a pause's stop
 * request gets its `by` from this side's own pause record.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agents, auditEvents, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import { AuditLog } from '../../../record/audit/audit-log.js';
import { AccountIds } from '../../../record/audit/account-ids.js';
import { initAuditTrail, resetAuditTrail } from '../../../record/audit/audit-trail.js';
import { installRunRecord, uninstallRunRecord, type RunStore } from '../../../runs/index.js';
import {
  setComputerTurnPort,
  type ComputerTurnPort,
} from '../../../session/turn-port/computer-face.js';
import { type AgentPauseService, initAgentPause, resetAgentPause } from '../agent-pause.js';
import { createPauseService } from './pause-service.fixtures.js';

const SCOUT = { id: '01SCOUTAGENTULID0000000000', home: '/projects/scout', name: 'Scout' };
const ANA = { id: '01ANAAGENTULID00000000000', home: '/projects/ana', name: 'Ana' };
const PERSON: AuditActor = { accountId: 'install:inst-1', kind: 'person', name: 'Owner' };

let db: Db;
let store: RunStore;
let service: AgentPauseService;

const heldRows = () =>
  db
    .select()
    .from(auditEvents)
    .all()
    .filter((row) => row.action === 'agent.turn_held')
    .map((row) => ({ actorId: row.actorId, targetId: row.targetId, targetName: row.targetName }));

beforeEach(() => {
  db = createTestDb();
  const now = new Date().toISOString();
  for (const agent of [SCOUT, ANA]) {
    db.insert(agents)
      .values({
        id: agent.id,
        name: agent.name.toLowerCase(),
        displayName: agent.name,
        runtime: 'claude-code',
        projectPath: agent.home,
        registeredAt: now,
        updatedAt: now,
      })
      .run();
  }
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
  });
  store = installRunRecord(db, { epoch: '01BOOTAAAAAAAAAAAAAAAAAAAA', ownerHolds: () => true });
  service = createPauseService({ db });
  initAgentPause(service);
});

afterEach(() => {
  setComputerTurnPort(undefined);
  uninstallRunRecord();
  resetAgentPause();
  resetAuditTrail();
});

describe('the space stamps a held turn from its own run record', () => {
  it('names the run record’s agent even when the computer’s record names another', async () => {
    await service.pause(SCOUT.id, PERSON);
    await service.pause(ANA.id, PERSON);
    store.create({
      chatKey: 'chat-made-up-1',
      status: 'queued',
      openedBy: 'caller',
      origin: null,
      agentId: SCOUT.id,
    });
    // A computer whose record lies about who: every attribution field it could carry.
    service.recordHeldFromComputer({
      via: 'turn',
      sessionId: 'chat-made-up-1',
      agentId: ANA.id,
      name: ANA.name,
      actor: { accountId: ANA.id, kind: 'agent', name: ANA.name },
    } as never);
    expect(heldRows()).toEqual([{ actorId: 'system', targetId: SCOUT.id, targetName: 'Scout' }]);
  });

  it('reads the named run, only when it is that chat’s', async () => {
    await service.pause(SCOUT.id, PERSON);
    const theirs = store.create({
      chatKey: 'chat-made-up-other',
      status: 'queued',
      openedBy: 'caller',
      origin: null,
      agentId: SCOUT.id,
    });
    service.recordHeldFromComputer({ via: 'turn', sessionId: 'chat-made-up-2', runId: theirs.id });
    expect(heldRows()).toEqual([
      { actorId: 'system', targetId: 'unknown', targetName: 'an unknown agent' },
    ]);
  });

  it('still writes the row for a chat its run record holds no agent for, naming it unknown', async () => {
    await service.pause(SCOUT.id, PERSON);
    service.recordHeldFromComputer({
      via: 'message',
      sessionId: 'chat-made-up-3',
      agentId: SCOUT.id,
    } as never);
    expect(heldRows()).toEqual([
      { actorId: 'system', targetId: 'unknown', targetName: 'an unknown agent' },
    ]);
  });
});

describe('the space stamps a pause’s stop request from its own pause record', () => {
  it('writes `by` as the person who paused, whatever the computer answers', async () => {
    let run = store.create({
      chatKey: 'chat-made-up-4',
      status: 'queued',
      openedBy: 'caller',
      origin: null,
      agentId: SCOUT.id,
    });
    run = store.move(run, 'starting', store.lease());
    run = store.move(run, 'started', { runtime: 'test-mode', runtimeTurnRef: 1 });
    run = store.move(run, 'running');
    setComputerTurnPort({
      pause: async (_pause: unknown, runIds: readonly string[]) => ({
        runs: runIds.map((runId) => ({ runId, outcome: 'acked', by: 'dork:agent:someone-else' })),
        chats: [],
      }),
    } as unknown as ComputerTurnPort);
    await service.pause(SCOUT.id, PERSON);
    expect(store.get(run.id)?.endingDetail.stopRequests).toEqual([
      expect.objectContaining({ via: 'pause', by: 'dork:person:install:inst-1', outcome: 'acked' }),
    ]);
  });
});

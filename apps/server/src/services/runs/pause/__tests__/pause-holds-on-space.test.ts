/**
 * A pause holds on the space side whatever the computer does (spec
 * `computer-side-starts-alone` §5.6, §4.4; Security M1 and condition 4). The
 * space's own pause service, the real run record and the real run rule; the
 * computer is a double that keeps nothing and ignores the pause.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agentPauses, agents, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AuditActor } from '@dorkos/shared/audit-schemas';
import type { AgentPauseService } from '../../../mesh/pause/agent-pause.js';
import {
  setComputerTurnPort,
  type ComputerTurnPort,
} from '../../../session/turn-port/computer-face.js';
import { runOfCall } from '../../../tools-port/run-of-call.js';
import type { RunReads, ToolsPortCaller } from '../../../tools-port/types.js';
import { installRunRecord, uninstallRunRecord } from '../../index.js';
import type { RunStore, TurnRun } from '../../run-store.js';
import { createPauseService } from '../../../mesh/pause/__tests__/pause-service.fixtures.js';

const BOOT = '01BOOTAAAAAAAAAAAAAAAAAAAA';
const SCOUT = '01SCOUTAGENTULID0000000000';
const CHAT = 'chat-demo-scout';
const PERSON: AuditActor = { accountId: 'install:inst-1', kind: 'person', name: 'Owner' };

let db: Db;
let store: RunStore;
let service: AgentPauseService;
let told: string[];

/** A computer that keeps no record, stops nothing and answers nothing it was asked. */
function ignoringComputer(answer: () => object = () => ({ runs: [] })): ComputerTurnPort {
  return {
    pause: async ({ agentId }: { agentId: string }) => {
      told.push(`pause:${agentId}`);
      return answer();
    },
    resume: (agentId: string) => void told.push(`resume:${agentId}`),
  } as unknown as ComputerTurnPort;
}

/** A `running` run of Scout's chat, by legal moves only. */
function runningRun(): TurnRun {
  let run = store.create({
    chatKey: CHAT,
    status: 'queued',
    openedBy: 'caller',
    origin: null,
    agentId: SCOUT,
  });
  run = store.move(run, 'starting', store.lease());
  run = store.move(run, 'started', { runtime: 'test-mode', runtimeTurnRef: 1 });
  return store.move(run, 'running');
}

/** The run rule's reads, with the space's own pause read, as startup wires them. */
const reads = (): RunReads => ({
  runOfBinding: () => undefined,
  liveRunOf: (chatId) => store.liveRunOf(chatId),
  agentPaused: (agentId) => service.isPaused(agentId) !== undefined,
});

const callFrom = (run: TurnRun) =>
  runOfCall(
    reads(),
    { agentId: SCOUT, sessionId: CHAT, runId: run.id },
    { transport: 'in-process', agentId: SCOUT, sessionId: CHAT, runId: run.id } as ToolsPortCaller,
    Date.now()
  );

beforeEach(() => {
  db = createTestDb();
  const now = new Date().toISOString();
  db.insert(agents)
    .values({
      id: SCOUT,
      name: 'scout',
      displayName: 'Scout',
      runtime: 'claude-code',
      projectPath: '/projects/scout',
      registeredAt: now,
      updatedAt: now,
    })
    .run();
  store = installRunRecord(db, { epoch: BOOT, ownerHolds: () => true });
  service = createPauseService({ db });
  told = [];
  setComputerTurnPort(ignoringComputer());
});

afterEach(() => {
  setComputerTurnPort(undefined);
  uninstallRunRecord();
});

describe('a pause, held on the space side', () => {
  it('a computer that ignores the pause: the run has the space’s stop request, and its next tool call is refused', async () => {
    const run = runningRun();
    expect(await callFrom(run)).toEqual({ run: expect.objectContaining({ id: run.id }) });

    await service.pause(SCOUT, PERSON);

    expect(told).toEqual([`pause:${SCOUT}`]);
    const requests = store.get(run.id)?.endingDetail.stopRequests ?? [];
    expect(requests.filter((r) => r.via === 'pause')).toHaveLength(1);
    expect(await callFrom(run)).toEqual({ refused: 'a run asked to stop or pause' });
  });

  it('a run the computer started after the pause carries no stop request, and its call is still refused', async () => {
    await service.pause(SCOUT, PERSON);
    // The computer ignored its pause set and started a turn anyway.
    const run = runningRun();
    expect(store.get(run.id)?.endingDetail.stopRequests ?? []).toHaveLength(0);
    expect(await callFrom(run)).toEqual({ refused: 'a paused agent' });
  });

  it('writes the stop request before the computer hears of the pause, and its receipt after', async () => {
    const run = runningRun();
    const seen: string[] = [];
    setComputerTurnPort({
      pause: async (_agentId: string, runIds: readonly string[]) => {
        const request = store.get(run.id)?.endingDetail.stopRequests?.[0];
        seen.push(`interrupt:${request?.via}:${request?.outcome ?? 'no receipt'}`);
        return { runs: runIds.map((runId) => ({ runId, outcome: 'acked' })) };
      },
    } as unknown as ComputerTurnPort);

    await service.pause(SCOUT, PERSON);

    expect(seen).toEqual(['interrupt:pause:no receipt']);
    expect(store.get(run.id)?.endingDetail.stopRequests).toEqual([
      expect.objectContaining({ via: 'pause', outcome: 'acked' }),
    ]);
  });

  it('nothing the computer answers clears the pause (condition 4)', async () => {
    const resumed: string[] = [];
    service.onResumed((agentId) => resumed.push(agentId));
    setComputerTurnPort(
      ignoringComputer(() => ({ agentId: SCOUT, paused: false, resumed: true, runs: [] }))
    );

    await service.pause(SCOUT, PERSON);

    expect(service.isPaused(SCOUT)).toBeDefined();
    expect(
      db
        .select()
        .from(agentPauses)
        .all()
        .map((row) => row.agentId)
    ).toEqual([SCOUT]);
    expect(resumed).toEqual([]);
    expect(told).toEqual([`pause:${SCOUT}`]);
    // Only the space lifts it, and only then is the computer told.
    service.resume(SCOUT, PERSON);
    expect(service.isPaused(SCOUT)).toBeUndefined();
    expect(told).toEqual([`pause:${SCOUT}`, `resume:${SCOUT}`]);
  });
});

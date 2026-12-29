/**
 * Step W12's proofs G10 and G15 for the home's tools server (spec
 * `space-computer-contract` §15, DOR-5291): a call the run rule binds to no run
 * of this computer is refused, runs nothing, and is recorded with the computer
 * named and the rule's reason. Real `serve` calls over the real machine store,
 * computer records and placement, run record, registry and audit log; only
 * Mesh's folder list is a plain object handed in through the server's wiring.
 *
 * @vitest-environment node
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { auditEvents, eq, turnRuns, type Db } from '@dorkos/db';
import { noopLogger } from '@dorkos/shared/logger';
import { hostRefOf } from '@dorkos/shared/space-computers';
import { createTestDb } from '@dorkos/test-utils/db';
import { composeRegistry, defineCapability } from '../../../services/core/capabilities/index.js';
import {
  computerOwnerOver,
  setComputerOwner,
} from '../../../services/core/computer-owner/computer-owner.js';
import type { WireToolsCall } from '../../../services/core/hub-relay/tools-receiver/index.js';
import { AccountIds } from '../../../services/record/audit/account-ids.js';
import { AuditLog } from '../../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../../services/record/audit/audit-trail.js';
import {
  getRunRecord,
  installRunRecord,
  uninstallRunRecord,
} from '../../../services/runs/index.js';
import { writeStopRequest } from '../../../services/runs/run-stops.js';
import { remoteRunOwner } from '../../../services/runs/wire-receipts/remote-owner.js';
import { relayOwnerActor } from '../../../services/core/session-relay/live-deps.js';
import {
  MoveStore,
  PlacementSync,
  installSpaceComputerStore,
} from '../../../services/space-computers/index.js';
import {
  createBackgroundCalls,
  setBackgroundCalls,
} from '../../agent-tool-reach/background-call-reads.js';
import { createWireToolsServer } from '../wire-tools-server.js';

const OWNER = 'acct_made_up_owner';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const AGENT_PATH = '/projects/prober';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const EARLIER_BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WJ';
const EPOCH = '01BOOTEPOCH000000000000000';

let db: Db;
let ran: string[];
let chat: string;

const registry = composeRegistry(
  [
    {
      name: 'probe',
      capabilities: [
        defineCapability({
          id: 'probe.read',
          title: 'Probe read',
          description: 'Reads the named thing.',
          tier: 'observe',
          area: null,
          input: z.object({ name: z.string() }),
          output: z.object({ done: z.string() }),
          surfaces: { mcp: { toolName: 'probe_read', servers: ['in-session'] } },
          invoke: async (_deps, input) => {
            ran.push((input as { name: string }).name);
            return { done: 'yes' };
          },
        }),
      ],
    },
  ],
  { logger: noopLogger }
);

let clock: number;
let server: ReturnType<typeof createWireToolsServer>;

/** Link a computer by the owner and answer its host id. */
function link(name: string): { recordId: string; hostId: string } {
  const record = installSpaceComputerStore(db).createLinked({
    channelComputerId: `box-${randomUUID()}`,
    name,
    kind: 'added',
    cloudComputerId: null,
    linkedBy: OWNER,
    made: 'linked',
  });
  return { recordId: record.id, hostId: hostRefOf(record.id) };
}

/** How a test's run differs from a running run of `chat` owned by this computer's boot. */
interface RunShape {
  readonly boot?: string;
  readonly chatKey?: string;
  readonly status?: 'running' | 'ended';
}

/** Start a run of the agent, owned by `ownerHostId`'s boot: running, in `chat`, unless `shape` says otherwise. */
function runOwnedBy(ownerHostId: string, shape: RunShape = {}): string {
  const store = installRunRecord(db, { epoch: EPOCH, ownerHolds: () => true });
  setBackgroundCalls(createBackgroundCalls({ db, homeOf: () => AGENT_PATH }));
  const chatKey = shape.chatKey ?? chat;
  const run = store.create({ chatKey, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({
      status: shape.status ?? 'running',
      agentId: AGENT,
      ownerEpoch: remoteRunOwner(ownerHostId, shape.boot ?? BOOT),
    })
    .where(eq(turnRuns.id, run.id))
    .run();
  return run.id;
}

/** Serve one `tools.call` of `probe_read` from `hostId`'s boot, from background work when named. */
function callFrom(
  hostId: string,
  runId: string | undefined,
  backgroundWorkId?: string
): Promise<unknown> {
  const call = {
    op: 'tools.call',
    agentId: AGENT,
    sessionId: chat,
    ...(runId !== undefined ? { runId } : {}),
    ...(backgroundWorkId !== undefined ? { backgroundWorkId } : {}),
    tool: 'probe_read',
    input: { name: 'ledger' },
  } as WireToolsCall;
  const computer = { hostId, bootId: BOOT, callId: randomUUID(), agreed: [], hold: () => true };
  return server.serve(call, new AbortController().signal, computer);
}

/** Link a computer and place the agent on it; answers its host id. */
function placedHere(): string {
  const { hostId, recordId } = link('Made-up box');
  new PlacementSync(db).place(AGENT, recordId, new Date().toISOString());
  return hostId;
}

/** The refusal rows the audit log holds. */
function refusalRows() {
  return db
    .select()
    .from(auditEvents)
    .all()
    .filter((row) => row.action === 'hub.relay.tools.refused');
}

beforeEach(() => {
  chat = randomUUID();
  db = createTestDb();
  ran = [];
  setComputerOwner(computerOwnerOver(() => OWNER));
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'inst-made-up', readOwnerAccount: () => null }),
  });
  clock = Date.now();
  server = createWireToolsServer({
    db,
    registry: () => registry,
    meshCore: () => ({ listWithPaths: () => [{ id: AGENT, projectPath: AGENT_PATH }] }) as never,
    now: () => clock,
  });
});

afterEach(() => {
  resetAuditTrail();
  setBackgroundCalls(undefined);
  uninstallRunRecord();
  setComputerOwner(undefined);
});

/** The one row a refused binding leaves, naming `hostId` and `reason`. */
function expectOneRow(hostId: string, reason: string): void {
  const rows = refusalRows();
  expect(rows).toHaveLength(1);
  expect(JSON.parse(rows[0]!.source)).toMatchObject({ via: 'computer', hostId });
  expect(rows[0]).toMatchObject({ outcome: 'refused', targetId: 'probe_read', reason });
  // Only the owner reads it, as the home's other relay rows from a computer.
  expect(rows[0]!.visibility).toBe('participants');
  expect(JSON.parse(rows[0]!.participants!)).toEqual([relayOwnerActor().accountId]);
}

describe('a wire call bound to no run of its computer', () => {
  it('(G10) a call naming no run is refused, runs nothing, and is recorded naming the computer', async () => {
    const { hostId, recordId } = link('Made-up box');
    new PlacementSync(db).place(AGENT, recordId, new Date().toISOString());
    runOwnedBy(hostId);
    expect(await callFrom(hostId, undefined)).toMatchObject({ ok: false, code: 'not_your_run' });
    expect(ran).toEqual([]);
    expectOneRow(hostId, 'no run named');
  });

  it('(G10) a call naming another computer’s run is refused, runs nothing, and is recorded', async () => {
    const mine = link('Made-up box');
    const other = link('Other made-up box');
    new PlacementSync(db).place(AGENT, mine.recordId, new Date().toISOString());
    const runId = runOwnedBy(other.hostId);
    expect(await callFrom(mine.hostId, runId)).toMatchObject({ ok: false, code: 'not_your_run' });
    expect(ran).toEqual([]);
    expectOneRow(mine.hostId, 'a run this computer’s boot does not own');
  });

  it('(G15) a call for an agent placed on another computer is refused, runs nothing, and is recorded', async () => {
    const mine = link('Made-up box');
    const other = link('Other made-up box');
    new PlacementSync(db).place(AGENT, other.recordId, new Date().toISOString());
    const runId = runOwnedBy(mine.hostId);
    expect(await callFrom(mine.hostId, runId)).toMatchObject({ ok: false, code: 'not_your_run' });
    expect(ran).toEqual([]);
    expectOneRow(mine.hostId, 'an agent placed on another computer');
  });

  it('(W18) an agent’s calls from the computer it is leaving are refused and recorded, and the new one’s are not', async () => {
    const from = link('Made-up box');
    const to = link('Other made-up box');
    const placements = new PlacementSync(db);
    const moves = new MoveStore(db);
    placements.place(AGENT, from.recordId, new Date().toISOString());
    const oldRun = runOwnedBy(from.hostId);
    const move = moves.begin({
      agentId: AGENT,
      fromHostId: from.recordId,
      toHostId: to.recordId,
      askedBy: OWNER,
    });
    expect(await callFrom(from.hostId, oldRun)).toMatchObject({ ok: false, code: 'not_your_run' });
    expect(ran).toEqual([]);
    expectOneRow(from.hostId, 'an agent being moved off this computer');

    placements.place(AGENT, to.recordId, new Date().toISOString());
    moves.placed(move.id);
    expect(await callFrom(from.hostId, oldRun)).toMatchObject({ ok: false });
    expect(refusalRows().at(-1)?.reason).toBe('an agent placed on another computer');
    db.update(turnRuns).set({ status: 'ended' }).where(eq(turnRuns.id, oldRun)).run();
    const newRun = runOwnedBy(to.hostId);
    await callFrom(to.hostId, newRun);
    // The run rule takes it: no third row. (This home has no agent folder, so no tool runs.)
    expect(refusalRows()).toHaveLength(2);
  });

  it.each([
    ['stopped', 'stop'],
    ['paused', 'pause'],
  ] as const)(
    '(G10) a call under a %s run is refused, runs nothing, and is recorded',
    async (_case, via) => {
      const hostId = placedHere();
      const runId = runOwnedBy(hostId);
      expect(writeStopRequest(getRunRecord()!.store, chat, { via })).toBeDefined();
      expect(await callFrom(hostId, runId)).toMatchObject({ ok: false, code: 'not_your_run' });
      expect(ran).toEqual([]);
      expectOneRow(hostId, 'a run asked to stop or pause');
    }
  );

  it('(G10) a call under an ended run is refused, runs nothing, and is recorded', async () => {
    const hostId = placedHere();
    const runId = runOwnedBy(hostId, { status: 'ended' });
    expect(await callFrom(hostId, runId)).toMatchObject({ ok: false, code: 'not_your_run' });
    expect(ran).toEqual([]);
    expectOneRow(hostId, 'a run that is not live');
  });

  it('(G10) a call from background work the run never registered is refused, runs nothing, and is recorded', async () => {
    const hostId = placedHere();
    const runId = runOwnedBy(hostId, { status: 'ended' });
    expect(await callFrom(hostId, runId, 'made-up-task')).toMatchObject({
      ok: false,
      code: 'not_your_run',
    });
    expect(ran).toEqual([]);
    expectOneRow(hostId, 'a helper the run never registered');
  });

  it('(G10) a call naming an earlier boot’s run of this computer is refused, runs nothing, and is recorded', async () => {
    const hostId = placedHere();
    const runId = runOwnedBy(hostId, { boot: EARLIER_BOOT });
    expect(await callFrom(hostId, runId)).toMatchObject({ ok: false, code: 'not_your_run' });
    expect(ran).toEqual([]);
    expectOneRow(hostId, 'a run this computer’s boot does not own');
  });

  it('(G10) a call naming another chat’s run is refused, runs nothing, and is recorded', async () => {
    const hostId = placedHere();
    const runId = runOwnedBy(hostId, { chatKey: randomUUID() });
    expect(await callFrom(hostId, runId)).toMatchObject({ ok: false, code: 'not_your_run' });
    expect(ran).toEqual([]);
    expectOneRow(hostId, 'another chat’s run');
  });

  it('(G15) a call for an agent placed on no computer is refused, runs nothing, and is recorded', async () => {
    const { hostId } = link('Made-up box');
    const runId = runOwnedBy(hostId);
    expect(await callFrom(hostId, runId)).toMatchObject({ ok: false, code: 'not_your_run' });
    expect(ran).toEqual([]);
    expectOneRow(hostId, 'an agent placed on another computer');
  });

  it('(G10) past 10 refusals a minute a computer’s calls are counted, not recorded one by one, and one row says how many', async () => {
    const { hostId, recordId } = link('Made-up box');
    new PlacementSync(db).place(AGENT, recordId, new Date().toISOString());
    runOwnedBy(hostId);
    for (let i = 0; i < 12; i += 1) await callFrom(hostId, undefined);
    expect(ran).toEqual([]);
    expect(refusalRows()).toHaveLength(10);
    clock += 61_000;
    await callFrom(hostId, undefined);
    const rows = refusalRows();
    expect(rows).toHaveLength(12);
    const counted = rows.filter((row) => row.targetId === null);
    expect(counted).toHaveLength(1);
    expect(counted[0]!.reason).toBe(
      '2 more refused calls from this computer in one minute were not recorded one by one'
    );
    expect(JSON.parse(counted[0]!.source)).toMatchObject({ via: 'computer', hostId });
    expect(counted[0]!.visibility).toBe('participants');
  });
});

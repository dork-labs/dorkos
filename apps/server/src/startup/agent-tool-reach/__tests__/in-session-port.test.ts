/**
 * Claude Code's in-session DorkOS tools call through the tools port with the
 * run their chat's turn is running now, read per call (spec
 * `computer-side-starts-alone` §5.1, C11-2b; proofs D2 and the warm process).
 *
 * One real in-session server, as a warm process keeps it across turns, a real
 * MCP client, the real run record, and turns started through the dispatcher's
 * own `withRunTurn`, so the run each call names comes from where production
 * sets it.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { activityEvents, eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  composeRegistry,
  defineCapability,
  initCapabilityTierGate,
  initPermissionGate,
  resetCapabilityTierGate,
  resetPermissionGate,
  type TierEnforcementAttempt,
} from '../../../services/core/capabilities/index.js';
import { ApprovalService } from '../../../services/core/approvals/index.js';
import { createCapabilityGateAuditObserver } from '../../../services/core/agent-identity/capability-gate-audit.js';
import { ActivityService } from '../../../services/record/activity/activity-service.js';
import { writeStopRequest } from '../../../services/runs/run-stops.js';
import {
  disposeProjector,
  getOrCreateProjector,
  rekeyProjector,
} from '../../../services/session/session-state-projector.js';
import { eventFanOut } from '../../../services/core/event-fan-out.js';
import type { AgentToolDeps } from '../../../services/core/agent-tool-kit/agent-tool-kit.js';
import {
  clearTestHomes,
  registerEveryFolderAsHome,
} from '../../../services/core/agent-identity/__tests__/agent-home-fixture.js';
import { installRunRecord, uninstallRunRecord } from '../../../services/runs/index.js';
import type { RunStore } from '../../../services/runs/run-store.js';
// Loaded for its rename listener, as in production: the chat's old id then resolves to its new one.
import '../../../services/session/message-dispatcher.js';
import { withRunTurn } from '../../../services/session/message-dispatcher/turn-deps.js';
import { forgetLiveRuns } from '../../../services/session/turn-port/live-runs.js';
import type { TriggerTurnDeps } from '../../../services/session/trigger-turn.js';
import { composeDorkOsToolServer } from '../in-session-tools.js';

const CHAT = 'chat-in-session-port';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const EPOCH = '01BOOTEPOCH000000000000000';

let ran: string[] = [];
const probes = {
  name: 'probe',
  capabilities: [
    defineCapability({
      id: 'probe.read',
      title: 'Read a probe',
      description: 'Reads nothing.',
      tier: 'observe',
      area: null,
      areaNote: 'test probe',
      input: z.object({}),
      output: z.unknown(),
      surfaces: { mcp: { toolName: 'probe_read', servers: ['in-session'] } },
      invoke: async () => (ran.push('read'), { read: true }),
    }),
    defineCapability({
      id: 'probe.destroy',
      title: 'Destroy a probe',
      description: 'Cannot be undone.',
      tier: 'destructive',
      area: 'rooms',
      input: z.object({}),
      output: z.unknown(),
      surfaces: { mcp: { toolName: 'probe_destroy', servers: ['in-session'] } },
      invoke: async () => (ran.push('destroy'), { destroyed: true }),
    }),
  ],
};

let db: Db;
let store: RunStore;
let attempts: TierEnforcementAttempt[];

/** A run of the chat, running now under this boot, for the agent. */
function runningRun(chatKey = CHAT): string {
  const run = store.create({ chatKey, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({
      status: 'running',
      agentId: AGENT,
      ownerEpoch: EPOCH,
      leaseUntil: Date.now() + 60 * 60_000,
    })
    .where(eq(turnRuns.id, run.id))
    .run();
  return run.id;
}

/** End a run, as its turn's end would. */
function endRun(runId: string): void {
  db.update(turnRuns).set({ status: 'ended' }).where(eq(turnRuns.id, runId)).run();
}

/** One server for the chat, kept across turns as a warm process keeps it, and a client on it. */
async function warmServer(registered = true, session = { sdkSessionId: CHAT }) {
  const deps = {
    defaultCwd: '/tmp/in-session-port',
    dorkHome: '/tmp/in-session-port-home',
    meshCore: {
      getSubjectByPath: () => (registered ? { subject: 'agent.probe', agentId: AGENT } : undefined),
    },
  } as unknown as AgentToolDeps;
  const server = composeDorkOsToolServer(
    deps,
    // The live object itself, so a test can move its runtime id as the runtime does.
    Object.assign(session, { eventQueue: [], cwd: '/tmp/in-session-port' }),
    // Built under the id the chat had when the process launched.
    session.sdkSessionId,
    undefined,
    composeRegistry([probes], { logger: noopLogger })
  );
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'in-session-port', version: '0.0.0' });
  await Promise.all([server.instance.connect(serverSide), client.connect(clientSide)]);
  return (name: string) => client.callTool({ name, arguments: {} }) as Promise<CallToolResult>;
}

/** Run one dispatched turn of the chat under `runId`, calling `tool` while it runs. */
async function turn(
  runId: string,
  call: () => Promise<CallToolResult>,
  chat = CHAT
): Promise<CallToolResult> {
  let answer: CallToolResult | undefined;
  const deps = {
    type: 'claude-code',
    getCapabilities: () => ({}),
    interruptQuery: async () => true,
    sendMessage: () =>
      (async function* (): AsyncGenerator<StreamEvent> {
        answer = await call();
        yield { type: 'done', data: { sessionId: CHAT } } as StreamEvent;
      })(),
  } as unknown as TriggerTurnDeps;
  for await (const _event of withRunTurn(deps, runId, {}).sendMessage(chat, 'hi', {})) {
    // drained
  }
  return answer!;
}

const textOf = (result: CallToolResult) => (result.content[0] as { text: string }).text;

/** The activity rows the gate's audit observer wrote; its writes are fire-and-forget. */
async function auditRows() {
  await new Promise((resolve) => setImmediate(resolve));
  return db.select().from(activityEvents).all();
}

beforeEach(() => {
  registerEveryFolderAsHome();
  db = createTestDb();
  store = installRunRecord(db, { epoch: EPOCH, ownerHolds: () => true });
  ran = [];
  attempts = [];
  // The production audit observer, so one record per call is read off the real feed.
  const audit = createCapabilityGateAuditObserver(new ActivityService(db));
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  initCapabilityTierGate({
    approvals: new ApprovalService(db),
    onAttempt: (a) => {
      attempts.push(a);
      audit(a);
    },
  });
});

afterEach(() => {
  uninstallRunRecord();
  forgetLiveRuns();
  resetCapabilityTierGate();
  resetPermissionGate();
  clearTestHomes();
  vi.restoreAllMocks();
});

describe('a warm process', () => {
  it('names the second turn’s run on the second turn, not the first’s', async () => {
    const call = await warmServer();
    const first = runningRun();
    expect((await turn(first, () => call('probe_read'))).isError).toBeFalsy();
    endRun(first);
    // Were the first turn's run still named, the record's live run would refuse it.
    expect((await turn(runningRun(), () => call('probe_read'))).isError).toBeFalsy();
    expect(ran).toEqual(['read', 'read']);
  });

  it('is refused, and runs nothing, when the turn’s run is not the chat’s live run', async () => {
    const call = await warmServer();
    const stale = runningRun();
    endRun(stale);
    const answer = await turn(stale, () => call('probe_read'));
    expect(answer.isError).toBe(true);
    expect(JSON.parse(textOf(answer))).toMatchObject({ code: 'not_your_run' });
    expect(ran).toEqual([]);
  });
});

describe('a chat renamed mid-turn (its runtime id is not the id it was dispatched under)', () => {
  it.each([
    ['its run has ended', 'ended'],
    ['a stop was asked', 'stopped'],
  ])('is judged at its run under the new id, and refused once %s', async (_case, how) => {
    // Ids of this case's own: a rename is remembered for the life of the process.
    const [born, renamed] = [`request-${how}`, `canonical-${how}`];
    const session = { sdkSessionId: born };
    const call = await warmServer(true, session);
    const runId = runningRun(born);
    getOrCreateProjector(born);
    let first: CallToolResult | undefined;
    const second = await turn(
      runId,
      async () => {
        // The runtime learns its own id mid-turn; the chat's rows and runs move with it.
        rekeyProjector(born, renamed);
        store.rekeyChat(born, renamed);
        session.sdkSessionId = renamed;
        first = await call('probe_read');
        if (how === 'ended') endRun(runId);
        else writeStopRequest(store, renamed, { via: 'stop' });
        return call('probe_read');
      },
      born
    );
    if (!first) throw new Error('the first call never ran');
    expect(first.isError).toBeFalsy();
    // Only the port refuses this; the registry alone would have run it.
    expect(JSON.parse(textOf(second))).toMatchObject({ code: 'not_your_run' });
    expect(ran).toEqual(['read']);
    disposeProjector(renamed);
  });
});

describe('the gate decides once per in-process call, and audits it once (D2)', () => {
  it('an ask: one approval_required decision, nothing run', async () => {
    initPermissionGate({
      readConfig: () => ({
        preset: 'trusted',
        defaults: { areas: {}, actions: { 'probe.destroy': 'ask' } },
      }),
    });
    const call = await warmServer();
    const answer = await turn(runningRun(), () => call('probe_destroy'));
    expect(textOf(answer)).toContain('approval');
    expect(attempts.map((a) => a.decision.outcome)).toEqual(['approval_required']);
    expect(await auditRows()).toHaveLength(1);
    expect(ran).toEqual([]);
  });

  it('a Blocked tool reaches its gate’s refusal, not "no such tool"', async () => {
    initPermissionGate({
      readConfig: () => ({
        preset: 'trusted',
        defaults: { areas: {}, actions: { 'probe.destroy': 'blocked' } },
      }),
    });
    const call = await warmServer();
    const answer = await turn(runningRun(), () => call('probe_destroy'));
    expect(textOf(answer)).not.toContain('tool_not_found');
    expect(attempts.map((a) => a.decision.outcome)).toEqual(['denied']);
    expect(await auditRows()).toHaveLength(1);
    expect(ran).toEqual([]);
  });
});

describe('the direct path, kept and counted', () => {
  it('no registered agent: the call runs straight through the registry', async () => {
    const call = await warmServer(false);
    const answer = await turn(runningRun(), () => call('probe_read'));
    expect(answer.isError).toBeFalsy();
    expect(ran).toEqual(['read']);
  });
});

describe('a registered agent’s call with no live run here (C11-3)', () => {
  it('after a restart (no live run, no marker): refused through the port, never passed', async () => {
    // A fresh process: nothing in the live-run map, as after a restart, while the record
    // still has the chat's run from before it.
    endRun(runningRun());
    const call = await warmServer();
    const answer = await call('probe_read');
    expect(JSON.parse(textOf(answer))).toMatchObject({ code: 'not_your_run' });
    expect(ran).toEqual([]);
  });

  it('after its turn ended (only the ended run’s marker): refused, and nothing runs', async () => {
    const call = await warmServer();
    const first = runningRun();
    await turn(first, () => call('probe_read'));
    endRun(first);
    const answer = await call('probe_read');
    expect(JSON.parse(textOf(answer))).toMatchObject({ code: 'not_your_run' });
    expect(ran).toEqual(['read']);
  });
});

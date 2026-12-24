/**
 * The tools port's run rule and refusals (spec `computer-side-starts-alone`
 * §5.1, C10-3; proof D7's cases with no background work; security M2, M3, M4,
 * n1). The run reads are the real run record and binding links.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installAgentIdFold } from '@dorkos/shared/agent-id-fold';
import { configureAgentIdFold } from '../../../lib/identity/agent-id-fold.js';
import { readManifest } from '@dorkos/shared/manifest';
import { RelayAgentIdSchema } from '@dorkos/shared/session-relay';
import { TOOLS_PORT_REFUSALS, type ToolsPortContext } from '@dorkos/shared/tools-port';
import type { RunStatus } from '@dorkos/shared/turn-port';
import { logger } from '../../../lib/logger.js';
import type { AgentIdentity } from '../../core/agent-identity/index.js';
import type { ServerPrincipalProof } from '../../core/connections-lease/index.js';
import { createRunBindings } from '../../runs/run-bindings.js';
import { RunStore, type TurnRun } from '../../runs/run-store.js';
import { writeStopRequest } from '../../runs/run-stops.js';
import {
  createToolsPort,
  unwiredToolsPort,
  type LoopbackCaller,
  type ToolSource,
} from '../index.js';

const CHAT = 'chat-demo-1';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const OTHER_AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WC';
const EPOCH = '01BOOTEPOCH000000000000000';
const STARTED = Date.parse('2026-11-24T12:00:00.000Z');
const BINDING = 'binding-a';

let db: Db;
let store: RunStore;
let invoke: ReturnType<typeof vi.fn<ToolSource['invoke']>>;

const ok: CallToolResult = { content: [{ type: 'text', text: '{\n  "done": true\n}' }] };

const source = (): ToolSource => ({
  tools: () =>
    ['demo_read', 'demo_hidden'].map((name) => ({
      name,
      description: `The ${name} tool.`,
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      structured: false,
    })),
  has: (name) => ['demo_read', 'demo_hidden'].includes(name),
  capabilityIdOf: () => undefined,
  invoke,
});

function caller(over: Partial<{ agentId: string; sessionId: string }> = {}): LoopbackCaller {
  const principal = {
    claims: {
      kind: 'runtime',
      owner: { kind: 'local' },
      bindingId: BINDING,
      runtime: 'codex',
      canonicalSessionId: over.sessionId ?? CHAT,
      agentId: over.agentId ?? AGENT,
      agentPath: '/agents/demo',
    },
  } as unknown as ServerPrincipalProof;
  return {
    transport: 'loopback',
    principal,
    identity: { agentId: AGENT } as unknown as AgentIdentity,
    hiddenToolNames: new Set(['demo_hidden']),
    runtimeHiddenToolNames: new Set(['demo_hidden']),
  };
}

const ctx = (over: Partial<ToolsPortContext> = {}): ToolsPortContext => ({
  agentId: AGENT,
  sessionId: CHAT,
  ...over,
});

/** A run of the chat put straight into `status`, with the binding linked to it. */
function linkedRun(
  status: RunStatus = 'running',
  opts: { epoch?: string; lease?: number } = {}
): TurnRun {
  const run = store.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({
      status: 'running',
      agentId: AGENT,
      ownerEpoch: EPOCH,
      leaseUntil: STARTED + 60 * 60_000,
      startedAt: new Date(STARTED).toISOString(),
    })
    .where(eq(turnRuns.id, run.id))
    .run();
  createRunBindings(db, store).link({
    kind: 'bound',
    sessionId: CHAT,
    agentId: AGENT,
    turnBindingId: BINDING,
    openedAt: STARTED + 1_000,
  });
  db.update(turnRuns)
    .set({
      status,
      ownerEpoch: opts.epoch ?? EPOCH,
      leaseUntil: opts.lease ?? STARTED + 60 * 60_000,
    })
    .where(eq(turnRuns.id, run.id))
    .run();
  return store.get(run.id)!;
}

const port = () =>
  createToolsPort({
    source: source(),
    runs: {
      runOfBinding: createRunBindings(db, store).runOf,
      liveRunOf: (c) => store.liveRunOf(c),
      agentPaused: () => false,
    },
    tellLeftOut: () => {},
  });

const call = (c: ToolsPortContext = ctx(), who: LoopbackCaller = caller(), tool = 'demo_read') =>
  port().call(c, who, tool, {}, new AbortController().signal);

const refusedNotYourRun = {
  ok: false,
  code: 'not_your_run',
  message: TOOLS_PORT_REFUSALS.not_your_run,
};

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: EPOCH, now: () => STARTED + 2_000 });
  invoke = vi.fn<ToolSource['invoke']>().mockResolvedValue(ok);
});

describe('a call on its own live run runs, through the registry', () => {
  it('answers the tool’s outcome', async () => {
    const run = linkedRun();
    await expect(call(ctx({ runId: run.id }))).resolves.toEqual({
      ok: true,
      output: '{\n  "done": true\n}',
    });
    expect(invoke).toHaveBeenCalledOnce();
  });

  it('runs on a loopback turn whose run records no agent (the dispatcher launched it)', async () => {
    const run = linkedRun();
    db.update(turnRuns).set({ agentId: null }).where(eq(turnRuns.id, run.id)).run();
    await expect(call()).resolves.toMatchObject({ ok: true });
    expect(invoke).toHaveBeenCalledOnce();
  });

  it('turns a tool that throws into a failed outcome, never a throw', async () => {
    linkedRun();
    invoke.mockRejectedValue(new Error('Invalid arguments'));
    await expect(call()).resolves.toEqual({
      ok: false,
      code: 'tool_error',
      message: 'Invalid arguments',
    });
  });
});

describe('a call that is not part of a running turn of the caller’s is refused, and nothing runs', () => {
  it.each<[string, () => Promise<unknown>]>([
    ['no run linked to the binding', () => call()],
    ['a context naming another agent', () => (linkedRun(), call(ctx({ agentId: OTHER_AGENT })))],
    ['a context naming another chat', () => (linkedRun(), call(ctx({ sessionId: 'chat-other' })))],
    [
      'a body naming another run',
      () => (linkedRun(), call(ctx({ runId: '01HZY8X3K7Q4M2N6P9R5T1V0WD' }))),
    ],
    ['a run that has ended (n1)', () => (linkedRun('ended'), call())],
    ['a run still starting', () => (linkedRun('starting'), call())],
    [
      'a run whose owner is gone',
      () => (
        linkedRun('running', { epoch: '01BOOTEPOCH0000000000000OLD', lease: STARTED }),
        call()
      ),
    ],
    [
      'a run asked to stop',
      () => (linkedRun(), writeStopRequest(store, CHAT, { via: 'stop' }), call()),
    ],
    [
      'any background work, registered or not (M2: C11 opens it)',
      () => {
        const run = linkedRun();
        return call(ctx({ runId: run.id, backgroundWorkId: 'task-1' }));
      },
    ],
    [
      'background work named by an id that does not fit',
      () => {
        const run = linkedRun();
        return call(ctx({ runId: run.id, backgroundWorkId: 'x'.repeat(201) }));
      },
    ],
  ])('%s', async (_case, attempt) => {
    await expect(attempt()).resolves.toEqual(refusedNotYourRun);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('an unlinked binding while the chat has a live run (S1)', async () => {
    const run = store.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
    db.update(turnRuns)
      .set({ status: 'running', agentId: AGENT, ownerEpoch: EPOCH, leaseUntil: STARTED + 60_000 })
      .where(eq(turnRuns.id, run.id))
      .run();
    await expect(call()).resolves.toEqual(refusedNotYourRun);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('a binding linked to an ended run while a newer run is live (S1)', async () => {
    linkedRun('ended');
    const newer = store.create({
      chatKey: CHAT,
      status: 'queued',
      openedBy: 'caller',
      origin: null,
    });
    db.update(turnRuns)
      .set({ status: 'running', agentId: AGENT, ownerEpoch: EPOCH, leaseUntil: STARTED + 60_000 })
      .where(eq(turnRuns.id, newer.id))
      .run();
    await expect(call()).resolves.toEqual(refusedNotYourRun);
    await expect(call(ctx({ runId: newer.id }))).resolves.toEqual(refusedNotYourRun);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('a run of another agent', async () => {
    const run = linkedRun();
    db.update(turnRuns).set({ agentId: OTHER_AGENT }).where(eq(turnRuns.id, run.id)).run();
    await expect(call()).resolves.toEqual(refusedNotYourRun);
  });

  it('logs only the binding, the tool and why', async () => {
    const warn = vi.spyOn(logger, 'warn');
    await call();
    expect(warn).toHaveBeenCalledWith('[tools-port] a call was refused', {
      bindingId: BINDING,
      tool: 'demo_read',
      why: 'an unlinked binding',
    });
    warn.mockRestore();
  });
});

describe('a tool the caller cannot see reads like a missing one (M3)', () => {
  it.each(['demo_hidden', 'no_such_tool'])('%s', async (tool) => {
    linkedRun();
    await expect(call(ctx(), caller(), tool)).resolves.toEqual({
      ok: false,
      code: 'tool_not_found',
      message: TOOLS_PORT_REFUSALS.tool_not_found,
    });
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('an agent file whose id is not a ULID (DOR-5604)', () => {
  const handWritten = 'agent-written-by-hand';
  const handPort = (agentId: string) => {
    const runOf = {
      id: '01HZY8X3K7Q4M2N6P9R5T1V0WR',
      sessionId: CHAT,
      agentId,
      status: 'running',
      endingDetail: {},
      seat: null,
    } as unknown as TurnRun;
    return createToolsPort({
      source: source(),
      runs: { runOfBinding: () => runOf, liveRunOf: () => runOf, agentPaused: () => false },
      tellLeftOut: () => {},
    });
  };

  it('is refused not_your_run on loopback, as on the wire, even when the principal names it', async () => {
    expect(RelayAgentIdSchema.safeParse(handWritten).success).toBe(false);
    await expect(
      handPort(handWritten).call(
        ctx({ agentId: handWritten }),
        caller({ agentId: handWritten }),
        'demo_read',
        {},
        new AbortController().signal
      )
    ).resolves.toEqual(refusedNotYourRun);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('runs under the id its file is read as', async () => {
    configureAgentIdFold('install-made-up-for-tools-port');
    const home = mkdtempSync(path.join(tmpdir(), 'dor-5604-tools-port-'));
    try {
      mkdirSync(path.join(home, '.dork'));
      writeFileSync(
        path.join(home, '.dork', 'agent.json'),
        JSON.stringify({
          id: handWritten,
          name: 'hand-written',
          runtime: 'codex',
          registeredAt: '2026-12-01T00:00:00.000Z',
          registeredBy: 'a-person',
        })
      );
      const manifest = await readManifest(home);
      expect(manifest?.id).toMatch(/^0{10}[0-9A-HJKMNP-TV-Z]{16}$/);
      await expect(
        handPort(manifest!.id).call(
          ctx({ agentId: manifest!.id }),
          caller({ agentId: manifest!.id }),
          'demo_read',
          {},
          new AbortController().signal
        )
      ).resolves.toMatchObject({ ok: true });
    } finally {
      installAgentIdFold(undefined);
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('a call never throws (S4)', () => {
  it('answers tools_unavailable, and runs nothing, when a read fails before the call is decided', async () => {
    const broken = createToolsPort({
      source: source(),
      runs: {
        runOfBinding: () => {
          throw new Error('the machine store is closed');
        },
        liveRunOf: () => undefined,
        agentPaused: () => false,
      },
      tellLeftOut: () => {},
    });
    await expect(
      broken.call(ctx(), caller(), 'demo_read', {}, new AbortController().signal)
    ).resolves.toMatchObject({ ok: false, code: 'tools_unavailable' });
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('unwired', () => {
  it('lists nothing and refuses every call', async () => {
    await expect(unwiredToolsPort.list(ctx(), {})).resolves.toEqual([]);
    await expect(
      unwiredToolsPort.call(ctx(), {}, 'demo_read', {}, new AbortController().signal)
    ).resolves.toMatchObject({ ok: false, code: 'tools_unavailable' });
  });
});

/**
 * The tools port's in-process door for Claude Code's in-session server (spec
 * `computer-side-starts-alone` §5.1, C11-2b): one decision shared with `call`,
 * the tool's own result handed back unchanged. The run reads are the real run
 * record.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { eq, roomSessions, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { TOOLS_PORT_REFUSALS, type ToolsPortContext } from '@dorkos/shared/tools-port';
import type { RunStatus } from '@dorkos/shared/turn-port';
import { RunStore } from '../../runs/run-store.js';
import { writeStopRequest } from '../../runs/run-stops.js';
import { createToolsPort, type InProcessCaller, type ToolSource } from '../index.js';

const CHAT = 'chat-in-process-1';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const OTHER = '01HZY8X3K7Q4M2N6P9R5T1V0WC';
const EPOCH = '01BOOTEPOCH000000000000000';
const NOW = Date.parse('2026-12-10T12:00:00.000Z');

let db: Db;
let store: RunStore;
let invoke: ReturnType<typeof vi.fn<ToolSource['invoke']>>;

const port = () =>
  createToolsPort({
    source: {
      tools: () => [],
      has: (name) => ['demo_read', 'demo_later'].includes(name),
      capabilityIdOf: () => undefined,
      invoke,
    },
    runs: {
      runOfBinding: () => undefined,
      liveRunOf: (chat) => store.liveRunOf(chat),
      agentPaused: () => false,
    },
    tellLeftOut: () => {},
  });

/** A run of the chat in `status`, with `agentId`. */
function run(status: RunStatus = 'running', agentId: string | null = AGENT): string {
  const created = store.create({
    chatKey: CHAT,
    status: 'queued',
    openedBy: 'caller',
    origin: null,
  });
  db.update(turnRuns)
    .set({ status, agentId, ownerEpoch: EPOCH, leaseUntil: NOW + 60 * 60_000 })
    .where(eq(turnRuns.id, created.id))
    .run();
  return created.id;
}

const caller = (runId: string): InProcessCaller => ({
  transport: 'in-process',
  agentId: AGENT,
  sessionId: CHAT,
  runId,
  facts: async () => undefined,
  runtimeHiddenToolNames: new Set(['demo_later']),
  connectorTools: false,
});

const ctx = (runId: string, over: Partial<ToolsPortContext> = {}): ToolsPortContext => ({
  agentId: AGENT,
  sessionId: CHAT,
  runId,
  ...over,
});

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: EPOCH, now: () => NOW });
  invoke = vi.fn<ToolSource['invoke']>();
});

describe('a call on its chat’s live run', () => {
  it('answers the tool’s own result, unchanged, where `call` would cut it', async () => {
    const long: CallToolResult = {
      isError: true,
      content: [{ type: 'text', text: 'x'.repeat(5_000) }],
    };
    invoke.mockResolvedValue(long);
    const id = run();
    await expect(
      port().callInProcess(ctx(id), caller(id), 'demo_read', {}, undefined)
    ).resolves.toBe(long);
    await expect(
      port().call(ctx(id), caller(id), 'demo_read', {}, new AbortController().signal)
    ).resolves.toMatchObject({
      ok: false,
      message: expect.stringMatching(/cut/),
    });
  });

  it('lets a tool’s throw through, as the direct call did', async () => {
    invoke.mockRejectedValue(new Error('Invalid arguments'));
    const id = run();
    await expect(
      port().callInProcess(ctx(id), caller(id), 'demo_read', {}, undefined)
    ).rejects.toThrow('Invalid arguments');
  });
});

describe('the same refused call through `call` and `callInProcess` gives the same refusal', () => {
  it.each<[string, () => { c: ToolsPortContext; who: InProcessCaller; tool?: string }]>([
    [
      'a context naming another run',
      () => ((id) => ({ c: ctx(id, { runId: OTHER }), who: caller(id) }))(run()),
    ],
    ['a run that has ended', () => ((id) => ({ c: ctx(id), who: caller(id) }))(run('ended'))],
    ['a run still starting', () => ((id) => ({ c: ctx(id), who: caller(id) }))(run('starting'))],
    [
      'another agent’s run',
      () => ((id) => ({ c: ctx(id), who: caller(id) }))(run('running', OTHER)),
    ],
    [
      'a context naming another agent',
      () => ((id) => ({ c: ctx(id, { agentId: OTHER }), who: caller(id) }))(run()),
    ],
    [
      'background work',
      () => ((id) => ({ c: ctx(id, { backgroundWorkId: 'task-1' }), who: caller(id) }))(run()),
    ],
    [
      'a run asked to stop',
      () => {
        const id = run();
        writeStopRequest(store, CHAT, { via: 'stop' });
        return { c: ctx(id), who: caller(id) };
      },
    ],
    [
      // No background reads wired: a seat's run cannot be checked, so it is refused (C11-3).
      'a run created in a room seat, with nothing to check the seat against',
      () => {
        db.insert(roomSessions)
          .values({ roomId: 'room-made-up', authorId: 'ana', sessionId: CHAT, createdAt: 'x' })
          .run();
        return ((id) => ({ c: ctx(id), who: caller(id) }))(run());
      },
    ],
    [
      'a tool its runtime is not shown',
      () => ((id) => ({ c: ctx(id), who: caller(id), tool: 'demo_later' }))(run()),
    ],
    [
      'no such tool',
      () => ((id) => ({ c: ctx(id), who: caller(id), tool: 'no_such_tool' }))(run()),
    ],
  ])('%s', async (_case, setUp) => {
    const { c, who, tool = 'demo_read' } = setUp();
    const outcome = await port().call(c, who, tool, {}, new AbortController().signal);
    const result = await port().callInProcess(c, who, tool, {}, undefined);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(result.isError).toBe(true);
    expect(JSON.parse((result.content[0] as { text: string }).text)).toEqual({
      code: outcome.code,
      error: outcome.message,
    });
    expect(outcome.message).toBe(
      TOOLS_PORT_REFUSALS[outcome.code as keyof typeof TOOLS_PORT_REFUSALS]
    );
    expect(invoke).not.toHaveBeenCalled();
  });
});

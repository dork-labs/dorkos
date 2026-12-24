/**
 * A tool's inner calls through the port (spec `computer-side-starts-alone`
 * §5.11): each is decided afresh by the source (where the gate runs), only the
 * fixed list is reachable, and each inner row names the outer call while the
 * outer call keeps one record of its own (proof D2). The run reads and the
 * audit log are real.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { auditEvents, eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { ToolsPortContext, ToolsPortOutcome } from '@dorkos/shared/tools-port';
import { AuditLog } from '../../record/audit/audit-log.js';
import { runInToolCallScope } from '../../record/audit/index.js';
import { RunStore } from '../../runs/run-store.js';
import { createToolsPort, type InProcessCaller, type ToolSource } from '../index.js';

const CHAT = 'chat-sub-call-1';
/** Another chat of the same agent, with a live run an inner call's arguments name. */
const OTHER_CHAT = 'chat-sub-call-2';
const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const EPOCH = '01BOOTEPOCH000000000000000';
const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const OUTER = 'read_canvas_document';
const ok: CallToolResult = { content: [{ type: 'text', text: '{"done":true}' }] };

let db: Db;
let log: AuditLog;
let store: RunStore;
/** Tools the fake gate refuses, as the registry's gate would. */
let refusedByGate: Set<string>;
/** What the outer tool's inner calls answered. */
let inner: ToolsPortOutcome[];
/** Every tool the source was asked to run, in order. */
let invoked: string[];
/** What each run was decided on: the caller and the frozen level the port handed the source. */
let decidedOn: { caller: unknown; frozen: unknown }[];
/** Every chat whose live run the port read to decide a call, in order. */
let asked: string[];
/** The other chat's live run, which an inner call's arguments name. */
let otherRun: string;
/** What an inner tool's own inner call answered. */
let nested: ToolsPortOutcome[];

/** Record one row as the registry's observer would, for a tool that ran or was refused. */
function recordRow(tool: string, outcome: 'ok' | 'refused'): void {
  log.record({
    actor: { accountId: `agent:${AGENT}`, kind: 'agent', name: 'Scout' },
    source: { surface: 'mcp' },
    action: outcome === 'ok' ? 'capability.invoked' : 'capability.refused',
    operation: 'execute',
    target: { type: 'capability', id: tool },
    outcome,
    summary: `Ran ${tool}`,
  });
}

/** A source whose outer tool reaches two inner tools through the door it was handed. */
const source = (): ToolSource => ({
  tools: () => [],
  has: (name) => name === OUTER,
  capabilityIdOf: (name) => (name === OUTER ? 'ui.read_canvas_document' : undefined),
  invoke: async (name, _input, caller, _signal, frozen, door) => {
    invoked.push(name);
    decidedOn.push({ caller, frozen });
    if (refusedByGate.has(name)) {
      recordRow(name, 'refused');
      return { isError: true, content: [{ type: 'text', text: '{"code":"BLOCKED"}' }] };
    }
    if (name === OUTER && door) {
      // Arguments that name another run, marks and ceiling change nothing the call is decided on.
      inner.push(
        await door.subCall('canvas.read_session_document', {
          agentId: AGENT,
          sessionId: OTHER_CHAT,
          runId: otherRun,
          marks: ['clean'],
          ceiling: 'full',
        })
      );
      inner.push(await door.subCall('delete_agent', { agentId: AGENT }));
    }
    if (name !== OUTER && door) {
      nested.push(await door.subCall('canvas.read_session_document', {}));
    }
    recordRow(name, 'ok');
    return ok;
  },
});

const port = () =>
  createToolsPort({
    source: source(),
    runs: {
      runOfBinding: () => undefined,
      agentPaused: () => false,
      liveRunOf: (chat) => {
        asked.push(chat);
        return store.liveRunOf(chat);
      },
    },
    tellLeftOut: () => {},
    callScope: runInToolCallScope,
  });

function run(chatKey = CHAT): string {
  const created = store.create({
    chatKey,
    status: 'queued',
    openedBy: 'caller',
    origin: null,
  });
  db.update(turnRuns)
    .set({ status: 'running', agentId: AGENT, ownerEpoch: EPOCH, leaseUntil: NOW + 60 * 60_000 })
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
  runtimeHiddenToolNames: new Set(),
  connectorTools: false,
});

const ctx = (runId: string): ToolsPortContext => ({ agentId: AGENT, sessionId: CHAT, runId });

/** The stored rows' targets and links. */
function rows(): { tool: string | null; links: { causedBy?: string; refs?: string[] } }[] {
  return db
    .select()
    .from(auditEvents)
    .all()
    .map((row) => ({ tool: row.targetId, links: row.links ? JSON.parse(row.links) : {} }));
}

beforeEach(() => {
  db = createTestDb();
  log = new AuditLog(db);
  store = new RunStore(db, { epoch: EPOCH, now: () => NOW });
  refusedByGate = new Set();
  inner = [];
  invoked = [];
  decidedOn = [];
  nested = [];
  asked = [];
  otherRun = run(OTHER_CHAT);
});

describe('a tool’s inner calls', () => {
  it('runs an inner tool on the list through the source, and refuses one off it as missing', async () => {
    const id = run();
    await expect(
      port().call(ctx(id), caller(id), OUTER, {}, new AbortController().signal)
    ).resolves.toMatchObject({ ok: true });

    expect(invoked).toEqual([OUTER, 'canvas.read_session_document']);
    expect(inner[0]).toMatchObject({ ok: true });
    expect(inner[1]).toMatchObject({ ok: false, code: 'tool_not_found' });
  });

  it('decides an inner call on the outer call’s caller and level, whatever its arguments say', async () => {
    const id = run();
    await port().call(ctx(id), caller(id), OUTER, {}, new AbortController().signal);

    expect(decidedOn).toHaveLength(2);
    expect(decidedOn[1]!.caller).toBe(decidedOn[0]!.caller);
    expect(decidedOn[1]!.frozen).toEqual(decidedOn[0]!.frozen);
    // Both decided on this chat's run: the other chat's live run its arguments named was never read.
    expect(asked.length).toBeGreaterThanOrEqual(2);
    expect(new Set(asked)).toEqual(new Set([CHAT]));
  });

  it('refuses an inner call made from inside an inner call: depth is one', async () => {
    const id = run();
    await port().call(ctx(id), caller(id), OUTER, {}, new AbortController().signal);

    expect(nested).toEqual([expect.objectContaining({ ok: false, code: 'tool_not_found' })]);
    expect(invoked).toEqual([OUTER, 'canvas.read_session_document']);
  });

  it('decides an inner call on its own: the gate refuses it while the outer call runs', async () => {
    refusedByGate.add('canvas.read_session_document');
    const id = run();
    await expect(
      port().call(ctx(id), caller(id), OUTER, {}, new AbortController().signal)
    ).resolves.toMatchObject({ ok: true });

    expect(inner[0]).toMatchObject({ ok: false });
    expect(rows().find((row) => row.tool === 'canvas.read_session_document')).toBeDefined();
  });

  it('links each inner row to the outer call, which keeps one record of its own', async () => {
    const id = run();
    await port().call(ctx(id), caller(id), OUTER, {}, new AbortController().signal);

    const stored = rows();
    const [innerRow] = stored.filter((row) => row.tool === 'canvas.read_session_document');
    const outerRows = stored.filter((row) => !row.links.causedBy?.startsWith('call:'));
    expect(outerRows).toHaveLength(1);
    expect(outerRows[0]!.tool).toBe(OUTER);
    const outerRef = outerRows[0]!.links.refs?.[0];
    // The wire formats the audit trail writes: `dork:call:<id>` on the outer call, `call:<id>` inner.
    expect(outerRef).toMatch(/^dork:call:[0-9A-Z]{26}$/);
    const callId = outerRef!.slice('dork:call:'.length);
    expect(innerRow!.links.causedBy).toBe(`call:${callId}`);
  });

  it('leaves the links of a call that made no inner call as they were', async () => {
    const id = run();
    await port().call(ctx(id), caller(id), OUTER, {}, new AbortController().signal);
    const plain = createToolsPort({
      source: { ...source(), invoke: async (name) => (recordRow(name, 'ok'), ok) },
      runs: {
        runOfBinding: () => undefined,
        agentPaused: () => false,
        liveRunOf: (chat) => store.liveRunOf(chat),
      },
      tellLeftOut: () => {},
      callScope: runInToolCallScope,
    });
    await plain.call(ctx(id), caller(id), OUTER, {}, new AbortController().signal);
    expect(rows().at(-1)!.links).toEqual({});
  });
});

/** Listed names and the capability ids behind them, as the registry's source resolves them. */
const LISTED: Record<string, string> = {
  control_ui: 'ui.control',
  get_ui_state: 'ui.state',
  read_canvas_document: 'ui.read_canvas_document',
  browser_click: 'ui.click',
};

/** A source whose every listed tool tries one inner tool, `tries`, through its door. */
function pinnedPort(tries: string) {
  return createToolsPort({
    source: {
      tools: () => [],
      has: (name) => name in LISTED,
      capabilityIdOf: (name) => LISTED[name],
      invoke: async (name, _input, _caller, _signal, _frozen, door) => {
        invoked.push(name);
        if (name in LISTED && door) inner.push(await door.subCall(tries, {}));
        return ok;
      },
    },
    runs: {
      runOfBinding: () => undefined,
      agentPaused: () => false,
      liveRunOf: (chat) => store.liveRunOf(chat),
    },
    tellLeftOut: () => {},
    callScope: runInToolCallScope,
  });
}

describe('the door is pinned to its own tool', () => {
  it.each([
    ['control_ui', 'rooms.read_canvas_folders'],
    ['control_ui', 'rooms.apply_canvas_command'],
    ['get_ui_state', 'rooms.read_room_canvas_state'],
    ['get_ui_state', 'canvas.read_session_state'],
    ['read_canvas_document', 'canvas.read_session_document'],
  ])('lets %s reach %s', async (outer, tries) => {
    const id = run();
    await pinnedPort(tries).call(ctx(id), caller(id), outer, {}, new AbortController().signal);

    expect(inner).toEqual([expect.objectContaining({ ok: true })]);
    expect(invoked).toEqual([outer, tries]);
  });

  it.each([
    ['browser_click', 'rooms.apply_canvas_command'],
    ['get_ui_state', 'rooms.apply_canvas_command'],
    ['read_canvas_document', 'rooms.apply_canvas_command'],
    ['control_ui', 'canvas.read_session_document'],
  ])('refuses %s reaching %s as missing', async (outer, tries) => {
    const id = run();
    await pinnedPort(tries).call(ctx(id), caller(id), outer, {}, new AbortController().signal);

    expect(inner).toEqual([expect.objectContaining({ ok: false, code: 'tool_not_found' })]);
    expect(invoked).toEqual([outer]);
  });
});

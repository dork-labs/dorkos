/**
 * A tool's inner calls (spec `computer-side-starts-alone` §5.11), against the
 * outer run's state: an inner call under an ended run's background work is
 * decided at the level and marks the home's record froze, and refused once
 * that run was asked to stop, whatever its arguments name. A call from an
 * agent computer gets no sub-call door at all (Security: home-side only until
 * W15).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ToolsPortContext, ToolsPortOutcome } from '@dorkos/shared/tools-port';
import { mintWireComputerProof } from '../../core/capabilities/wire/wire-proof.js';
import { isOwnedBy, remoteRunOwner } from '../../runs/wire-receipts/remote-owner.js';
import type { RunRuleView } from '../../runs/run-types.js';
import type { FrozenTurnLevel } from '../../runs/turn-levels/run-turn-levels.js';
import {
  createToolsPort,
  type InProcessCaller,
  type SourceCallDoor,
  type ToolSource,
} from '../index.js';
import type { BackgroundCalls, RunReads, WireCaller } from '../types.js';

const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB01';
const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const CHAT = 'chat-sub-call-ended-1';
const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR01';
const HELPER = 'helper-demo-1';
const OUTER = 'read_canvas_document';
const INNER = 'canvas.read_session_document';
const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const ok: CallToolResult = { content: [{ type: 'text', text: '{"done":true}' }] };
const FROZEN = { level: 'standard', marks: { outsider: true } } as unknown as FrozenTurnLevel;

let invoked: { name: string; frozen: unknown; door: SourceCallDoor | undefined }[];
let inner: ToolsPortOutcome[];
/** Run between the outer call's start and its inner call, as a stop landing mid-call would. */
let beforeInner: () => void;
let run: RunRuleView;

/** A source whose outer tool makes one inner call, with arguments that name another run. */
const source = (): ToolSource => ({
  tools: () => [
    { name: OUTER, description: 'Outer.', inputSchema: {}, annotations: {}, structured: false },
  ],
  has: (name) => name === OUTER,
  capabilityIdOf: (name) => (name === OUTER ? 'ui.read_canvas_document' : undefined),
  invoke: async (name, _input, _caller, _signal, frozen, door) => {
    invoked.push({ name, frozen, door });
    if (name === OUTER && door) {
      beforeInner();
      inner.push(
        await door.subCall(INNER, {
          runId: 'run-someone-else',
          marks: {},
          level: 'full',
          backgroundWorkId: 'helper-someone-else',
        })
      );
    }
    return ok;
  },
});

/** Background reads for one ended run that registered {@link HELPER} and froze {@link FROZEN}. */
const background = (): BackgroundCalls =>
  ({
    runOfChat: () => run,
    registered: () => true,
    runsRegistering: () => [RUN],
    frozenLevel: () => FROZEN,
    recordable: () => true,
    chatMarksNow: () => ({}),
    agentPaused: () => false,
    agentLevelAdmits: async () => true,
    chatEnded: () => false,
    called: () => {},
  }) as unknown as BackgroundCalls;

const reads = (): RunReads => ({
  runOfBinding: () => undefined,
  agentPaused: () => false,
  liveRunOf: () => (run.status === 'running' ? run : undefined),
  background: background(),
  wire: {
    runById: () => run,
    placementHostOf: () => HOST,
    leaving: () => false,
    letsGoOn: () => true,
    isOwnedBy,
  },
});

const port = () =>
  createToolsPort({ source: source(), runs: reads(), tellLeftOut: () => {}, now: () => NOW });

const helperCaller: InProcessCaller = {
  transport: 'in-process',
  agentId: AGENT,
  sessionId: CHAT,
  runId: RUN,
  backgroundWorkId: HELPER,
  facts: async () => undefined,
  runtimeHiddenToolNames: new Set(),
  connectorTools: false,
};
const helperCtx: ToolsPortContext = {
  agentId: AGENT,
  sessionId: CHAT,
  runId: RUN,
  backgroundWorkId: HELPER,
};

beforeEach(() => {
  invoked = [];
  inner = [];
  beforeInner = () => {};
  run = {
    id: RUN,
    sessionId: CHAT,
    agentId: AGENT,
    status: 'ended',
    startedAt: '2026-12-22T11:00:00.000Z',
    endedAt: new Date(NOW - 1_000).toISOString(),
    endingDetail: {},
    seat: null,
    ownerEpoch: 'boot-epoch-1',
  } as RunRuleView;
});

describe('an inner call under an ended run', () => {
  it('is decided at the level and marks the record froze for the outer run, not its arguments', async () => {
    await port().call(helperCtx, helperCaller, OUTER, {}, new AbortController().signal);

    expect(invoked.map((call) => call.name)).toEqual([OUTER, INNER]);
    expect(invoked[0]!.frozen).toEqual(FROZEN);
    expect(invoked[1]!.frozen).toEqual(FROZEN);
    expect(inner).toEqual([expect.objectContaining({ ok: true })]);
  });

  it('is refused once the outer run was asked to stop, and runs nothing', async () => {
    beforeInner = () => {
      run = { ...run, endingDetail: { afterEndStops: [{}] } } as RunRuleView;
    };
    await port().call(helperCtx, helperCaller, OUTER, {}, new AbortController().signal);

    expect(invoked.map((call) => call.name)).toEqual([OUTER]);
    expect(inner).toEqual([expect.objectContaining({ ok: false, code: 'not_your_run' })]);
  });
});

describe('a call from an agent computer', () => {
  it('gets no sub-call door: the browser seat stays on the home until W15', async () => {
    run = { ...run, status: 'running', endedAt: null, ownerEpoch: remoteRunOwner(HOST, BOOT) };
    const wire: WireCaller = {
      transport: 'wire',
      proof: mintWireComputerProof({ hostId: HOST, bootId: BOOT, ownerLinked: true }),
      identity: { agentPath: '/agents/scout', displayName: 'Scout' } as WireCaller['identity'],
      agentId: AGENT,
      sessionId: CHAT,
      hiddenToolNames: new Set(),
      runtimeHiddenToolNames: new Set(),
    };
    const ctx: ToolsPortContext = { agentId: AGENT, sessionId: CHAT, runId: RUN };

    await expect(
      port().call(ctx, wire, OUTER, {}, new AbortController().signal)
    ).resolves.toMatchObject({ ok: true });
    expect(invoked).toEqual([{ name: OUTER, frozen: undefined, door: undefined }]);
    // Named directly, an inner tool reads as missing to an agent computer.
    await expect(
      port().call(ctx, wire, INNER, {}, new AbortController().signal)
    ).resolves.toMatchObject({ ok: false, code: 'tool_not_found' });
  });
});

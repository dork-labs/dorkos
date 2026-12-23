/**
 * @vitest-environment node
 *
 * The computer's half of `kit.call` (spec `space-computer-contract` §5.4,
 * W13), read through the connection's own frame reader: a call dropped after
 * it was sent and sent again on a new connection joins the run or gets the
 * stored outcome, and the kit tool runs once (D10). `cancel` aborts the run,
 * and a computer that did not agree `kit.call` refuses it. The agent's folder
 * comes from this computer's own placement, and an unplaced agent runs nothing
 * (Security S8).
 */
import { describe, expect, it } from 'vitest';
import { SESSION_RELAY_FEATURES } from '@dorkos/shared/session-relay';
import { AGENT_COMPUTER_MAX_TOOL_OUTPUT_BYTES } from '@dorkos/shared/session-relay-agent-computer';
import {
  KIT_ANSWER_TOO_LARGE,
  KIT_INVALID_ANSWER,
  KitCallAnswerSchema,
  type KitCallAnswer,
  type KitCallRequest,
} from '@dorkos/shared/wire/kit';
import { HubFeatureLink } from '../hub-features.js';
import type { KitCallContext, KitRunner } from '../../../capability-kit/capability-kit.js';
import { KitServer, type KitPlacementOf } from '../kit-server.js';

/** The kit server's default keep for a finished or cancelled call: ten minutes. */
const KIT_OUTCOME_KEEP_MS = 10 * 60_000;

const CALL: KitCallRequest = {
  op: 'kit.call',
  callId: '01KJXYKJYW4N8QGQ5W4GB6YC01',
  agentId: '01KJXYKJYW4N8QGQ5W4GB6YA01',
  sessionId: '5f0c1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b',
  runId: '01KJXYKJYW4N8QGQ5W4GB6YR01',
  tool: 'get_session_count',
  input: {},
  callerFacts: { agentLive: true },
};

const ANSWER: KitCallAnswer = { ok: true, output: { count: 3 } };

/** A runner that counts its runs and finishes each when told to. */
function gatedRunner() {
  const finishers: Array<(answer: KitCallAnswer) => void> = [];
  const signals: AbortSignal[] = [];
  const runner: KitRunner = {
    runs: () => true,
    call: (_toolId, _input, _context, signal) => {
      signals.push(signal!);
      return new Promise((resolve) => finishers.push(resolve));
    },
  };
  return { runner, finishers, signals, runs: () => finishers.length };
}

/** One connection to the home, agreeing `home`, with what it sent. */
function connect(kit: KitServer | null, home = ['kit.call', 'call.cancel']) {
  const sent: unknown[] = [];
  const named = [...SESSION_RELAY_FEATURES, 'kit.call', 'call.cancel'];
  const link = new HubFeatureLink(named, 'agent-computer', {
    send: (text) => sent.push(JSON.parse(text)) > 0,
    kit,
  });
  link.read(JSON.stringify({ type: 'features', features: home }));
  const call = (id: string) => link.read(JSON.stringify({ type: 'request', id, request: CALL }));
  return { link, sent, call };
}

/** This computer placed the call's agent in its own folder. */
const PLACED_HOME = '/data/made-up/agent-computer/agents/01KJXYKJYW4N8QGQ5W4GB6YA01/home';
const placed: KitPlacementOf = (agentId) =>
  agentId === CALL.agentId ? { homePath: PLACED_HOME, name: 'Atlas' } : undefined;

/** The kit tool each call's name stands for. */
const toolIdOf = (name: string) => (name === 'get_session_count' ? 'operator.count' : undefined);

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('kit.call on the computer', () => {
  it('joins a repeat sent on a new connection while the call runs, and runs the tool once', async () => {
    const gate = gatedRunner();
    const kit = new KitServer(gate.runner, toolIdOf, placed);
    const first = connect(kit);
    expect(first.call('r1')).toEqual({ kind: 'handled' });
    // The connection drops after the call was sent; the home sends it again.
    const second = connect(kit);
    expect(second.call('r1')).toEqual({ kind: 'handled' });
    await settle();
    gate.finishers[0]!(ANSWER);
    await settle();
    expect(gate.runs()).toBe(1);
    expect(second.sent).toEqual([{ type: 'result', id: 'r1', ok: true, body: ANSWER }]);
  });

  it('answers a repeat after the call finished with the stored outcome, kept 10 minutes', async () => {
    const gate = gatedRunner();
    let now = 1_000;
    const kit = new KitServer(gate.runner, toolIdOf, placed, { now: () => now });
    connect(kit).call('r1');
    await settle();
    gate.finishers[0]!(ANSWER);
    await settle();
    now += KIT_OUTCOME_KEEP_MS - 1;
    const again = connect(kit);
    again.call('r7');
    await settle();
    expect(gate.runs()).toBe(1);
    expect(again.sent).toEqual([{ type: 'result', id: 'r7', ok: true, body: ANSWER }]);
    // Past the 10 minutes the outcome is no longer kept.
    now += 1;
    connect(kit).call('r8');
    await settle();
    expect(gate.runs()).toBe(2);
  });

  it('aborts the run when the home gives the call up', async () => {
    const gate = gatedRunner();
    const { link, call } = connect(new KitServer(gate.runner, toolIdOf, placed));
    call('r1');
    await settle();
    expect(link.read(JSON.stringify({ type: 'cancel', id: 'r1' }))).toEqual({ kind: 'handled' });
    expect(gate.signals[0]!.aborted).toBe(true);
  });

  it('answers a tool that returns a picture inside the bounds, and one past them with a refusal (O6)', async () => {
    const picture: KitCallAnswer = {
      ok: true,
      output: 'Captured.',
      images: [{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }],
    };
    const huge: KitCallAnswer = {
      ok: true,
      output: 'x',
      images: [{ mimeType: 'image/png', data: 'A'.repeat(AGENT_COMPUTER_MAX_TOOL_OUTPUT_BYTES) }],
    };
    for (const [answer, sent] of [
      [picture, picture],
      [huge, KIT_ANSWER_TOO_LARGE],
    ] as const) {
      const { sent: frames, call } = connect(
        new KitServer({ runs: () => true, call: async () => answer }, toolIdOf, placed)
      );
      call('r1');
      await settle();
      expect(frames).toEqual([{ type: 'result', id: 'r1', ok: true, body: sent }]);
      // What the home reads back is a whole, bounded kit answer.
      const body = (frames[0] as { body: unknown }).body;
      expect(KitCallAnswerSchema.parse(JSON.parse(JSON.stringify(body)))).toEqual(sent);
    }
  });

  it('answers a small malformed answer invalid_answer, never kit_answer_too_large (O6)', async () => {
    const malformed = { ok: true, output: 'x', extra: 1 } as unknown as KitCallAnswer;
    const kit = new KitServer({ runs: () => true, call: async () => malformed }, toolIdOf, placed);
    await expect(kit.outcomeOf(CALL)).resolves.toEqual(KIT_INVALID_ANSWER);
  });

  it('cuts a refusal to 1,000 characters at the wire, and drops its in-process payload', async () => {
    const payload = { code: 'TOO_MANY', error: 'y'.repeat(2_000) };
    const kit = new KitServer(
      {
        runs: () => true,
        call: async () => ({
          ok: false,
          code: 'TOO_MANY',
          message: JSON.stringify(payload),
          payload,
        }),
      },
      toolIdOf,
      placed
    );
    const answer = await kit.outcomeOf(CALL);
    expect(answer).toEqual({
      ok: false,
      code: 'TOO_MANY',
      message: JSON.stringify(payload).slice(0, 1_000),
    });
  });

  it('refuses a callId sent again for another agent, chat or tool, and never hands it that outcome', async () => {
    const gate = gatedRunner();
    const kit = new KitServer(gate.runner, toolIdOf, placed);
    const original = kit.outcomeOf(CALL);
    for (const other of [
      { agentId: '01KJXYKJYW4N8QGQ5W4GB6YA02' },
      { sessionId: '6f0c1a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b' },
      { tool: 'compact_my_session' },
    ]) {
      await expect(kit.outcomeOf({ ...CALL, ...other })).resolves.toMatchObject({
        ok: false,
        code: 'invalid_input',
      });
    }
    await settle();
    gate.finishers[0]!(ANSWER);
    await expect(original).resolves.toEqual(ANSWER);
    expect(gate.runs()).toBe(1);
  });

  it('forgets a cancelled call that never finishes, a bounded time after its cancel', async () => {
    const gate = gatedRunner();
    let now = 1_000;
    const kit = new KitServer(gate.runner, toolIdOf, placed, { now: () => now });
    const { link, call } = connect(kit);
    call('r1');
    await settle();
    link.read(JSON.stringify({ type: 'cancel', id: 'r1' }));
    // Inside the bound a repeat still joins the stuck run.
    now += KIT_OUTCOME_KEEP_MS - 1;
    void kit.outcomeOf(CALL);
    await settle();
    expect(gate.runs()).toBe(1);
    // Past it the entry is gone: the same callId is a new call.
    now += 1;
    void kit.outcomeOf(CALL);
    await settle();
    expect(gate.runs()).toBe(2);
  });

  it('refuses a kit.call that was not agreed, or with no kit here, and keeps the connection', () => {
    const gate = gatedRunner();
    for (const { kit, home } of [
      { kit: new KitServer(gate.runner, toolIdOf, placed), home: ['call.cancel'] },
      { kit: null, home: ['kit.call', 'call.cancel'] },
    ]) {
      expect(connect(kit, home).call('r1')).toMatchObject({
        kind: 'reply',
        frame: { type: 'error', id: 'r1', error: { code: 'needs_update', feature: 'kit.call' } },
      });
    }
    expect(gate.runs()).toBe(0);
  });

  it('hands the tool this computer’s own folder for the agent, and none when the home says it is not live', async () => {
    const seen: KitCallContext[] = [];
    const kit = new KitServer(
      { runs: () => true, call: async (_id, _input, context) => (seen.push(context), ANSWER) },
      toolIdOf,
      placed
    );
    await kit.outcomeOf(CALL);
    await kit.outcomeOf({
      ...CALL,
      callId: '01KJXYKJYW4N8QGQ5W4GB6YC02',
      callerFacts: { agentLive: false },
    });
    expect(seen.map((context) => context.callerFacts)).toEqual([
      { agentPath: PLACED_HOME, agentName: 'Atlas' },
      {},
    ]);
  });

  it('refuses a call for an agent not placed on this computer, and runs nothing (S8)', async () => {
    const gate = gatedRunner();
    const kit = new KitServer(gate.runner, toolIdOf, placed);
    const stranger = { ...CALL, agentId: '01KJXYKJYW4N8QGQ5W4GB6YA02' };
    await expect(kit.outcomeOf(stranger)).resolves.toMatchObject({
      ok: false,
      code: 'agent_not_placed',
    });
    expect(gate.runs()).toBe(0);
  });
});

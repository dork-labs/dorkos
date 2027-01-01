/**
 * A running turn whose rules copy changes, ends or is dropped (W20 S4): over
 * this computer's real copies, held runs and turn taker.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { encodeRulesCopy, type RulesCopyRules } from '@dorkos/shared/wire/rules';
import type { RelayComputerFrame } from '@dorkos/shared/session-relay';
import { turnStartOf } from '../../../hub-relay/__tests__/wire-turns-parts.js';
import { RULES, RUN, copyOf, signed } from '../../rules-copy/__tests__/rules-fixture.js';
import { onlyRaisesMarks } from '../live-rules.js';
import { LocalMarks } from '../local-marks.js';
import { CHAT, RUNTIME, SEND, takerParts } from './taker-parts.js';

const OWN_TURN = '01KJXYKJYW4N8QGQ5W4GB6YR02';
const MATE = { roomId: 'room-tides', authorId: 'member-1' };
const MARKED: RulesCopyRules = {
  ...RULES,
  marks: { outsider: true, teammate: [] },
  outsideText: { ...RULES.outsideText, chatRead: true },
  tools: { ...RULES.tools, held: ['rooms.post'] },
};
const TIGHTER: RulesCopyRules = { ...RULES, level: { asks: 'always', reach: 'read' } };

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

async function running() {
  const parts = takerParts();
  parts.put();
  await parts.serve(turnStartOf(RUN));
  parts.started();
  const object = parts.holder.build(SEND);
  /** The home puts a copy; the answer comes once it is sent. */
  const answers: RelayComputerFrame[] = [];
  const send = (request: object) =>
    parts.rules.handle(
      { type: 'request', id: 'p1', request } as never,
      (frame: RelayComputerFrame) => answers.push(frame)
    );
  const put = (over: Parameters<typeof copyOf>[0]) =>
    send({ op: 'rules.put', ...signed(parts.key.privateKey, copyOf(over)) });
  return { ...parts, object, answers, send, putFrame: put };
}

it('adds a raised mark to the running turn before the copy is acknowledged', async () => {
  const parts = await running();
  parts.raise.mockImplementation(() => expect(parts.answers).toEqual([]));
  parts.putFrame({ version: 2, lifeMs: 90_000, rules: MARKED });
  expect(parts.answers).toMatchObject([{ type: 'result', body: { runId: RUN, version: 2 } }]);
  expect(parts.raise.mock.calls).toEqual([
    [
      CHAT,
      RUN,
      { marks: MARKED.marks, outsideText: MARKED.outsideText, heldTools: ['rooms.post'] },
    ],
  ]);
  expect(parts.holder.current(parts.object)).toMatchObject({
    marks: { outsider: true },
    tools: { held: ['rooms.post'] },
  });
  expect(parts.face.stop).not.toHaveBeenCalled();
});

it('says what a chat is held to when a turn is built and when its copy says more, not at a renewal', async () => {
  const parts = await running();
  expect(parts.held.mock.calls).toEqual([[CHAT, false, SEND.sessionId]]);
  parts.putFrame({ version: 2, lifeMs: 90_000 });
  expect(parts.held).toHaveBeenCalledTimes(1);
  parts.putFrame({ version: 3, lifeMs: 90_000, rules: MARKED });
  expect(parts.held.mock.calls.slice(1)).toEqual([[CHAT, true, SEND.sessionId]]);
});

it('goes on under a renewal, whatever was raised here meanwhile', async () => {
  const parts = await running();
  const local = { ...parts.object, version: 7, marks: { outsider: true, teammate: [] } };
  parts.putFrame({ version: 2, lifeMs: 90_000 });
  expect(parts.answers).toMatchObject([{ type: 'result' }]);
  expect(parts.holder.current(local)).toMatchObject({ marks: { outsider: true } });
  expect(parts.face.stop).not.toHaveBeenCalled();
});

it.each([
  ['a stricter level', { rules: TIGHTER }],
  ['a looser rule', { rules: { ...RULES, mayRunGit: true } }],
  ['a raised mark beside another change', { rules: { ...MARKED, mayRunGit: true } }],
  ['a chat of its own', { sessionId: '1b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b' }],
  ['the background phase', { phase: 'background', backgroundWorkIds: ['b1'], deadlineMs: 9 }],
] as const)('stops the turn before it acknowledges %s', async (_name, over) => {
  const parts = await running();
  let confirm!: () => void;
  parts.face.stop.mockImplementation(
    () => new Promise((done) => (confirm = () => done({ outcome: 'acked', runtime: RUNTIME })))
  );
  parts.putFrame({ version: 2, ...over } as never);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(parts.answers).toEqual([]);
  expect(parts.holder.current(parts.object)).toBeUndefined();
  // The old rules sent again bring nothing back while it stops.
  expect(parts.put({ version: 3 })).toEqual({ ok: false, refusal: 'run_ended' });
  confirm();
  await vi.advanceTimersByTimeAsync(0);
  expect(parts.answers).toMatchObject([{ type: 'result', body: { version: 2 } }]);
  expect(parts.face.stop).toHaveBeenCalledTimes(1);
});

it('starts a run sent again under the copy signed for it then', async () => {
  const parts = await running();
  // Its start could not be saved after all, so it was let go here.
  parts.facts.length = 0;
  parts.turns.startNotSaved(RUN);
  parts.put({ version: 2, rules: TIGHTER });
  await parts.serve(turnStartOf(RUN));
  expect(parts.liveRules.check(RUN)).toBe(true);
  expect(parts.face.stop).not.toHaveBeenCalled();
});

it('stops the turn when a mark is taken back, though the turn began without it', async () => {
  const parts = await running();
  parts.put({ version: 2, rules: MARKED });
  parts.put({ version: 3 });
  await vi.advanceTimersByTimeAsync(0);
  expect(parts.face.stop).toHaveBeenCalledWith(RUN);
});

it('never acknowledges a change whose stop can’t be confirmed, and tries once', async () => {
  const parts = await running();
  parts.endProcesses.mockResolvedValue(false);
  const unwatch = parts.liveRules.watch();
  parts.putFrame({ version: 2, rules: TIGHTER });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(parts.answers).toMatchObject([{ type: 'error' }]);
  expect(parts.face.stop).toHaveBeenCalledTimes(1);
  expect(parts.taker.status().held).toMatchObject([{ runId: RUN }]);
  expect(parts.holder.current(parts.object)).toBeUndefined();
  // The home's own stop still tries again.
  parts.endProcesses.mockImplementation(async (_roots, endChat) => {
    await endChat();
    return true;
  });
  const stop = parts.serve({ op: 'turn.stop', runId: RUN });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await stop).toMatchObject({ outcome: 'closed' });
  unwatch();
});

it('stops the turn on a signed copy with a field it does not know', async () => {
  const parts = await running();
  const copy = { ...copyOf({ version: 2 }), rules: { ...MARKED, arrives: true } };
  const bytes = encodeRulesCopy(copy as never);
  parts.send({ op: 'rules.put', ...signed(parts.key.privateKey, bytes) });
  expect(parts.answers).toMatchObject([{ type: 'error' }]);
  expect(parts.holder.current(parts.object)).toBeUndefined();
  await vi.advanceTimersByTimeAsync(0);
  expect(parts.face.stop).toHaveBeenCalledWith(RUN);
});

it('stops the turn within a second of its copy’s end', async () => {
  const parts = await running();
  const unwatch = parts.liveRules.watch();
  parts.clock.steady = 59_999;
  await vi.advanceTimersByTimeAsync(1_000);
  expect(parts.face.stop).not.toHaveBeenCalled();
  parts.clock.steady = 60_000;
  await vi.advanceTimersByTimeAsync(1_000);
  expect(parts.face.stop).toHaveBeenCalledWith(RUN);
  unwatch();
});

it('stops the turn on a drop, and on its agent’s lease ending', async () => {
  const dropped = await running();
  dropped.send({ op: 'rules.drop', runId: RUN });
  expect(dropped.answers).toMatchObject([{ type: 'result', body: { runId: RUN } }]);
  const left = await running();
  left.rules.dropAgent(RULES.agentId!);
  await vi.advanceTimersByTimeAsync(0);
  for (const parts of [dropped, left]) expect(parts.face.stop).toHaveBeenCalledWith(RUN);
});

it('leaves a turn its runtime opened refused until its first copy, then holds it to that', async () => {
  const parts = await running();
  parts.turns.report({ kind: 'ended', runId: RUN, ending: 'completed' });
  parts.started(OWN_TURN, 'runtime');
  expect(parts.liveRules.check(OWN_TURN)).toBe(true);
  expect(parts.holder.current(parts.object)).toBeUndefined();

  parts.put({ runId: OWN_TURN, rules: MARKED });
  expect(parts.holder.current(parts.object)).toMatchObject({ marks: { outsider: true } });
  // The object its process reads is the earlier run's, so that one takes the mark.
  expect(parts.raise).toHaveBeenCalledWith(CHAT, RUN, expect.anything());
  expect(parts.face.stop).not.toHaveBeenCalled();

  parts.put({ runId: OWN_TURN, version: 2, rules: TIGHTER });
  await vi.advanceTimersByTimeAsync(0);
  expect(parts.face.stop).toHaveBeenCalledWith(OWN_TURN);
});

it('refuses a turn its runtime opened under a copy its process was not started with', async () => {
  const parts = await running();
  parts.turns.report({ kind: 'ended', runId: RUN, ending: 'completed' });
  parts.started(OWN_TURN, 'runtime');
  parts.put({ runId: OWN_TURN, rules: TIGHTER });
  expect(parts.rules.decides(OWN_TURN)).toBe(true);
  expect(parts.holder.current(parts.object)).toBeUndefined();
});

it.each([
  { when: 'before the next turn started', during: false, raised: [RUN] },
  { when: 'while the next turn runs', during: true, raised: [RUN, OWN_TURN] },
])('raises what an ended turn left running, and a turn beside it, by a read $when', async (at) => {
  const parts = await running();
  parts.turns.report({ kind: 'ended', runId: RUN, ending: 'completed' });
  const marks = new LocalMarks({
    outbox: { marksOwed: () => [], renamesOwed: () => [] },
    chatKeyOf: (chat) => chat,
    turns: parts.turns,
    live: parts.liveRules,
    sendRename: () => undefined,
    chatMarked: () => undefined,
  });
  const read = () =>
    marks.saved({ kind: 'mark_raised', runId: RUN, raised: { mark: 'outsider' } } as never);
  if (!at.during) read();
  parts.put({ runId: OWN_TURN });
  await parts.serve(turnStartOf(OWN_TURN));
  parts.started(OWN_TURN);
  parts.holder.build({ ...SEND, runId: OWN_TURN });
  if (at.during) read();
  expect(parts.raise.mock.calls.map(([, runId]) => runId)).toEqual(at.raised);
});

it('tells a raised mark from any other change', () => {
  const mated: RulesCopyRules = {
    ...RULES,
    tier: 'teammate',
    marks: { outsider: false, teammate: [MATE] },
  };
  expect(onlyRaisesMarks(RULES, MARKED)).toBe(true);
  expect(onlyRaisesMarks(RULES, mated)).toBe(true);
  expect(onlyRaisesMarks(mated, RULES)).toBe(false);
  // What a list holds counts, never its order: each side adds to its own.
  const holds = (...held: string[]) => ({ ...MARKED, tools: { ...MARKED.tools, held } });
  expect(onlyRaisesMarks(holds('a', 'c'), holds('a', 'b', 'c'))).toBe(true);
  expect(onlyRaisesMarks(holds('a', 'c'), holds('a', 'b'))).toBe(false);
  // The tier follows a teammate's mark, and nothing else raises it.
  expect(onlyRaisesMarks(RULES, { ...RULES, tier: 'teammate' })).toBe(false);
  expect(onlyRaisesMarks(RULES, { ...MARKED, unknown: 1 } as never)).toBe(false);
  const outsideText = { ...MARKED.outsideText, unknown: true } as never;
  expect(onlyRaisesMarks(RULES, { ...MARKED, outsideText })).toBe(false);
});

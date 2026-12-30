/**
 * The turn taker (W20 S2): what a start needs, what lets a run go, when an
 * answer is applied, whose copy decides, and what the status says.
 */
import { describe, expect, it } from 'vitest';
import { hashApprovalInput } from '@dorkos/shared/approval-text';
import type { RunFact } from '@dorkos/shared/turn-port';
import { ComputerStatusRunsSchema } from '@dorkos/shared/wire/status';
import { WireRunFactSchema } from '@dorkos/shared/wire/turns';
import { turnStartOf } from '../../../hub-relay/__tests__/wire-turns-parts.js';
import { AGENT, RULES, RUN } from '../../rules-copy/__tests__/rules-fixture.js';
import { CHAT, SEND, RUNTIME, takerParts } from './taker-parts.js';

const OTHER = '01KJXYKJYW4N8QGQ5W4GB6YR02';
const INPUT = '{"command":"ls /tides"}';

/** A run started here whose turn is running. */
async function running(copy: Parameters<ReturnType<typeof takerParts>['put']>[0] = {}) {
  const parts = takerParts();
  parts.put(copy);
  await parts.serve(turnStartOf(RUN));
  parts.started();
  return parts;
}

describe('turn.start', () => {
  it.each([
    ['no copy', () => undefined],
    ['a copy for another chat', (p) => p.put({ sessionId: CHAT.replace('0b4b', '1b4b') })],
    [
      'a copy past its life on the steady clock',
      (p) => {
        p.put();
        p.clock.steady += 60_000;
      },
    ],
    [
      'a copy past its end on the wall clock',
      (p) => {
        p.put();
        p.clock.wall += 60_000;
      },
    ],
  ] as [string, (parts: ReturnType<typeof takerParts>) => void][])(
    'is refused rules_missing with %s, and nothing starts',
    async (_name, arrange) => {
      const parts = takerParts();
      arrange(parts);
      expect(await parts.serve(turnStartOf(RUN))).toEqual({ refused: 'rules_missing' });
      expect(parts.face.start).not.toHaveBeenCalled();
      expect(parts.taker.status().held).toEqual([]);
    }
  );

  it('starts a run once per boot, and lets it go only when the home answers its ended fact', async () => {
    const parts = await running();
    const again = () => parts.serve(turnStartOf(RUN));
    expect(await again()).toEqual({ refused: 'already_held' });
    parts.turns.report({ kind: 'ended', runId: RUN, ending: 'completed' });
    const [started, ended] = parts.facts;
    parts.turns.answered({ kind: 'fact', runId: RUN, body: started });
    parts.turns.answered({ kind: 'record', runId: RUN, body: { kind: 'ended' } });
    expect(parts.taker.status().held).toEqual([{ runId: RUN, rulesVersion: 1 }]);
    parts.turns.answered({ kind: 'fact', runId: RUN, body: ended });
    expect(parts.taker.status().held).toEqual([]);
    // Its copy is still good here: the same start is no second turn.
    expect(await again()).toEqual({ refused: 'already_held' });
    parts.clock.steady += 60_000;
    expect(await again()).toEqual({ refused: 'rules_missing' });
    expect(parts.face.start).toHaveBeenCalledTimes(1);
  });

  it('never forgets whose a run is while it is held, however many came after it', async () => {
    const { turns } = await running();
    for (let later = 0; later < 1_100; later += 1) {
      turns.take({ runId: `later-${later}`, sessionId: 'other-chat' });
      turns.letGo(`later-${later}`);
    }
    expect(turns.agentOf(RUN)).toBe(AGENT);
  });

  it('gives a task’s turn the frame its home built, and keeps the start’s prompt text', async () => {
    const parts = takerParts();
    parts.put();
    const start = turnStartOf(RUN);
    const blocks = { ...start.blocks, taskAppend: 'You are running a schedule.' };
    await parts.serve({ ...start, blocks });
    expect(parts.face.start.mock.calls[0]![0].systemPromptAppend).toBe(
      'Follow the room conventions.\n\nYou are running a schedule.'
    );
    expect(parts.prompts.unmarkedTurnClause()).toBe('carries no outsider mark');
  });

  it('refuses a second run in a chat whose turn goes on', async () => {
    const parts = await running();
    parts.put({ runId: OTHER });
    expect(await parts.serve(turnStartOf(OTHER))).toEqual({ refused: 'chat_busy' });
    expect(parts.face.start).toHaveBeenCalledTimes(1);
  });

  it('holds nothing when the face refuses or fails, so the home may send it again', async () => {
    const parts = takerParts();
    parts.put();
    parts.face.start.mockResolvedValueOnce({ refused: 'invalid_agent_path' });
    expect(await parts.serve(turnStartOf(RUN))).toEqual({ refused: 'invalid_agent_path' });
    parts.face.start.mockRejectedValueOnce(new Error('no room'));
    expect(await parts.ask(turnStartOf(RUN))).toMatchObject({ type: 'error' });
    expect(parts.taker.status().held).toEqual([]);
    expect(await parts.serve(turnStartOf(RUN))).toEqual({ accepted: true });
  });

  it('runs under the copy: its bound joins the start’s, and the object is the copy’s rules', async () => {
    const parts = takerParts();
    const level = { asks: 'always', reach: 'read' } as const;
    const rules = { ...RULES, level, nativeAllow: ['Bash(ls)'], unattended: true };
    parts.put({ rules, version: 4 });
    const start = turnStartOf(RUN);
    start.run.permissionCeiling = 'runtime-default';
    await parts.serve(start);
    const sent = parts.face.start.mock.calls[0]![0];
    expect(sent).toMatchObject({
      permissionCeiling: ['runtime-default', level],
      unattended: true,
    });
    const send = { ...SEND, permissionCeiling: sent.permissionCeiling! };
    expect(parts.holder.build(send)).toMatchObject({
      version: 4,
      runId: RUN,
      agentId: AGENT,
      nativeAllow: ['Bash(ls)'],
      level: sent.permissionCeiling,
      unattended: true,
    });
    expect(() => parts.holder.build({ ...send, permissionCeiling: 'runtime-default' })).toThrow(
      /leaves out a bound/u
    );
    expect(() => parts.holder.build({ ...send, runId: OTHER })).toThrow(/not held here/u);
  });
});

describe('whose copy decides', () => {
  it.each(['steady', 'wall'] as const)(
    'reads the object until the copy ends on the %s clock',
    async (which) => {
      const parts = await running();
      const object = parts.holder.build(SEND);
      expect(parts.holder.current(object)).toMatchObject({ runId: RUN });
      parts.clock[which] += 60_000;
      expect(parts.holder.current(object)).toBeUndefined();
    }
  );

  it('refuses every read once the copy says something else, until the change is fed (S4)', async () => {
    const parts = await running();
    const object = parts.holder.build(SEND);
    parts.put({ version: 2 });
    expect(parts.holder.current(object)).toBeDefined();
    parts.put({ version: 3, rules: { ...RULES, nativeAllow: ['Bash(ls)'] } });
    expect(parts.holder.current(object)).toBeUndefined();
  });

  it('gives a turn the runtime opened nothing until the home signs a copy for its own id', async () => {
    const parts = await running();
    const object = parts.holder.build(SEND);
    parts.turns.report({ kind: 'ended', runId: RUN, ending: 'completed' });
    parts.started(OTHER, 'runtime');
    parts.asks.push({ id: 'ask-1', input: INPUT });
    const answer = {
      op: 'turn.answer',
      runId: OTHER,
      askId: 'ask-1',
      inputDigest: hashApprovalInput(INPUT),
      response: { kind: 'tool', approved: true },
    } as const;
    // The run that launched the process still has a good copy: it does not count.
    expect(parts.rules.hasValidCopy(RUN)).toBe(true);
    expect(parts.holder.current(object)).toBeUndefined();
    expect(await parts.serve(answer)).toEqual({ ok: false });
    expect(parts.face.answer).not.toHaveBeenCalled();
    expect(parts.put({ runId: OTHER })).toMatchObject({ ok: true });
    expect(parts.holder.current(object)).toBeDefined();
    expect(await parts.serve(answer)).toEqual({ ok: true });
  });
});

describe('turn.answer', () => {
  const answer = (over: object = {}) =>
    ({
      op: 'turn.answer',
      runId: RUN,
      askId: 'ask-1',
      inputDigest: hashApprovalInput(INPUT),
      response: { kind: 'tool', approved: true },
      ...over,
    }) as const;
  async function asking() {
    const parts = await running();
    parts.asks.push({ id: 'ask-1', input: INPUT });
    return parts;
  }

  it('is applied once, and the ask leaves the status', async () => {
    const parts = await asking();
    expect(parts.taker.status().asks).toEqual([{ runId: RUN, askId: 'ask-1' }]);
    expect(await Promise.all([parts.serve(answer()), parts.serve(answer())])).toEqual([
      { ok: true },
      { ok: false },
    ]);
    expect(parts.face.answer.mock.calls).toEqual([
      [RUN, 'ask-1', { kind: 'tool', approved: true }],
    ]);
    expect(parts.taker.status().asks).toEqual([]);
  });

  it.each([
    ['another run', { runId: OTHER }],
    ['an unknown ask', { askId: 'ask-2' }],
    ['another input', { inputDigest: hashApprovalInput('{"command":"rm -r /tides"}') }],
  ])('is refused for %s, and the runtime never gets it', async (_name, over) => {
    const parts = await asking();
    expect(await parts.serve(answer(over))).toEqual({ ok: false });
    expect(parts.face.answer).not.toHaveBeenCalled();
    // Nothing was spent by the wrong one.
    expect(await parts.serve(answer())).toEqual({ ok: true });
  });

  it.each(['steady', 'wall'] as const)(
    'is refused once the run’s copy has ended on the %s clock, and the runtime never gets it',
    async (which) => {
      const parts = await asking();
      parts.clock[which] += 60_000;
      expect(await parts.serve(answer())).toEqual({ ok: false });
      expect(parts.face.answer).not.toHaveBeenCalled();
    }
  );
});

describe('an answer the runtime could not be given', () => {
  it('leaves the ask open, and the home’s next send of it is applied', async () => {
    const parts = await running();
    parts.asks.push({ id: 'ask-1', input: INPUT });
    const answer = {
      op: 'turn.answer',
      runId: RUN,
      askId: 'ask-1',
      inputDigest: hashApprovalInput(INPUT),
      response: { kind: 'tool', approved: true },
    } as const;
    parts.face.answer.mockRejectedValueOnce(new Error('no runtime'));
    expect(await parts.ask(answer)).toMatchObject({ type: 'error' });
    expect(parts.taker.status().asks).toEqual([{ runId: RUN, askId: 'ask-1' }]);
    expect(await parts.serve(answer)).toEqual({ ok: true });
    expect(parts.taker.status().asks).toEqual([]);
  });
});

describe('sessions.end and the status', () => {
  it('ends the asked chats at the runtime and names only those that ended', async () => {
    const parts = await running();
    const gone = CHAT.replace('0b4b', '1b4b');
    expect(await parts.serve({ op: 'sessions.end', sessionIds: [gone, CHAT] })).toEqual({
      ended: [CHAT],
    });
    expect(parts.live.size).toBe(0);
  });

  it('names a chat while its process is up, and tells the reporter at once of each change', async () => {
    const parts = takerParts();
    let told = 0;
    parts.turns.onChange(() => (told += 1));
    parts.put();
    await parts.serve(turnStartOf(RUN));
    expect(told).toBe(1);
    parts.started();
    const status = parts.taker.status();
    expect(status.chats).toEqual([{ sessionId: CHAT, runtimeType: RUNTIME, cwd: '/tides' }]);
    expect(ComputerStatusRunsSchema.shape.chats.safeParse(status.chats).success).toBe(true);
    parts.turns.report({ kind: 'ended', runId: RUN, ending: 'completed' });
    expect(told).toBe(3);
    parts.turns.answered({ kind: 'fact', runId: RUN, body: parts.facts.at(-1) });
    expect(parts.taker.status().chats).toHaveLength(1);
    parts.live.clear();
    expect(parts.taker.status().chats).toEqual([]);
  });
});

describe('a turn that ends while nothing can be saved', () => {
  const delivered = { kind: 'delivered', runId: RUN } as const;
  const ended = { kind: 'ended', runId: RUN, ending: 'completed' } as const;

  it('is written in order once there is room, once, and its chat is free again', async () => {
    const parts = await running();
    const before = parts.facts.length;
    parts.disk.full = true;
    expect(() => parts.turns.report(delivered)).toThrow(/full/u);
    expect(() => parts.turns.report(ended)).toThrow(/full/u);
    expect(parts.taker.status().held).toMatchObject([{ runId: RUN }]);
    parts.disk.full = false;
    parts.taker.status();
    parts.taker.status();
    expect(parts.facts.slice(before)).toEqual([delivered, ended]);
    parts.turns.answered({ kind: 'fact', runId: RUN, body: ended });
    expect(parts.taker.status().held).toEqual([]);
    expect(parts.turns.goingOnIn(CHAT)).toBeUndefined();
  });

  it('is written before an ended that could be saved', async () => {
    const parts = await running();
    const before = parts.facts.length;
    parts.disk.full = true;
    expect(() => parts.turns.report(delivered)).toThrow(/full/u);
    parts.disk.full = false;
    parts.turns.report(ended);
    expect(parts.facts.slice(before)).toEqual([delivered, ended]);
  });

  it.each(['refused', 'undone'])(
    'tells the home first that a turn its runtime opened started, when that write was %s',
    async (how) => {
      const parts = takerParts();
      const own = { ...ended, runId: OTHER };
      parts.disk.full = how === 'refused';
      if (how === 'refused') expect(() => parts.started(OTHER, 'runtime')).toThrow(/full/u);
      else parts.started(OTHER, 'runtime');
      parts.facts.length = 0;
      parts.disk.full = false;
      parts.turns.report(own);
      parts.taker.status();
      expect(parts.facts).toMatchObject([{ kind: 'started', runId: OTHER }, own]);
      // The home answered both: nothing is left to say.
      for (const body of parts.facts.splice(0))
        parts.turns.answered({ kind: 'fact', runId: OTHER, body });
      parts.taker.status();
      expect(parts.facts).toEqual([]);
    }
  );

  it.each([false, true])(
    'keeps what it used, though its run was let go first: %s',
    async (letGo) => {
      const parts = await running();
      const usage = { kind: 'usage', runId: RUN, runtime: 'codex', durationMs: 5 } as RunFact;
      parts.turns.report(ended);
      const before = parts.facts.length;
      parts.disk.full = true;
      expect(() => parts.turns.report(usage)).toThrow(/full/u);
      if (letGo) parts.turns.answered({ kind: 'fact', runId: RUN, body: ended });
      parts.disk.full = false;
      parts.taker.status();
      parts.taker.status();
      expect(parts.facts.slice(before)).toEqual([usage]);
    }
  );

  it.each(['started', 'ended'] as const)(
    'frees its chat, and is counted as lost, when its %s can never be sent',
    async (kind) => {
      const parts = takerParts();
      parts.disk.unsendable = kind;
      if (kind === 'started') expect(() => parts.started(OTHER, 'runtime')).toThrow(/never/u);
      else parts.started(OTHER, 'runtime');
      expect(parts.taker.status().held).toHaveLength(1);
      if (kind === 'started') expect(() => parts.turns.startedFirst(OTHER)).toThrow(/never/u);
      expect(parts.lost).not.toHaveBeenCalled();
      expect(() => parts.turns.report({ ...ended, runId: OTHER })).toThrow(/never/u);
      expect(parts.lost).toHaveBeenCalledTimes(1);
      expect(parts.taker.status().held).toEqual([]);
      expect(parts.turns.goingOnIn(CHAT)).toBeUndefined();
    }
  );

  it('is written again when the commit of its ended fact failed', async () => {
    const parts = await running();
    parts.turns.report(ended);
    parts.facts.pop();
    parts.taker.status();
    expect(parts.facts.at(-1)).toEqual(ended);
  });
});

describe('the ended fact', () => {
  const neverRan = { kind: 'ended', runId: RUN, ending: 'refused', refusal: 'x' } as const;

  it.each([false, true])(
    'closes a run whose start was saved after all (the home answered it: %s)',
    async (answered) => {
      const { turns, feed, facts } = await running();
      if (answered) turns.answered({ kind: 'fact', runId: RUN, body: facts.pop() });
      feed.cancel(RUN, 'start_not_saved');
      turns.report(neverRan);
      expect(facts.at(-1)).toEqual(neverRan);
    }
  );

  it('says nothing of a run whose start was not saved, and lets it go', async () => {
    const { turns, feed, facts } = await running();
    // The commit failed: the outbox holds nothing.
    facts.length = 0;
    feed.cancel(RUN, 'start_not_saved');
    turns.report(neverRan);
    expect(facts).toEqual([]);
    expect(turns.tookThisBoot(RUN)).toBe(false);
  });

  it.each([
    [{ ending: 'stopped' }, 'completed', { ending: 'stopped', interrupted: true }],
    [
      { ending: 'completed', limitSince: '2999-01-01T00:00:00.000Z' },
      'failed',
      { ending: 'limited' },
    ],
    [{ ending: 'completed' }, 'refused', { ending: 'refused' }],
  ] as const)('says how the turn ended: %o, settled %s', async (observed, settled, sent) => {
    const parts = await running();
    parts.feed.turnEnded(CHAT, observed);
    parts.turns.report({ kind: 'ended', runId: RUN, ending: settled });
    parts.turns.report({ kind: 'ended', runId: RUN, ending: 'failed' });
    const ended = parts.facts.filter((fact) => fact.kind === 'ended');
    expect(ended).toEqual([{ kind: 'ended', runId: RUN, ...sent }]);
    expect(WireRunFactSchema.safeParse(ended[0]).success).toBe(true);
  });
});

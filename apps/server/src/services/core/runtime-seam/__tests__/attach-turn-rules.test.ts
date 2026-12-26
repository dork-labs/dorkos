/**
 * The registration seam holds a turn's rules object or refuses the turn (spec
 * `computer-side-starts-alone` §5.2, Security's conditions C2, C3 and Q1): with nothing wired,
 * no run record, or a build that throws, the runtime is never asked to start; otherwise the
 * object is held on the stream's first read and every event passes through its hold. Both turn
 * entries, a message and a command intent, are wrapped.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { DEFAULT_CWD } from '../../../../lib/resolve-root.js';
import { attachTurnRules, setTurnRulesAttach, type TurnRulesAttach } from '../attach-turn-rules.js';
import { wireTurnRules } from '../../../../startup/runtimes/turn-rules-wiring.js';

type TurnRulesRequest = Parameters<TurnRulesAttach>[0];

/** The runtime methods that start a turn; the seam wraps each by name. */
const TURN_ENTRIES = ['sendMessage', 'executeCommandIntent'] as const;

/** What a refused turn throws. */
const REFUSED = { name: 'TurnRulesRefusedError', code: 'turn_rules_refused' };

const EVENT = { type: 'done', data: {} } as unknown as StreamEvent;

/** A runtime that counts how often it was asked to start, and yields one event per turn. */
function fakeRuntime(fail = false) {
  const starts: string[] = [];
  const runtime = {
    async *sendMessage(): AsyncGenerator<StreamEvent> {
      starts.push('sendMessage');
      yield EVENT;
      if (fail) throw new Error('turn failed');
    },
    async *executeCommandIntent(): AsyncGenerator<StreamEvent> {
      starts.push('executeCommandIntent');
      yield EVENT;
    },
  } as unknown as AgentRuntime;
  return { runtime, starts };
}

/** Wire an attach that records what it was asked to hold, seen and ended. */
function record() {
  const held: TurnRulesRequest[] = [];
  const seen: StreamEvent[] = [];
  const ended: string[] = [];
  setTurnRulesAttach((request) => {
    held.push(request);
    return { observe: (event) => seen.push(event), ended: () => ended.push(request.runId) };
  });
  return { held, seen, ended };
}

async function drain(events: AsyncGenerator<StreamEvent>): Promise<void> {
  for await (const _ of events) void _;
}

// The refusal itself is under test: start each case with nothing wired, then put back the
// wiring every server test starts with.
beforeEach(() => setTurnRulesAttach(null));
afterEach(() => wireTurnRules());

describe('a turn with no rules object is refused before the runtime starts (C2, Q1)', () => {
  it.each(TURN_ENTRIES)('%s: nothing wired', async (entry) => {
    const { runtime, starts } = fakeRuntime();
    const events =
      entry === 'sendMessage'
        ? attachTurnRules(runtime).sendMessage('chat-a', 'hi', { runId: 'run-1' })
        : attachTurnRules(runtime).executeCommandIntent('chat-a', 'compact', { runId: 'run-1' });
    await expect(drain(events)).rejects.toMatchObject(REFUSED);
    expect(starts).toEqual([]);
  });

  it.each(TURN_ENTRIES)('%s: no run record', async (entry) => {
    const { held } = record();
    const { runtime, starts } = fakeRuntime();
    const events =
      entry === 'sendMessage'
        ? attachTurnRules(runtime).sendMessage('chat-a', 'hi')
        : attachTurnRules(runtime).executeCommandIntent('chat-a', 'compact');
    await expect(drain(events)).rejects.toMatchObject({ why: 'no run record' });
    expect(starts).toEqual([]);
    expect(held).toEqual([]);
  });

  it('the build throws', async () => {
    setTurnRulesAttach(() => {
      throw new Error('space side unreachable');
    });
    const { runtime, starts } = fakeRuntime();
    const events = attachTurnRules(runtime).sendMessage('chat-a', 'hi', { runId: 'run-1' });
    await expect(drain(events)).rejects.toMatchObject({ why: 'build failed' });
    expect(starts).toEqual([]);
  });
});

describe('a turn with a run record holds its object', () => {
  it('on the first read, not at the call, and passes every event through its hold', async () => {
    const { held, seen, ended } = record();
    const { runtime, starts } = fakeRuntime();
    const events = attachTurnRules(runtime).sendMessage('chat-a', 'hi', {
      runId: 'run-1',
      unattended: true,
    });
    expect(held).toEqual([]);
    await drain(events);
    expect(held).toEqual([
      {
        computerId: 'local',
        runId: 'run-1',
        sessionId: 'chat-a',
        cwd: DEFAULT_CWD,
        unattended: true,
      },
    ]);
    expect(starts).toEqual(['sendMessage']);
    expect(seen).toEqual([EVENT]);
    expect(ended).toEqual(['run-1']);
  });

  it('tells the hold the stream ended on a finished, a failed and an abandoned stream', async () => {
    const { ended } = record();
    await drain(attachTurnRules(fakeRuntime().runtime).sendMessage('c', 'hi', { runId: 'r1' }));
    await expect(
      drain(attachTurnRules(fakeRuntime(true).runtime).sendMessage('c', 'hi', { runId: 'r2' }))
    ).rejects.toThrow('turn failed');
    const abandoned = attachTurnRules(fakeRuntime().runtime).sendMessage('c', 'hi', {
      runId: 'r3',
    });
    await abandoned.next();
    await abandoned.return(undefined);
    expect(ended).toEqual(['r1', 'r2', 'r3']);
  });

  it('a command intent holds its run’s object too', async () => {
    const { held } = record();
    const { runtime, starts } = fakeRuntime();
    await drain(
      attachTurnRules(runtime).executeCommandIntent('chat-a', 'compact', { runId: 'run-9' })
    );
    expect(held.map((request) => request.runId)).toEqual(['run-9']);
    expect(starts).toEqual(['executeCommandIntent']);
  });
});

describe('census: every runtime method that starts a turn is wrapped (C3)', () => {
  // `deliverIntoTurn` is not one: a steer joins a turn already holding its object, and a stage
  // "reaches the transcript without provoking any turn at all" (`DeliverMode`). A process a stage
  // warms calls no tool until a send starts its turn, and a call before that finds no object
  // and is refused. `onRuntimeTurn` is the runtime starting a turn itself; its projection
  // (`session/runtime-turns/runtime-turn.ts`) keeps the launching run's object held instead.
  it('the seam wraps exactly the turn-starting methods the runtime contract declares', () => {
    const contract = fs.readFileSync(
      path.resolve(__dirname, '../../../../../../../packages/shared/src/agent-runtime.ts'),
      'utf8'
    );
    const body = contract.slice(contract.indexOf('export interface AgentRuntime'));
    const generators = [
      ...body.matchAll(/^ {2}(\w+)\??\([^)]*\)[^;{]*AsyncGenerator<StreamEvent>/gm),
    ]
      .map((match) => match[1])
      .sort();
    expect(generators).toEqual([...TURN_ENTRIES].sort());
  });
});

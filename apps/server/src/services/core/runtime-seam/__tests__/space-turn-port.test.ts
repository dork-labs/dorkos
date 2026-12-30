/**
 * The space side's half of a turn (spec `computer-side-starts-alone` §5.2, C23b part 4): nothing
 * filled in refuses every turn before the runtime is asked, a boot with a gap in it does not go
 * on, and the registration seam's decorators keep their order.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { setAiMetadataBridge } from '../../../telemetry/ai-metadata.js';
import { wireSpaceTurns } from '../../../../startup/runtimes/space-turn-wiring.js';
import { decorateRuntime } from '../decorate-runtime.js';
import {
  requireSpaceTurns,
  setSpaceTurns,
  spaceTurns,
  type SpaceTurns,
} from '@dorkos/shared/space-turn-port';

const REFUSED = { code: 'turn_rules_refused', why: 'space turns not wired' };
const SESSIONS = { storedPermissionModeOf: () => null };

/** A runtime that notes what it was asked to run. */
function fakeRuntime() {
  const asked: string[] = [];
  const runtime = {
    type: 'probe',
    getCapabilities: () => ({ type: 'probe', permissionModes: { values: [] } }),
    async *sendMessage(): AsyncGenerator<StreamEvent> {
      asked.push('sendMessage');
      yield { type: 'done', data: {} } as StreamEvent;
    },
    async *executeCommandIntent(): AsyncGenerator<StreamEvent> {
      asked.push('executeCommandIntent');
      yield { type: 'done', data: {} } as StreamEvent;
    },
    async deliverIntoTurn() {
      asked.push('deliverIntoTurn');
      return { delivered: true };
    },
  } as unknown as AgentRuntime;
  return { runtime, asked };
}

const drain = async (events: AsyncGenerator<StreamEvent>) => {
  for await (const _ of events) void _;
};

/** Every way words reach a runtime, asked of `runtime`. */
const ways = (runtime: AgentRuntime, runId: string) => [
  () => drain(runtime.sendMessage('chat-a', 'hi', { runId })),
  () => drain(runtime.executeCommandIntent('chat-a', 'compact', { runId })),
];

afterEach(() => wireSpaceTurns());

describe('with nothing filled in', () => {
  it('a runtime registered then refuses every send, and is never asked', async () => {
    setSpaceTurns(null);
    const { runtime, asked } = fakeRuntime();
    const registered = decorateRuntime(runtime, SESSIONS);
    // Filling it afterwards does not open a runtime that registered without it.
    wireSpaceTurns();
    for (const send of ways(registered, 'run-1'))
      await expect(send()).rejects.toMatchObject(REFUSED);
    const steer = registered.deliverIntoTurn!('chat-a', 'more', { mode: 'steer' } as never);
    await expect(steer).rejects.toMatchObject(REFUSED);
    expect(asked).toEqual([]);
  });

  it('a runtime registered before the port was taken away refuses every send too', async () => {
    const { runtime, asked } = fakeRuntime();
    const registered = decorateRuntime(runtime, SESSIONS);
    await ways(registered, 'run-2')[0]!();
    expect(asked).toEqual(['sendMessage']);
    setSpaceTurns(null);
    for (const send of ways(registered, 'run-3'))
      await expect(send()).rejects.toMatchObject(REFUSED);
    expect(asked).toEqual(['sendMessage']);
  });

  it('each decorator refuses on its own', async () => {
    setSpaceTurns(null);
    const { runtime, asked } = fakeRuntime();
    const space = spaceTurns();
    for (const wrapped of [
      space.recordLevels(runtime, () => null),
      space.boundToAgentLevel(runtime, { storedModeOf: () => null }),
      space.meterTeammates(runtime),
    ])
      for (const send of ways(wrapped, 'run-4'))
        await expect(send()).rejects.toMatchObject(REFUSED);
    expect(asked).toEqual([]);
  });

  it('every other answer is the strictest there is', async () => {
    setSpaceTurns(null);
    const space = spaceTurns();
    expect(space.lastTurnLevel('chat-a')).toBeUndefined();
    expect(space.chatRunsAtFull('chat-a')).toBe(false);
    expect(() => space.noteTurnWords('chat-a', false)).toThrow();
    expect(space.ceilingForCarryOn('chat-a')).toEqual({ permissionCeiling: 'runtime-default' });
    expect(space.ceilingForAutomaticMove('chat-a')).toBe('runtime-default');
    const asked = { asks: 'never', reach: 'edit' } as const;
    expect(space.ceilingForAutomaticMove('chat-a', asked)).toEqual([asked, 'runtime-default']);
    expect(() => space.movedChatRecord('chat-a')).toThrow();
    expect(() => space.carryAccountMoveMarks('chat-a', 'chat-b')).toThrow();
    expect(await space.compactionBlocked('/agents/ann')).toBe(true);
    await expect(space.executionDefaults('/agents/ann')).rejects.toThrow();
    expect(await space.inheritsLevel('/agents/ann')).toBe(false);
    const source = { kind: 'web', tool: 'fetch' } as never;
    expect(() => space.markOutsideText('chat-a', undefined, source)).toThrow();
    // A tool a runtime asks about itself is refused, and the canvas takes and tells nothing.
    expect(space.preGateRefusal('rooms.post', {}, {})).toMatch(/did not run/u);
    const command = { action: 'open_file', sourcePath: 'notes.md' } as never;
    const write = { sessionId: 'chat-a', cwd: undefined, command };
    expect(space.canvas.write(write)).toMatchObject({ applied: false });
    expect(() => space.canvas.documentOf('chat-a', 'doc-1')).toThrow();
    // "No dev links" would read as "none to protect", so it cannot be the answer.
    await expect(space.devLinks('/data')).rejects.toThrow();
    const notice = { agentId: 'a', agentName: 'Ann', hash: 'h' };
    expect(() => space.tellFolderRulesTooLong(notice)).toThrow();
  });

  it('a boot does not go on, and says what is missing', () => {
    setSpaceTurns(null);
    expect(() => requireSpaceTurns()).toThrow(/cannot start.*recordLevels/u);
    const { withinRules: _gone, ...most } = { ...allOf(wireSpaceTurns) };
    setSpaceTurns(most as SpaceTurns);
    expect(() => requireSpaceTurns()).toThrow(/\(withinRules\)/u);
    // An answer that is there and no function would fail its first turn: it counts as missing.
    const whole = { ...allOf(wireSpaceTurns) };
    const { note, forget } = whole.ownersCleanSend;
    const halves: [unknown, RegExp][] = [
      [{ ...whole, lastTurnLevel: null }, /\(lastTurnLevel\)/u],
      [{ ...whole, noteTurnWords: {} }, /\(noteTurnWords\)/u],
      [{ ...whole, ownersCleanSend: { note } }, /\(ownersCleanSend\.forget\)/u],
      [{ ...whole, ownersCleanSend: { note: true, forget } }, /\(ownersCleanSend\.note\)/u],
      [
        { ...whole, ownersCleanSend: undefined },
        /\(ownersCleanSend\.note, ownersCleanSend\.forget\)/u,
      ],
    ];
    for (const [half, named] of halves) {
      setSpaceTurns(half as SpaceTurns);
      expect(() => requireSpaceTurns()).toThrow(named);
    }
    wireSpaceTurns();
    expect(() => requireSpaceTurns()).not.toThrow();
  });
});

/** The answers a wiring fills in. */
function allOf(wire: () => void): SpaceTurns {
  wire();
  return spaceTurns();
}

describe('the registration seam’s order', () => {
  it('keeps every decorator where it is, outermost first', () => {
    // Tracing wraps only while something listens for it.
    setAiMetadataBridge(() => undefined);
    // Every decorator reads a member through to the one inside it, so the stack at the innermost
    // read names each wrapper's own file, innermost first.
    let files: string[] = [];
    const inner = new Proxy(fakeRuntime().runtime, {
      get(target, prop, receiver) {
        if (prop === 'getSupportedModels') {
          const limit = Error.stackTraceLimit;
          Error.stackTraceLimit = 200;
          files = (new Error().stack ?? '')
            .split('\n')
            .filter((line) => /(\[as get\]|Object\.get) /u.test(line))
            .map((line) => /([\w-]+)\.ts/u.exec(line)?.[1] ?? '?');
          Error.stackTraceLimit = limit;
          return () => [];
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    try {
      void decorateRuntime(inner, SESSIONS).getSupportedModels;
    } finally {
      setAiMetadataBridge(null);
    }
    expect(files.slice(1).reverse()).toEqual([
      'hold-paused-turns',
      'hold-during-turn',
      'record-tool-use',
      'runtime-signin-watch',
      'trace-runtime',
      'carry-on-ceiling',
      'teammate-turn-cost',
      'agent-level-bound',
      // The turn-level record, wrapped in the marks it applies.
      'turn-start-marks',
      'held-chat-mark',
      'turn-marks',
      'turn-levels',
      'attach-turn-rules',
      'active-turn-starter',
      'report-empty-turns',
      'wait-for-turn-tools',
    ]);
  });
});

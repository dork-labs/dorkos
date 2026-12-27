/**
 * Every runtime reads a turn's chosen mode from its rules object, and refuses the call when none
 * matches (spec `computer-side-starts-alone` §5.2, Security's conditions C1, C2 and Q1). There is
 * no old-bounds fallback: `fallback-census.test.ts` keeps it gone.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { chosenModeWithinCarriedBound, ownLevelBounds } from '@dorkos/shared/turn-rules';
import { chosenModeOfTurn, setTurnRulesReader } from '../turn-chosen-mode.js';
import {
  buildTurnRules,
  TURN_RULES_LEASE_MS,
} from '../../../../core/turn-power/turn-rules/builder.js';
import {
  holdTurnRulesForRun,
  resetTurnRules,
  turnRulesOf,
} from '../../../../session/turn-port/turn-rules/holder.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../claude-code/runtime-constants.js';
import {
  chosenFullAutonomy,
  clampClaudeMode,
  gatePermissionMode,
} from '../../../claude-code/turn-permission.js';
import { readClaudeToolTurn } from '../../../claude-code/tool-turn/live-tool-turn.js';
import { carryCeiling } from '../../../claude-code/warm-ceiling.js';
import { CODEX_CAPABILITIES } from '../../../codex/runtime-constants.js';
import { CodexSessionRegistry } from '../../../codex/session-registry.js';
import { prepareCodexTurnSettings } from '../../../codex/tool-turn/prepared-turn-settings.js';
import { DOE_CAPABILITIES } from '../../../doe/runtime-constants.js';
import { OPENCODE_CAPABILITIES } from '../../../opencode/runtime-constants.js';
import { OpenCodeToolTurnContext } from '../../../opencode/tool-turn/context.js';

const EDIT = { asks: 'when-risky', reach: 'edit' } as const;
const ceilings: (TurnPermissionCeiling | undefined)[] = [
  undefined,
  'runtime-default',
  { asks: 'always', reach: 'read' },
  EDIT,
  { asks: 'never', reach: 'everything', outsider: true },
];

/** Hold a rules object for `chat-a` at `ceiling`, as the registration seam does. */
const hold = (ceiling: TurnPermissionCeiling | undefined, runId = 'run-a') =>
  holdTurnRulesForRun(
    buildTurnRules({
      computerId: 'computer-a',
      runId,
      sessionId: 'chat-a',
      chatIds: ['chat-a'],
      ...(ceiling !== undefined ? { permissionCeiling: ceiling } : {}),
    }),
    TURN_RULES_LEASE_MS
  );

/** The mode within the own bounds of each ceiling in turn: what the object must answer. */
const ownAnswer = (
  modes: Parameters<typeof chosenModeWithinCarriedBound>[0],
  mode: string | undefined,
  ...bounds: (TurnPermissionCeiling | undefined)[]
) => bounds.reduce((m, c) => chosenModeWithinCarriedBound(modes, m, c), mode);

afterEach(() => resetTurnRules());

describe("a runtime's chosen mode reads the rules object, or refuses", () => {
  it('Doe: the object gives the own-bounds answer; no object, or another id, refuses', () => {
    const modes = DOE_CAPABILITIES.permissionModes;
    for (const ceiling of ceilings) {
      for (const mode of [...modes.values.map((entry) => entry.id), undefined]) {
        const turn = { sessionId: 'chat-a', runId: 'run-a', ceiling };
        expect(chosenModeOfTurn(modes, mode, turn)).toBeUndefined();
        hold(ceiling);
        expect(chosenModeOfTurn(modes, mode, turn)).toEqual({
          chosenMode: ownAnswer(modes, mode, ceiling),
        });
        expect(chosenModeOfTurn(modes, mode, { ...turn, sessionId: 'chat-b' })).toBeUndefined();
        resetTurnRules();
      }
    }
  });

  it('OpenCode: the turn context reads the object, and gives no facts without one', () => {
    const modes = OPENCODE_CAPABILITIES.permissionModes;
    for (const ceiling of ceilings) {
      for (const mode of modes.values.map((entry) => entry.id)) {
        const context = (sessionId?: string) => {
          const turn = new OpenCodeToolTurnContext(
            () => true,
            () => mode,
            { runId: 'run-a', ...(ceiling === undefined ? {} : { permissionCeiling: ceiling }) },
            new AbortController().signal,
            sessionId
          );
          turn.attach(() => undefined);
          return turn.read();
        };
        expect(context('chat-a')).toBeUndefined();
        hold(ceiling);
        expect(context('chat-a')?.chosenMode).toBe(ownAnswer(modes, mode, ceiling));
        expect(context()).toBeUndefined();
        resetTurnRules();
      }
    }
  });

  it('Codex: the prepared turn reads the object, and holds no answer without one', async () => {
    const modes = CODEX_CAPABILITIES.permissionModes;
    for (const ceiling of ceilings) {
      for (const mode of modes.values.map((entry) => entry.id)) {
        const prepared = async () =>
          (
            await prepareCodexTurnSettings(new CodexSessionRegistry(), undefined, modes, 'chat-a', {
              runId: 'run-a',
              permissionMode: mode,
              ...(ceiling !== undefined ? { permissionCeiling: ceiling } : {}),
            })
          ).chosen;
        expect(await prepared()).toBeUndefined();
        hold(ceiling);
        expect(await prepared()).toEqual({ chosenMode: ownAnswer(modes, mode, ceiling) });
        resetTurnRules();
      }
    }
  });

  it('Claude Code: chosen mode and Full read the object; without one, no facts, never Full', () => {
    const modes = CLAUDE_CODE_CAPABILITIES.permissionModes;
    const oldFull = (mode: string, ...bounds: (TurnPermissionCeiling | undefined)[]) =>
      mode === 'bypassPermissions' &&
      bounds.every((c) => {
        const own = ownLevelBounds(c);
        return own === undefined || clampClaudeMode(mode, own) === 'bypassPermissions';
      });
    for (const ceiling of ceilings) {
      for (const background of [undefined, { asks: 'always', reach: 'read' } as const]) {
        for (const mode of modes.values.map((entry) => entry.id)) {
          const session = {
            permissionMode: mode,
            turnPermissionCeiling: ceiling,
            backgroundPermissionCeiling: background,
            turnRunId: 'run-a',
            eventQueue: [],
          };
          const read = (sessionId?: string) => ({
            chosen: readClaudeToolTurn(
              session as never,
              { permissionMode: mode, sdkPermissionMode: mode },
              new AbortController().signal,
              () => true,
              sessionId
            )?.chosenMode,
            full: chosenFullAutonomy(session, sessionId),
          });
          expect(read('chat-a')).toEqual({ chosen: undefined, full: false });
          hold(ceiling);
          expect(read('chat-a')).toEqual({
            chosen: ownAnswer(modes, mode, ceiling, background),
            full: oldFull(mode, ceiling, background),
          });
          expect(read()).toEqual({ chosen: undefined, full: false });
          resetTurnRules();
        }
      }
    }
  });
});

describe('a held object answers only for its own chat, run, bound and time (C2)', () => {
  const modes = OPENCODE_CAPABILITIES.permissionModes;
  const turn = { sessionId: 'chat-a', runId: 'run-a', ceiling: EDIT };
  const answers = (
    t: { sessionId: string; runId?: string; ceiling: TurnPermissionCeiling | undefined },
    now?: number
  ) => chosenModeOfTurn(modes, 'bypassPermissions', t, now) !== undefined;

  it('refuses an object past its notAfter, in the reader and in the holder', () => {
    hold(EDIT);
    const { notAfter } = turnRulesOf('chat-a', 'run-a')!;
    expect(answers(turn, notAfter - 1)).toBe(true);
    expect(answers(turn, notAfter)).toBe(false);
    expect(turnRulesOf('chat-a', 'run-a', notAfter)).toBeUndefined();
    expect(turnRulesOf('chat-a', 'run-a', notAfter - 1)).toBeUndefined();
  });

  it('refuses at another run, another bound, or with no run id', () => {
    hold(EDIT);
    expect(answers(turn)).toBe(true);
    expect(answers({ ...turn, runId: 'run-b' })).toBe(false);
    expect(answers({ ...turn, ceiling: undefined })).toBe(false);
    expect(answers({ sessionId: 'chat-a', ceiling: EDIT })).toBe(false);
  });

  it('answers a turn held to more bounds than the object names, never to fewer', () => {
    const read = { asks: 'always', reach: 'read' } as const;
    hold(EDIT);
    expect(answers({ ...turn, ceiling: [read, EDIT] })).toBe(true);
    expect(answers({ ...turn, ceiling: read })).toBe(false);
    expect(answers({ ...turn, ceiling: [] })).toBe(false);
    resetTurnRules();
    hold([read, EDIT]);
    expect(answers({ ...turn, ceiling: [EDIT, read] })).toBe(true);
    expect(answers(turn)).toBe(false);
  });

  it('refuses an object a reader returns for another chat or run', () => {
    hold(EDIT);
    setTurnRulesReader(() => turnRulesOf('chat-a', 'run-a'));
    expect(answers({ ...turn, sessionId: 'chat-b' })).toBe(false);
    expect(answers({ ...turn, runId: 'run-b' })).toBe(false);
    setTurnRulesReader(turnRulesOf);
  });

  it('with no reader wired, every read refuses', () => {
    hold(EDIT);
    setTurnRulesReader(null);
    expect(answers(turn)).toBe(false);
    setTurnRulesReader(turnRulesOf);
  });
});

describe('background work keeps the bound of the turn that started it (C1)', () => {
  it("a stranger's helper, still running into the owner's Full turn, is still clamped", () => {
    const agentAsk = { asks: 'always', reach: 'read' } as const;
    // A stranger's turn, at the agent's Ask level and a stranger's hold, starts a helper.
    const strangerCeiling: TurnPermissionCeiling = [agentAsk, 'runtime-default'];
    const session: {
      permissionMode: string;
      turnPermissionCeiling?: TurnPermissionCeiling;
      backgroundPermissionCeiling?: TurnPermissionCeiling;
      turnRunId: string;
      eventQueue: unknown[];
    } = {
      permissionMode: 'bypassPermissions',
      turnPermissionCeiling: strangerCeiling,
      turnRunId: 'run-stranger',
      eventQueue: [],
    };
    // The stranger's turn is dispatched on a fresh process, and starts its helper.
    session.backgroundPermissionCeiling = carryCeiling(session, {
      quietness: () => ({ quiet: true }),
    });
    // The owner's Full turn begins on the same warm process while the helper still works.
    session.turnPermissionCeiling = undefined;
    session.backgroundPermissionCeiling = carryCeiling(session, {
      quietness: () => ({ quiet: false }),
    });
    session.turnRunId = 'run-owner';
    hold(undefined, 'run-owner');
    expect(session.backgroundPermissionCeiling).toEqual(strangerCeiling);

    // The helper's tool call: the owner's object answers for the owner's turn, but the bound the
    // helper carries still holds the gate, the running mode and the chosen mode.
    const clamped = clampClaudeMode('bypassPermissions', strangerCeiling);
    expect(clamped).not.toBe('bypassPermissions');
    expect(gatePermissionMode(session)).toBe(clamped);
    const facts = readClaudeToolTurn(
      session as never,
      { permissionMode: 'bypassPermissions', sdkPermissionMode: 'bypassPermissions' },
      new AbortController().signal,
      () => true,
      'chat-a'
    )!;
    expect(facts.effectiveMode).toBe(clamped);
    expect(facts.chosenMode).toBe(clampClaudeMode('bypassPermissions', agentAsk));
    expect(facts.chosenMode).not.toBe('bypassPermissions');
    expect(chosenFullAutonomy(session, 'chat-a')).toBe(false);
  });
});

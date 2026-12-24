import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { chosenModeOfTurn, setTurnRulesReader } from '../turn-chosen-mode.js';
import {
  buildTurnRules,
  TURN_RULES_LEASE_MS,
} from '../../../../core/turn-power/turn-rules/builder.js';
import {
  chosenModeWithinOwnBounds,
  ownLevelBounds,
} from '../../../../core/turn-power/full-autonomy.js';
import {
  holdTurnRulesForRun,
  resetTurnRules,
  turnRulesOf,
} from '../../../../session/turn-port/turn-rules/holder.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../claude-code/runtime-constants.js';
import { chosenFullAutonomy, clampClaudeMode } from '../../../claude-code/turn-permission.js';
import { readClaudeToolTurn } from '../../../claude-code/tool-turn/live-tool-turn.js';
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
      ...(ceiling !== undefined ? { permissionCeiling: ceiling } : {}),
    }),
    TURN_RULES_LEASE_MS
  );

// Startup hands the holder's reader in; do the same here.
beforeAll(() => setTurnRulesReader(turnRulesOf));
afterAll(() => setTurnRulesReader(null));
afterEach(() => resetTurnRules());

describe("a runtime's chosen mode reads the rules object, or falls back", () => {
  it('Doe: the object path and the fallback both give the old answer', () => {
    const modes = DOE_CAPABILITIES.permissionModes;
    for (const ceiling of ceilings) {
      for (const mode of [...modes.values.map((entry) => entry.id), undefined]) {
        const today = chosenModeWithinOwnBounds(modes, mode, ceiling);
        const turn = {
          sessionId: 'chat-a',
          runId: 'run-a',
          ceiling,
          fallback: chosenModeWithinOwnBounds,
        };
        // No object held: the fallback answers.
        expect(chosenModeOfTurn(modes, mode, turn)).toBe(today);
        hold(ceiling);
        expect(chosenModeOfTurn(modes, mode, turn)).toBe(today);
        // A re-keyed chat id finds no object and falls back.
        expect(chosenModeOfTurn(modes, mode, { ...turn, sessionId: 'chat-b' })).toBe(today);
        resetTurnRules();
      }
    }
  });

  it('OpenCode: the turn context gives the old answer with and without an object', () => {
    const modes = OPENCODE_CAPABILITIES.permissionModes;
    for (const ceiling of ceilings) {
      for (const mode of modes.values.map((entry) => entry.id)) {
        const today = chosenModeWithinOwnBounds(modes, mode, ceiling);
        const context = (sessionId?: string) => {
          const turn = new OpenCodeToolTurnContext(
            () => true,
            () => mode,
            { runId: 'run-a', ...(ceiling === undefined ? {} : { permissionCeiling: ceiling }) },
            new AbortController().signal,
            sessionId
          );
          turn.attach(() => undefined);
          return turn.read()!.chosenMode;
        };
        expect(context('chat-a')).toBe(today);
        hold(ceiling);
        expect(context('chat-a')).toBe(today);
        expect(context()).toBe(today);
        resetTurnRules();
      }
    }
  });

  it('Codex: the prepared turn gives the old answer with and without an object', async () => {
    const modes = CODEX_CAPABILITIES.permissionModes;
    for (const ceiling of ceilings) {
      for (const mode of modes.values.map((entry) => entry.id)) {
        const today = chosenModeWithinOwnBounds(modes, mode, ceiling);
        const prepared = async () =>
          (
            await prepareCodexTurnSettings(new CodexSessionRegistry(), undefined, modes, 'chat-a', {
              runId: 'run-a',
              permissionMode: mode,
              ...(ceiling !== undefined ? { permissionCeiling: ceiling } : {}),
            })
          ).chosenMode;
        expect(await prepared()).toBe(today);
        hold(ceiling);
        expect(await prepared()).toBe(today);
        resetTurnRules();
      }
    }
  });

  it('Claude Code: chosen mode and chosen Full give the old answer with and without an object', () => {
    const modes = CLAUDE_CODE_CAPABILITIES.permissionModes;
    // The old chosen-Full read, written out: Full, and still Full under each ceiling's own bounds.
    const oldFull = (mode: string, ...bounds: (TurnPermissionCeiling | undefined)[]) =>
      mode === 'bypassPermissions' &&
      bounds.every((c) => {
        const own = ownLevelBounds(c);
        return own === undefined || clampClaudeMode(mode, own) === 'bypassPermissions';
      });
    for (const ceiling of ceilings) {
      for (const background of [undefined, { asks: 'always', reach: 'read' } as const]) {
        for (const mode of modes.values.map((entry) => entry.id)) {
          const today = chosenModeWithinOwnBounds(modes, mode, ceiling, background);
          const full = oldFull(mode, ceiling, background);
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
            )!.chosenMode,
            full: chosenFullAutonomy(session, sessionId),
          });
          expect(read('chat-a')).toEqual({ chosen: today, full });
          hold(ceiling);
          expect(read('chat-a')).toEqual({ chosen: today, full });
          expect(read()).toEqual({ chosen: today, full });
          resetTurnRules();
        }
      }
    }
  });

  it('reads the object at its own bound and falls back at another', () => {
    const modes = OPENCODE_CAPABILITIES.permissionModes;
    const turn = {
      sessionId: 'chat-a',
      runId: 'run-a',
      ceiling: EDIT,
      fallback: () => 'from-fallback',
    };
    hold(EDIT);
    expect(chosenModeOfTurn(modes, 'bypassPermissions', turn)).not.toBe('from-fallback');
    hold(undefined);
    expect(chosenModeOfTurn(modes, 'bypassPermissions', turn)).toBe('from-fallback');
  });
});

describe('a held object answers only for its own chat, run and time', () => {
  const modes = OPENCODE_CAPABILITIES.permissionModes;
  const turn = {
    sessionId: 'chat-a',
    runId: 'run-a',
    ceiling: EDIT,
    fallback: () => 'from-fallback',
  };
  const fromObject = (t: typeof turn & { runId?: string }, now?: number) =>
    chosenModeOfTurn(modes, 'bypassPermissions', t, now) !== 'from-fallback';

  it('refuses an object past its notAfter, in the reader and in the holder', () => {
    hold(EDIT);
    const { notAfter } = turnRulesOf('chat-a')!;
    expect(fromObject(turn, notAfter - 1)).toBe(true);
    expect(fromObject(turn, notAfter)).toBe(false);
    expect(turnRulesOf('chat-a', notAfter)).toBeUndefined();
    // The holder dropped it, so even an earlier clock finds nothing now.
    expect(turnRulesOf('chat-a', notAfter - 1)).toBeUndefined();
  });

  it('refuses an object for another run', () => {
    hold(EDIT);
    expect(fromObject(turn)).toBe(true);
    expect(fromObject({ ...turn, runId: 'run-b' })).toBe(false);
  });

  it('falls back to the old reader for a send with no run id, or an object with none', () => {
    hold(EDIT);
    const { runId: _omit, ...noRun } = turn;
    expect(fromObject(noRun as typeof turn)).toBe(false);
    holdTurnRulesForRun(
      buildTurnRules({ computerId: 'computer-a', sessionId: 'chat-a', permissionCeiling: EDIT }),
      TURN_RULES_LEASE_MS
    );
    expect(turnRulesOf('chat-a')).not.toHaveProperty('runId');
    expect(fromObject(turn)).toBe(false);
    expect(fromObject(noRun as typeof turn)).toBe(false);
  });

  it('refuses an object a reader returns for another chat', () => {
    hold(EDIT);
    setTurnRulesReader(() => turnRulesOf('chat-a'));
    expect(fromObject({ ...turn, sessionId: 'chat-b' })).toBe(false);
    setTurnRulesReader(turnRulesOf);
  });

  it("lets go of a run's object only for that run", () => {
    const releaseA = hold(EDIT);
    const releaseB = hold(EDIT, 'run-b');
    releaseA();
    expect(turnRulesOf('chat-a')?.runId).toBe('run-b');
    releaseB();
    expect(turnRulesOf('chat-a')).toBeUndefined();
    expect(fromObject(turn)).toBe(false);
  });
});

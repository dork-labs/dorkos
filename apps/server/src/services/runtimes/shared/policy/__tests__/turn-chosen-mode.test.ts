import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { chosenModeOfTurn, setTurnRulesReader } from '../turn-chosen-mode.js';
import { buildTurnRules } from '../../../../core/turn-power/turn-rules/builder.js';
import { chosenModeWithinOwnBounds } from '../../../../core/turn-power/full-autonomy.js';
import {
  holdTurnRules,
  resetTurnRules,
  turnRulesOf,
} from '../../../../session/turn-port/turn-rules/holder.js';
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
const hold = (ceiling: TurnPermissionCeiling | undefined) =>
  holdTurnRules(
    buildTurnRules({
      computerId: 'computer-a',
      runId: 'run-a',
      sessionId: 'chat-a',
      ...(ceiling !== undefined ? { permissionCeiling: ceiling } : {}),
    })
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
        const turn = { sessionId: 'chat-a', ceiling, fallback: chosenModeWithinOwnBounds };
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
            ceiling === undefined ? undefined : { permissionCeiling: ceiling },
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

  it('reads the object at its own bound and falls back at another', () => {
    const modes = OPENCODE_CAPABILITIES.permissionModes;
    const turn = { sessionId: 'chat-a', ceiling: EDIT, fallback: () => 'from-fallback' };
    hold(EDIT);
    expect(chosenModeOfTurn(modes, 'bypassPermissions', turn)).not.toBe('from-fallback');
    hold(undefined);
    expect(chosenModeOfTurn(modes, 'bypassPermissions', turn)).toBe('from-fallback');
  });
});

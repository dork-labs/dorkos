import { afterEach, describe, expect, it } from 'vitest';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { chosenModeWithinRules, TurnRulesSchema } from '@dorkos/shared/turn-rules';
import { buildTurnRules } from '../builder.js';
import {
  chosenModeWithinOwnBounds,
  noteChosenTurn,
  resetChosenTurns,
} from '../../full-autonomy.js';
import {
  holdTurnRules,
  onTurnRulesChange,
  raiseOutsiderMark,
  resetTurnRules,
  turnRulesOf,
} from '../../../../session/turn-port/turn-rules/holder.js';
import { DOE_CAPABILITIES } from '../../../../runtimes/doe/runtime-constants.js';
import { OPENCODE_CAPABILITIES } from '../../../../runtimes/opencode/runtime-constants.js';

const ASK = { asks: 'always', reach: 'read' } as const;
const EDIT = { asks: 'when-risky', reach: 'edit' } as const;
const FULL = { asks: 'never', reach: 'everything' } as const;

const ceilings: (TurnPermissionCeiling | undefined)[] = [
  undefined,
  'runtime-default',
  ASK,
  EDIT,
  FULL,
  { ...FULL, outsider: true },
  { ...EDIT, teammate: [{ roomId: 'room-a', authorId: 'pat-example' }] },
  [EDIT, 'runtime-default'],
];

const build = (permissionCeiling?: TurnPermissionCeiling) =>
  buildTurnRules({
    computerId: 'computer-a',
    runId: 'run-a',
    sessionId: 'chat-a',
    ...(permissionCeiling !== undefined ? { permissionCeiling } : {}),
    now: 1_000,
  });

afterEach(() => {
  resetTurnRules();
  resetChosenTurns();
});

describe('the rules object (R3)', () => {
  it.each([
    ['Doe', DOE_CAPABILITIES.permissionModes],
    ['OpenCode', OPENCODE_CAPABILITIES.permissionModes],
  ])(
    'answers the chosen mode as the old reader does on %s, at every level and tier',
    (_, modes) => {
      for (const ceiling of ceilings) {
        const rules = build(ceiling);
        for (const mode of [...modes.values.map((entry) => entry.id), 'not-a-mode', undefined]) {
          expect(chosenModeWithinRules(modes, mode, rules)).toBe(
            chosenModeWithinOwnBounds(modes, mode, ceiling)
          );
        }
      }
    }
  );

  it('names the teammate tier and the outsider mark from the bound', () => {
    expect(build(ceilings[6]).tier).toBe('teammate');
    expect(build(EDIT).tier).toBe('owner');
    expect(build('runtime-default').marks.outsider).toBe(true);
    expect(build(EDIT).marks.outsider).toBe(false);
  });

  it('reads Full from what the chat is set to', () => {
    noteChosenTurn('chat-a', FULL, false);
    expect(build(EDIT).chosenFull).toBe(true);
  });
});

describe('freeze and only-tighten', () => {
  it('is deeply frozen', () => {
    const rules = build(EDIT);
    expect(Object.isFrozen(rules)).toBe(true);
    expect(Object.isFrozen(rules.marks)).toBe(true);
    expect(Object.isFrozen(rules.protectedPaths)).toBe(true);
    expect(() => {
      (rules as { level: unknown }).level = FULL;
    }).toThrow();
    expect(() => (rules.nativeAllow as string[]).push('Bash(*)')).toThrow();
  });

  it('raises the outsider mark as a new, higher version and never lowers anything', () => {
    holdTurnRules(build(EDIT));
    const seen: number[] = [];
    onTurnRulesChange((next) => seen.push(next.version));
    raiseOutsiderMark('chat-a', 'run-a');
    const raised = turnRulesOf('chat-a')!;
    expect(raised.marks.outsider).toBe(true);
    expect(raised.version).toBe(2);
    expect(raised.level).toEqual(EDIT);
    expect(raised.nativeAllow).toEqual([]);
    expect(Object.isFrozen(raised)).toBe(true);
    raiseOutsiderMark('chat-a', 'run-a');
    raiseOutsiderMark('chat-a', 'another-run');
    expect(seen).toEqual([2]);
  });
});

describe('plain data (D11)', () => {
  it('parses and survives a JSON round trip at every level', () => {
    for (const ceiling of ceilings) {
      const rules = build(ceiling);
      expect(TurnRulesSchema.parse(rules)).toEqual(rules);
      expect(TurnRulesSchema.parse(JSON.parse(JSON.stringify(rules)))).toEqual(rules);
    }
  });

  it('refuses a callback slipped in beside the data', () => {
    expect(() => TurnRulesSchema.parse({ ...build(EDIT), onChange: () => undefined })).toThrow();
  });
});

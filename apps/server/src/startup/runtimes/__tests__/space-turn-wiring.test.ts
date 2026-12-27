/**
 * A Mac fills the space side's half of a turn with the turn-power store itself (C23b part 4): each
 * answer the port gives is the store's, and each note written through it is read back from the
 * store. The three decorators are the store's own functions, which every other seam test drives.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import {
  initPermissionGate,
  resetPermissionGate,
  type PermissionGateSources,
} from '../../../services/core/capabilities/permission-enforcement.js';
import { spaceTurns } from '../../../services/core/runtime-seam/space-turn-port.js';
import { boundToAgentLevel } from '../../../services/core/turn-power/agent-level-bound.js';
import {
  ceilingForAutomaticMove,
  ceilingForCarryOn,
} from '../../../services/core/turn-power/carry-on-ceiling.js';
import {
  noteTurnHold,
  setContinuationHoldDb,
} from '../../../services/core/turn-power/continuation-hold.js';
import { noteChosenTurn } from '../../../services/core/turn-power/full-autonomy.js';
import {
  isOwnersCleanTurn,
  withHeldChatMark,
} from '../../../services/core/turn-power/held-chat-mark.js';
import { roomTurnReadOutsideWords } from '../../../services/core/turn-power/outside-words.js';
import { meterTeammateTurns } from '../../../services/core/turn-power/teammate-turn-cost.js';
import {
  lastTurnLevelOf,
  marksOf,
  recordTurnLevels,
} from '../../../services/core/turn-power/turn-levels.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../services/runtimes/claude-code/runtime-constants.js';
import { SESSION_COMPACT_CAPABILITY_ID } from '../../../services/session/agent-compaction/compaction-capabilities.js';
import { isCompactionBlocked } from '../../../services/session/agent-compaction/compaction-permission.js';

const FULL = { asks: 'never', reach: 'everything' } as const;
const PAGE: ReadMarkSource = { kind: 'web', tool: 'WebFetch' };

let chats = 0;
const fresh = () => `wired-${(chats += 1)}`;

/** Run one turn through the store's own level record, as the seam does. */
async function runTurn(sessionId: string, opts?: MessageOpts): Promise<void> {
  const runtime = {
    type: 'claude-code',
    getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
    async *sendMessage() {
      yield { type: 'done', data: {} };
    },
  } as never;
  const recorded = recordTurnLevels(runtime, () => 'bypassPermissions');
  for await (const _ of recorded.sendMessage(sessionId, 'hi', opts)) void _;
}

afterEach(() => {
  resetPermissionGate();
  setContinuationHoldDb(undefined);
});

describe('on a Mac, the port is the turn-power store', () => {
  it('its decorators are the store’s own, and a bounded turn’s options pass untouched', () => {
    const port = spaceTurns();
    expect(port.recordLevels).toBe(recordTurnLevels);
    expect(port.boundToAgentLevel).toBe(boundToAgentLevel);
    expect(port.meterTeammates).toBe(meterTeammateTurns);
    const opts: MessageOpts = { runId: 'run-1', levelPermissionMode: 'plan' };
    expect(port.withinRules(fresh(), opts)).toBe(opts);
    expect(port.withinRules(fresh(), undefined)).toBeUndefined();
  });

  it('answers the level a chat last ran at, and whether a person set it to Full', async () => {
    const chat = fresh();
    expect(spaceTurns().lastTurnLevel(chat)).toBeUndefined();
    await runTurn(chat);
    expect(spaceTurns().lastTurnLevel(chat)).toMatchObject(FULL);
    expect(spaceTurns().lastTurnLevel(chat)).toBe(lastTurnLevelOf(chat));
    const other = fresh();
    expect(spaceTurns().chatRunsAtFull(other)).toBe(false);
    noteChosenTurn(other, FULL, false);
    expect(spaceTurns().chatRunsAtFull(other)).toBe(true);
  });

  it('notes outside words and the owner’s own clean send in the store', () => {
    const chat = fresh();
    spaceTurns().noteTurnWords(chat, true);
    expect(roomTurnReadOutsideWords(chat)).toBe(true);
    spaceTurns().noteTurnWords(chat, false);
    expect(roomTurnReadOutsideWords(chat)).toBe(false);

    spaceTurns().ownersCleanSend.note('m-1', chat);
    expect(isOwnersCleanTurn(withHeldChatMark(chat, { messageId: 'm-1' }))).toBe(true);
    spaceTurns().ownersCleanSend.note('m-2', chat);
    spaceTurns().ownersCleanSend.forget('m-2');
    expect(isOwnersCleanTurn(withHeldChatMark(chat, { messageId: 'm-2' }))).toBe(false);
  });

  it('holds a turn DorkOS starts on its own, or moves, as the store does', () => {
    const chat = fresh();
    setContinuationHoldDb(createTestDb());
    noteTurnHold(chat, true);
    const carryOn = spaceTurns().ceilingForCarryOn(chat);
    expect(carryOn.permissionCeiling).toBeDefined();
    expect(carryOn).toEqual(ceilingForCarryOn(chat));
    const move = spaceTurns().ceilingForAutomaticMove(chat);
    expect(move).toBeDefined();
    expect(move).toEqual(ceilingForAutomaticMove(chat));
    const asked = { asks: 'always', reach: 'read' } as const;
    expect(spaceTurns().ceilingForAutomaticMove(chat, asked)).toEqual(
      ceilingForAutomaticMove(chat, asked)
    );
  });

  it('marks a chat’s running turn, and carries the marks to the chat that replaces it', async () => {
    const chat = fresh();
    await runTurn(chat);
    expect(marksOf(chat, undefined).outsider).toBeUndefined();
    spaceTurns().markOutsideText(chat, undefined, PAGE, { mayTrust: false });
    expect(marksOf(chat, undefined).outsider).toBe(true);
    const next = fresh();
    const undo = spaceTurns().carryAccountMoveMarks(chat, next);
    expect(marksOf(next, undefined).outsider).toBe(true);
    expect(undo).toBeTypeOf('function');
  });

  it('reads an agent’s own level and whether it inherits one', async () => {
    // A folder with no agent file names nothing, and never counts as inheriting.
    expect(await spaceTurns().executionDefaults(undefined)).toEqual({});
    expect(await spaceTurns().inheritsLevel('/agents/nobody')).toBe(false);
  });
});

describe('whether an agent may ask for its chat to be summarized', () => {
  const readConfig: PermissionGateSources['readConfig'] = () => ({
    preset: 'trusted',
    defaults: { areas: {}, actions: {} },
  });
  const states: [string, Partial<PermissionGateSources>, boolean][] = [
    ['nothing set', { readConfig, readAgentPermissions: async () => undefined }, false],
    [
      'the agent is blocked from it',
      {
        readConfig,
        readAgentPermissions: async () =>
          ({ actions: { [SESSION_COMPACT_CAPABILITY_ID]: 'blocked' } }) as never,
      },
      true,
    ],
    [
      'the settings cannot be read',
      {
        readConfig: () => {
          throw new Error('unreadable');
        },
      },
      true,
    ],
    [
      'the agent’s file cannot be read',
      {
        readConfig,
        readAgentPermissions: async () => {
          throw new Error('unreadable');
        },
      },
      true,
    ],
  ];
  it.each(states)('%s: the port and today’s check agree', async (_name, sources, blocked) => {
    initPermissionGate(sources);
    expect(await spaceTurns().compactionBlocked('/agents/ann')).toBe(blocked);
    expect(await isCompactionBlocked('/agents/ann')).toBe(blocked);
  });
});

/**
 * A carried level only adds (spec `computer-side-starts-alone` §5.5; Security's
 * C13 re-read, M5's condition on C13-5): from another computer, `alias_level`
 * is exactly `carryTurnLevel`, with no "seat born here" carried and no turn
 * serial copied, and its new id passes the re-key's full rule (M3).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import {
  carryTurnLevel,
  markRunningTurnOutsider,
  marksOf,
  recordTurnLevels,
  turnSerialOf,
} from '../../../core/turn-power/turn-levels.js';
import {
  chainOriginOf,
  noteChainOriginAtStart,
  noteRoomChainOrigin,
  resetChainOrigins,
} from '../../../core/turn-power/turn-start-marks.js';
import { CarriedLevelRefusedError, createCarriedLevel } from '../carried-level.js';
import { SessionStartedByStore } from '../session-started-by-store.js';
import type { ChatPlacement } from '../chat-rekey.js';

const LEVEL = { mode: 'bypassPermissions' } as const;

let db: Db;
let counter = 0;
const fresh = () => `chat-carried-${(counter += 1)}`;

beforeEach(() => {
  db = createTestDb();
});

afterEach(() => {
  resetChainOrigins();
});

/** One turn through the real turn recorder, so the chat has a level and a serial. */
async function turn(sessionId: string): Promise<void> {
  const recorder = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'bypassPermissions'
  );
  for await (const _event of recorder.sendMessage(sessionId, 'hi')) {
    // drain
  }
}

/** A room seat whose first turn launched here, so its chain may be `team`. */
function bornHere(sessionId: string): void {
  noteChainOriginAtStart(
    sessionId,
    { roomTurn: { turnId: `${sessionId}-t0`, firstTurn: true } } as never,
    LEVEL as never
  );
}

/** The origin a room turn the team started reads on a chat. */
function teamTurnOriginOn(sessionId: string): string {
  const turnId = `${sessionId}-team`;
  noteRoomChainOrigin(turnId, 'team');
  noteChainOriginAtStart(sessionId, { roomTurn: { turnId } } as never, LEVEL as never);
  return chainOriginOf(sessionId);
}

/** A carried-level writer whose space places `reporter` ids on the reporting computer. */
function writer(placed: Record<string, ChatPlacement>) {
  return createCarriedLevel(
    db,
    {
      requiredLaunchOf: () => null,
      placements: { of: (chatId) => placed[chatId] ?? 'none' },
    },
    carryTurnLevel
  );
}

describe('a carried level from another computer is exactly carryTurnLevel', () => {
  it('carries no "seat born here" and copies no turn serial onto the new id', async () => {
    const from = fresh();
    const to = fresh();
    bornHere(from);
    await turn(from);
    expect(turnSerialOf(from)).toBeDefined();
    writer({ [from]: 'reporter' })(from, to, { local: false });
    expect(turnSerialOf(to)).toBeUndefined();
    // A team room turn on a seat not born here reads `unknown`, never `team`.
    expect(teamTurnOriginOn(to)).toBe('unknown');
  });

  it('leaves a new id’s own turn serial as it was', async () => {
    const from = fresh();
    const to = fresh();
    await turn(from);
    await turn(to);
    const own = turnSerialOf(to);
    expect(own).toBeDefined();
    expect(own).not.toBe(turnSerialOf(from));
    writer({ [from]: 'reporter' })(from, to, { local: false });
    expect(turnSerialOf(to)).toBe(own);
  });

  it('keeps every mark of both ids', async () => {
    const from = fresh();
    const to = fresh();
    await turn(from);
    await turn(to);
    markRunningTurnOutsider(to);
    writer({ [from]: 'reporter' })(from, to, { local: false });
    expect(marksOf(to, undefined).outsider).toBe(true);
  });
});

describe('its new id must be free or that computer’s own alias (M3)', () => {
  it.each<[string, () => { from: string; to: string; placed: Record<string, ChatPlacement> }]>([
    ['with nothing to place chats yet', () => ({ from: fresh(), to: fresh(), placed: {} })],
    [
      'an old id placed on another computer',
      () => {
        const from = fresh();
        return { from, to: fresh(), placed: { [from]: 'other' } };
      },
    ],
    [
      'a new id placed on a computer',
      () => {
        const from = fresh();
        const to = fresh();
        return { from, to, placed: { [from]: 'reporter', [to]: 'reporter' } };
      },
    ],
    [
      'a new id the space already holds a row for',
      () => {
        const from = fresh();
        const to = fresh();
        new SessionStartedByStore(db).insert({
          sessionId: to,
          kind: 'chat',
          startedBySessionId: 'parent-demo',
          reason: null,
          extensionId: null,
          originExtensionId: null,
          createdAt: '2026-12-11T00:00:00.000Z',
        });
        return { from, to, placed: { [from]: 'reporter' } };
      },
    ],
  ])('refuses %s, and carries nothing', async (_case, setup) => {
    const { from, to, placed } = setup();
    await turn(from);
    markRunningTurnOutsider(from);
    const carry =
      Object.keys(placed).length === 0
        ? createCarriedLevel(db, { requiredLaunchOf: () => null }, carryTurnLevel)
        : writer(placed);
    expect(() => carry(from, to, { local: false })).toThrow(CarriedLevelRefusedError);
    expect(marksOf(to, undefined).outsider).toBeUndefined();
  });

  it('refuses a new id another required launch holds, and carries nothing', async () => {
    const from = fresh();
    const to = fresh();
    await turn(from);
    markRunningTurnOutsider(from);
    const held = { id: 'launch-other', destinationSessionId: to };
    const carry = createCarriedLevel(
      db,
      {
        requiredLaunchOf: (_tx, chatId) => (chatId === to ? (held as never) : null),
        placements: { of: (chatId) => (chatId === from ? 'reporter' : 'none') },
      },
      carryTurnLevel
    );
    expect(() => carry(from, to, { local: false })).toThrow(CarriedLevelRefusedError);
    expect(marksOf(to, undefined).outsider).toBeUndefined();
  });

  it('carries nothing when the required launch cannot be read', async () => {
    const from = fresh();
    const to = fresh();
    await turn(from);
    markRunningTurnOutsider(from);
    const carry = createCarriedLevel(
      db,
      {
        requiredLaunchOf: () => {
          throw new Error('the launch store is unreadable');
        },
        placements: { of: () => 'reporter' },
      },
      carryTurnLevel
    );
    expect(() => carry(from, to, { local: false })).toThrow(/unreadable/);
    expect(marksOf(to, undefined).outsider).toBeUndefined();
  });

  it('applies this Mac’s own carry as it comes', async () => {
    const from = fresh();
    const to = fresh();
    await turn(from);
    markRunningTurnOutsider(from);
    createCarriedLevel(db, { requiredLaunchOf: () => null }, carryTurnLevel)(from, to, {
      local: true,
    });
    expect(marksOf(to, undefined).outsider).toBe(true);
  });
});

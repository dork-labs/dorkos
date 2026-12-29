/**
 * The key record (`TurnPermissionLevel.byKey`): work an API key below Full autonomy starts says so
 * through the real turn seam and the chat's row, wherever that work goes on, and a turn somebody
 * else starts in the same chat does not. A turn DorkOS starts to carry that work on keeps the key's
 * limit too.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, sessionMetadata, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { TurnPermissionCeiling, TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { mergedHolds, storedLimitOf } from '@dorkos/shared/merged-holds';
import {
  ceilingIsByKey,
  resolveCeilingLevel,
  stricterLevel,
  withKeyRecord,
} from '@dorkos/shared/permission-semantics';
import { TurnPermissionCeilingSchema } from '@dorkos/shared/turn-port';
import { ceilingForAutomaticMove, ceilingForCarryOn } from '../carry-on-ceiling.js';
import { setChatTurnRecordDb } from '../chat-row/chat-turn-record.js';
import { resetLiveOutsiderTurns } from '../live-outsider-turns.js';
import { handedKeyLimit, markedBoundOf } from '../chat-row/chat-key-limit.js';
import {
  aliasTurnLevel,
  carryTurnLevel,
  lastTurnLevelOf,
  markRunningTurnOutsider,
} from '../turn-levels.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { TEAMMATE_LIMIT, ranUnder, ranWith } from './teammate-turn.fixture.js';
import { installProgramReach } from '../../../../lib/program-reach/program-reach.js';
import { installPrograms } from '../../../../lib/program-reach/__tests__/program-fixture.js';
import { launcherTurnCeiling } from '../../../../routes/session-launcher.js';

const ACT: TurnPermissionLevel = { asks: 'when-risky', reach: 'edit' };
const KEY_ACT: TurnPermissionLevel = { ...ACT, byKey: true };
const FULL: TurnPermissionLevel = { asks: 'never', reach: 'everything' };

let db: Db;
let counter = 0;
const fresh = () => `key-record-${(counter += 1)}`;

/** A new process: the same rows under a chat id this process holds no turn for. */
function restarted(chat: string): string {
  const later = fresh();
  const row = db.select().from(sessionMetadata).where(eq(sessionMetadata.sessionId, chat)).get()!;
  db.insert(sessionMetadata)
    .values({ ...row, sessionId: later })
    .run();
  setChatTurnRecordDb(db);
  resetLiveOutsiderTurns();
  return later;
}

beforeEach(() => {
  db = createTestDb();
  setChatTurnRecordDb(db);
});
afterEach(() => {
  setChatTurnRecordDb(undefined);
  resetLiveOutsiderTurns();
  installProgramReach(null);
});

describe('which bounds carry the key record', () => {
  it('is every level below Full autonomy, and no other bound', () => {
    expect(withKeyRecord(ACT)).toEqual(KEY_ACT);
    expect(withKeyRecord(FULL)).toEqual(FULL);
    expect(withKeyRecord<TurnPermissionCeiling>(['runtime-default', ACT, FULL])).toEqual([
      'runtime-default',
      KEY_ACT,
      FULL,
    ]);
  });

  it('is kept by the stricter of two levels, whichever had it, with the same power', () => {
    for (const other of [FULL, { asks: 'always', reach: 'read' }, { ...ACT, outsider: true }]) {
      const level = other as TurnPermissionLevel;
      const plain = stricterLevel(ACT, level);
      expect(stricterLevel(KEY_ACT, level)).toEqual({ ...plain, byKey: true });
      expect(stricterLevel(level, KEY_ACT)).toEqual({ ...stricterLevel(level, ACT), byKey: true });
    }
  });

  it('is read from any of several bounds, and survives being saved', () => {
    const bounds = ['runtime-default', FULL, KEY_ACT] as const;
    const saved = TurnPermissionCeilingSchema.parse(JSON.parse(JSON.stringify(bounds)));
    expect(ceilingIsByKey(saved)).toBe(true);
    expect(resolveCeilingLevel(CLAUDE_CODE_CAPABILITIES.permissionModes, saved).byKey).toBe(true);
    expect(ceilingIsByKey(['runtime-default', FULL, ACT])).toBe(false);
    expect(ceilingIsByKey(undefined)).toBe(false);
  });
});

describe('a turn DorkOS starts to carry a key’s work on', () => {
  it('keeps the key’s limit in this process and after two restarts', async () => {
    // Purpose: fails if a wake, or a wake after a restart, loses whose work it is or its limit.
    let chat = fresh();
    await ranUnder(chat, KEY_ACT);
    expect(ceilingForCarryOn(chat)).toEqual({ permissionCeiling: KEY_ACT, continues: true });
    expect(ceilingForAutomaticMove(chat)).toEqual(KEY_ACT);
    for (const _ of [1, 2]) {
      chat = restarted(chat);
      const bound = ceilingForCarryOn(chat);
      expect(bound).toEqual({ permissionCeiling: KEY_ACT, continues: true });
      await ranWith(chat, bound);
      expect(lastTurnLevelOf(chat)).toEqual(KEY_ACT);
    }
  });

  it.each(['in this process', 'after a restart'])(
    'keeps it %s once the owner stops trusting the key',
    async (when) => {
      // Purpose: the limit comes from what the turn started with, not from the key's settings now.
      const key = (wordsTrusted: boolean) =>
        installPrograms([
          { id: 'key', row: { reach: 'all', levelJson: JSON.stringify(ACT), wordsTrusted } },
        ]);
      key(true);
      const start = launcherTurnCeiling({ kind: 'program', keyId: 'key' }, {} as never);
      expect(start).toEqual({ permissionCeiling: KEY_ACT });
      const first = fresh();
      await ranWith(first, start);
      key(false);
      const chat = when === 'after a restart' ? restarted(first) : first;
      await ranWith(chat, ceilingForCarryOn(chat));
      expect(lastTurnLevelOf(chat)).toEqual(KEY_ACT);
    }
  );

  it('holds to the level the turn ran at while its limit cannot be saved', async () => {
    const chat = fresh();
    setChatTurnRecordDb(undefined);
    await ranUnder(chat, KEY_ACT);
    expect(ceilingForCarryOn(chat)).toEqual({ permissionCeiling: KEY_ACT, continues: true });
  });

  it('adds no limit after a key at Full autonomy, or an agent’s own turn', async () => {
    for (const ceiling of [withKeyRecord(FULL), ACT]) {
      const chat = fresh();
      await ranUnder(chat, ceiling);
      expect(ceilingForCarryOn(chat)).toEqual({ continues: true });
      expect(ceilingForCarryOn(restarted(chat))).toEqual({ continues: true });
    }
  });

  it('keeps it beside the limit of a turn that read outside words', async () => {
    const chat = fresh();
    await ranUnder(chat, KEY_ACT);
    markRunningTurnOutsider(chat);
    const expected = { permissionCeiling: KEY_ACT, carriedMarks: { outsider: true } };
    expect(ceilingForCarryOn(restarted(chat))).toEqual({ ...expected, continues: true });
  });

  it('has none once a person’s turn has run in the chat', async () => {
    // Purpose: the record belongs to the key's work, not to the chat.
    const chat = fresh();
    await ranUnder(chat, KEY_ACT);
    await ranUnder(chat);
    expect(lastTurnLevelOf(chat)).toEqual(FULL);
    expect(ceilingForCarryOn(chat)).toEqual({ continues: true });
    expect(ceilingForCarryOn(restarted(chat))).toEqual({ continues: true });
  });
});

describe('where a key’s chat goes on under another id', () => {
  it('keeps the record through a rename and a move to a fresh chat', async () => {
    const [from, renamed, moved] = [fresh(), fresh(), fresh()];
    await ranUnder(from, KEY_ACT);
    aliasTurnLevel(from, renamed);
    carryTurnLevel(from, moved);
    expect(lastTurnLevelOf(renamed)?.byKey).toBe(true);
    expect(lastTurnLevelOf(moved)?.byKey).toBe(true);
  });

  it('keeps it when two rows of one chat are joined, held or not', () => {
    const row = (held: boolean, limit: string | null) => ({
      lastTurnHeld: held,
      lastTurnLimit: limit,
      bridgedSender: null,
    });
    const key = storedLimitOf(KEY_ACT);
    const limitOf = (a: ReturnType<typeof row>, b: ReturnType<typeof row>) =>
      mergedHolds(a, b).lastTurnLimit;
    expect(limitOf(row(false, key), row(false, null))).toBe(key);
    expect(limitOf(row(false, null), row(false, null))).toBeNull();
    expect(limitOf(row(true, 'none'), row(false, key))).toBe(key);
    expect(JSON.parse(limitOf(row(true, storedLimitOf(ACT)), row(false, key))!)).toEqual([
      ACT,
      KEY_ACT,
    ]);
    // Two keys' limits are both kept, so the joined chat is never looser than either.
    const ask: TurnPermissionLevel = { asks: 'always', reach: 'edit', byKey: true };
    expect(JSON.parse(limitOf(row(false, key), row(false, storedLimitOf(ask)))!)).toEqual([
      KEY_ACT,
      ask,
    ]);
    // A limit nobody knows holds the turn to the runtime's default, with the key's beside it.
    for (const limit of [null, 'not json']) {
      expect(JSON.parse(limitOf(row(true, limit), row(false, key))!)).toEqual([
        'runtime-default',
        KEY_ACT,
      ]);
    }
  });
});

describe('what a turn hands to work it starts', () => {
  it('is the key’s limit, beside a teammate’s chain and without the turn’s marks', async () => {
    const [key, both, marked] = [fresh(), fresh(), fresh()];
    await ranUnder(key, KEY_ACT);
    await ranUnder(both, [KEY_ACT, TEAMMATE_LIMIT as TurnPermissionLevel]);
    await ranWith(marked, { permissionCeiling: { ...KEY_ACT, outsider: true } });
    expect(markedBoundOf(key, undefined)).toEqual(KEY_ACT);
    expect(markedBoundOf(both, undefined)).toEqual([TEAMMATE_LIMIT, KEY_ACT]);
    expect(handedKeyLimit(marked)).toEqual(KEY_ACT);
  });

  it('is the same limit again from the work it started, across a restart at each step', async () => {
    let chat = fresh();
    await ranUnder(chat, KEY_ACT);
    for (const _ of ['a second chat', 'a third']) {
      const limit = markedBoundOf(restarted(chat), undefined);
      expect(limit).toEqual(KEY_ACT);
      chat = fresh();
      await ranWith(chat, { permissionCeiling: limit });
    }
    expect(handedKeyLimit(chat)).toEqual(KEY_ACT);
  });

  it('is nothing for a person’s turn, an agent’s own or a key’s at Full autonomy', async () => {
    const [person, agent, full] = [fresh(), fresh(), fresh()];
    await ranWith(person, {});
    await ranUnder(agent, ACT);
    await ranUnder(full, withKeyRecord(FULL));
    for (const chat of [person, agent, full])
      expect(markedBoundOf(chat, undefined)).toBeUndefined();
  });
});

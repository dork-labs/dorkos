/**
 * A chat message runs at its receiving agent's own level (DOR-3440). Only a teammate's chain in a
 * shared space rides on it, as a record for the space's limit that lowers nothing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

// Which sending chats hold a network mark, as `marksOf` reads them.
const heldChats = vi.hoisted(() => new Set<string>());
vi.mock('../../../core/turn-power/turn-levels.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../core/turn-power/turn-levels.js')>();
  return {
    ...real,
    marksOf: (sessionId: string | null | undefined, agentPath: string | undefined) =>
      sessionId && heldChats.has(sessionId)
        ? { outsider: true }
        : real.marksOf(sessionId, agentPath),
  };
});

import {
  CHAT_MESSAGE_ORIGIN,
  parseCarriedHold,
  parseCarriedWords,
  parseCeiling,
  rowCarriedSources,
  rowsCarryWords,
  rowsGoAsTyped,
  rowsCeiling,
  senderCeilingJson,
} from '../chat-message-ceiling.js';
import { noteRoomTurnWords } from '../../../core/turn-power/outside-words.js';
import { permissionSeedForOrigin } from '../../../session/origin/turn-origin.js';
import { ceilingOnlyRecords } from '@dorkos/shared/permission-semantics';
import { marksOfCeiling } from '../../../core/turn-power/turn-marks.js';

const LEVEL = { asks: 'never', reach: 'everything' } as const;
const CHAIN = { ...LEVEL, teammate: [{ roomId: 'r', authorId: 'a' }] };
const CALLER = { sessionId: 'sender', agentPath: '/agents/ana' };

describe('a chat a message opens', () => {
  it('seeds the same stop, whoever the sending turn answered', () => {
    expect(permissionSeedForOrigin(CHAT_MESSAGE_ORIGIN)).toBe('configured-stop-on-insert');
  });
});

describe('the bound a message row stores', () => {
  it('is nothing from a plain turn or an unknown one, and a held turn’s hold stays behind', () => {
    for (const level of [LEVEL, undefined]) {
      const json = senderCeilingJson({ turnLevelOf: () => level }, CALLER);
      expect(parseCeiling(json)).toBeUndefined();
    }
  });

  it('carries a teammate’s chain for the space’s limit, and reads back lowering nothing', () => {
    const json = senderCeilingJson({ turnLevelOf: () => CHAIN }, CALLER);
    const ceiling = parseCeiling(json);
    expect(ceiling).toBeDefined();
    expect(marksOfCeiling(ceiling!)).toEqual({ teammate: CHAIN.teammate });
    expect(ceilingOnlyRecords(ceiling!)).toBe(true);
  });

  it('reads a chain an earlier build stored under the runtime default as lowering nothing', () => {
    const ceiling = parseCeiling(JSON.stringify(['runtime-default', CHAIN]));
    expect(ceiling).toBeDefined();
    expect(ceilingOnlyRecords(ceiling!)).toBe(true);
  });

  it('reads a bound from an older build as nothing', () => {
    expect(parseCeiling(JSON.stringify(LEVEL))).toBeUndefined();
    expect(parseCeiling(JSON.stringify([LEVEL, 'runtime-default']))).toBeUndefined();
    expect(parseCeiling('{"bound":"carried","marks":{"outsider":true}}')).toBeUndefined();
    expect(parseCeiling('not json')).toBeUndefined();
  });
});

describe('the network hold a message row carries on (DOR-3561)', () => {
  afterEach(() => heldChats.clear());

  it('stores a held sender’s hold as a mark, which caps nothing', () => {
    heldChats.add(CALLER.sessionId);
    const json = senderCeilingJson({ turnLevelOf: () => LEVEL }, CALLER);
    expect(parseCarriedHold(json)).toBe(true);
    expect(parseCeiling(json)).toBeUndefined();
  });

  it('keeps a teammate’s chain beside the hold', () => {
    heldChats.add(CALLER.sessionId);
    const json = senderCeilingJson({ turnLevelOf: () => CHAIN }, CALLER);
    expect(parseCarriedHold(json)).toBe(true);
    expect(marksOfCeiling(parseCeiling(json)!)).toEqual({ teammate: CHAIN.teammate });
  });

  it('stores none for a clean sender, and reads none from an older row', () => {
    expect(parseCarriedHold(senderCeilingJson({ turnLevelOf: () => LEVEL }, CALLER))).toBe(false);
  });

  it('keeps the marks of the turn a report speaks for, when the sender’s latest turn has none (DOR-3720)', () => {
    const origin = { roomId: 'r', authorId: 'teammate' };
    const json = senderCeilingJson(
      { turnLevelOf: () => LEVEL },
      { ...CALLER, marksAtTurnEnd: { outsider: true, teammate: [origin] } }
    );
    expect(parseCarriedHold(json)).toBe(true);
    expect(parseCeiling(json)).toMatchObject({ teammate: [origin] });
    expect(parseCarriedHold(JSON.stringify('runtime-default'))).toBe(false);
    expect(parseCarriedHold(JSON.stringify(['runtime-default', CHAIN]))).toBe(false);
    expect(parseCarriedHold('not json')).toBe(false);
  });
});

describe('a heartbeat report that passes on a marked beat’s lines (fewer asks §8.2.1)', () => {
  afterEach(() => heldChats.clear());

  it('holds its receiver with an unknown source, whatever chat sends it', () => {
    const fromClean = senderCeilingJson(
      { turnLevelOf: () => LEVEL },
      { ...CALLER, carriesUnknown: true }
    );
    expect(parseCarriedHold(fromClean)).toBe(true);
    expect(rowCarriedSources(fromClean)).toEqual([{ kind: 'unknown' }]);
    // A sending chat that holds for a source of its own still passes on an unknown one.
    heldChats.add(CALLER.sessionId);
    const fromHeld = senderCeilingJson(
      { turnLevelOf: () => undefined },
      { ...CALLER, carriesUnknown: true }
    );
    expect(rowCarriedSources(fromHeld)).toEqual([{ kind: 'unknown' }]);
  });

  it('leaves a clean report clean', () => {
    const clean = senderCeilingJson({ turnLevelOf: () => LEVEL }, CALLER);
    expect(parseCarriedHold(clean)).toBe(false);
  });
});

describe('the outside words a message row carries on (DOR-4029)', () => {
  afterEach(() => {
    heldChats.clear();
    noteRoomTurnWords(CALLER.sessionId, false);
  });

  it('stores a sender’s outside words as a record that caps and holds nothing', () => {
    noteRoomTurnWords(CALLER.sessionId, true);
    const json = senderCeilingJson({ turnLevelOf: () => LEVEL }, CALLER);
    expect(parseCarriedWords(json)).toBe(true);
    expect(parseCarriedHold(json)).toBe(false);
    expect(parseCeiling(json)).toBeUndefined();
  });

  it('keeps a teammate’s chain beside them', () => {
    noteRoomTurnWords(CALLER.sessionId, true);
    const json = senderCeilingJson({ turnLevelOf: () => CHAIN }, CALLER);
    expect(parseCarriedWords(json)).toBe(true);
    expect(marksOfCeiling(parseCeiling(json)!)).toEqual({ teammate: CHAIN.teammate });
  });

  it('counts a held sender’s row, new or from before words were stored', () => {
    heldChats.add(CALLER.sessionId);
    expect(parseCarriedWords(senderCeilingJson({ turnLevelOf: () => LEVEL }, CALLER))).toBe(true);
    expect(parseCarriedWords(JSON.stringify([{ carriedOutsider: true }]))).toBe(true);
  });

  it('stores none for a clean sender, and reads none from an older or broken row', () => {
    const clean = senderCeilingJson({ turnLevelOf: () => LEVEL }, CALLER);
    expect(parseCarriedWords(clean)).toBe(false);
    expect(parseCarriedWords(JSON.stringify(['runtime-default', CHAIN]))).toBe(false);
    expect(parseCarriedWords('not json')).toBe(false);
    expect(rowsCarryWords([{ ceilingJson: clean }])).toBe(false);
    noteRoomTurnWords(CALLER.sessionId, true);
    const marked = senderCeilingJson({ turnLevelOf: () => LEVEL }, CALLER);
    expect(rowsCarryWords([{ ceilingJson: clean }, { ceilingJson: marked }])).toBe(true);
  });
});

describe('the API key’s limit a report’s row carries', () => {
  const KEY_ACT = { asks: 'when-risky', reach: 'edit', byKey: true } as const;
  const KEY_ASK = { asks: 'always', reach: 'edit', byKey: true } as const;
  const rowOf = (
    level: typeof LEVEL | typeof CHAIN,
    keyLimitAtTurnEnd?: typeof KEY_ACT | typeof KEY_ASK
  ) =>
    senderCeilingJson(
      { turnLevelOf: () => level },
      { ...CALLER, ...(keyLimitAtTurnEnd ? { keyLimitAtTurnEnd } : {}) }
    );

  it('holds the turn it starts, beside a teammate’s chain, and marks nothing', () => {
    expect(parseCeiling(rowOf(LEVEL, KEY_ACT))).toEqual(KEY_ACT);
    expect(parseCarriedWords(rowOf(LEVEL, KEY_ACT))).toBe(false);
    expect(parseCeiling(rowOf(CHAIN, KEY_ACT))).toEqual([CHAIN, KEY_ACT]);
  });

  it('is kept from every row behind one turn, and a row without one adds none', () => {
    const rows = [rowOf(LEVEL, KEY_ACT), rowOf(LEVEL), rowOf(LEVEL, KEY_ASK)];
    expect(rowsCeiling(rows.map((ceilingJson) => ({ ceilingJson })))).toEqual([KEY_ACT, KEY_ASK]);
    expect(rowsCeiling([{ ceilingJson: rowOf(LEVEL) }])).toBeUndefined();
  });

  it('keeps the words of the rows behind a turn from going as typed', () => {
    const goes = (...rows: string[]) => rowsGoAsTyped(rows.map((ceilingJson) => ({ ceilingJson })));
    expect(goes(rowOf(LEVEL))).toBe(true);
    expect(goes(rowOf(CHAIN))).toBe(true);
    expect(goes(rowOf(LEVEL, KEY_ACT))).toBe(false);
    expect(goes(rowOf(LEVEL), rowOf(LEVEL, KEY_ACT))).toBe(false);
    noteRoomTurnWords(CALLER.sessionId, true);
    expect(goes(rowOf(LEVEL))).toBe(false);
    noteRoomTurnWords(CALLER.sessionId, false);
    expect(goes()).toBe(false);
  });

  it('is the lowest level when it does not read back', () => {
    const broken = JSON.stringify([{ keyLimit: { asks: 'sometimes' } }]);
    expect(parseCeiling(broken)).toEqual({ asks: 'always', reach: 'read', byKey: true });
  });
});

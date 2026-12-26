/**
 * The census of what can mark a running turn (C23b part 3, Security's ruling A). A turn's gates read
 * its marks from the rules object it holds, so a store that took a mark without telling the feed
 * (`running-turn-marks.ts`) would leave that object unmarked. This scans the stores, never a list of
 * callers: each function that writes a store's mark either calls the feed or is named here with why
 * its write is not a mark landing on a running turn.
 *
 * @vitest-environment node
 */
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { codeOnly } from '../../../../../../../scripts/lib/code-only.mjs';

/** `apps/server/src`, from this file's folder. */
const SRC = path.resolve(import.meta.dirname, '../../../..');
const POWER = 'services/core/turn-power/';

/** Each store a turn's marks are read from (`turn-rules/held-marks.ts`), and what writes its mark. */
const STORES: Record<string, RegExp> = {
  'turn-levels.ts': /\bremember\((?:turnLevels|handOffLevels)\b|\bstrangerHeld\.add\(/,
  'live-outsider-turns.ts': /\b(?:readMarks|unsourced|readSources|running)\.(?:set|add)\(/,
  'outside-words.ts': /\b(?:chats\.set|remember|keepNote)\(/,
  'mark-record/switch-reads.ts': /\breads\.set\(/,
};

/** Writes that land no mark on a running turn by themselves, and why. */
const NOT_A_LANDING: Record<string, string> = {
  'turn-levels.ts recordTurn': 'a turn starting: its object is built after, from this very record',
  'live-outsider-turns.ts countWhileRunning': 'a turn starting, counted for its agent',
  'live-outsider-turns.ts startTurnReadSources': 'a turn starting: opens its list of sources',
  'live-outsider-turns.ts noteReadSource': 'the source of a mark its caller lands',
  'live-outsider-turns.ts placeReadMark': 'the half of noteReadMark that calls the feed after it',
  'outside-words.ts keepNote': 'the write its two callers make, which call the feed after it',
  'outside-words.ts remember': 'the cache write of keepNote',
  'outside-words.ts readRoomTurnWords': 'caches what the saved note already said',
  'mark-record/switch-reads.ts entryOf': 'caches what the saved row already said',
};

const FEED = /\b(?:marksRose|chatMarkRose)\(/;

const read = (file: string) => codeOnly(readFileSync(path.join(SRC, file), 'utf8'), file);

/** Each function of a store that writes a mark, and whether it calls the feed. */
function writersOf(file: string, writes: RegExp): { name: string; feeds: boolean }[] {
  return read(POWER + file)
    .split(/^(?=(?:export )?(?:async )?function )/m)
    .slice(1)
    .filter((body) => writes.test(body))
    .map((body) => ({
      name: `${file} ${/function\*?\s+(\w+)/.exec(body)![1]!}`,
      feeds: FEED.test(body),
    }));
}

const writers = Object.entries(STORES).flatMap(([file, writes]) => writersOf(file, writes));

const sources = globSync('**/*.ts', { cwd: SRC }).filter(
  (file) => !/__tests__|\.test\./.test(file)
);

/** A helper named above as its caller's half: the caller must call the feed itself. */
const HALVES: [file: string, caller: string][] = [
  ['live-outsider-turns.ts', 'noteReadMark'],
  ['outside-words.ts', 'noteRoomTurnWords'],
  ['outside-words.ts', 'aliasRoomTurnWords'],
];

describe('every write that marks a running turn', () => {
  it('goes through the feed, or is named here with why it lands no mark', () => {
    const silent = writers.filter((writer) => !writer.feeds).map((writer) => writer.name);
    expect(silent.sort()).toEqual(Object.keys(NOT_A_LANDING).sort());
  });

  it('finds the writers it knows, so an empty scan cannot pass', () => {
    expect(writers.filter((writer) => writer.feeds).map((writer) => writer.name)).toEqual(
      expect.arrayContaining([
        'turn-levels.ts markRunningTurn',
        'turn-levels.ts markRunningTurnOutsider',
        'live-outsider-turns.ts noteUnsourcedMark',
        'outside-words.ts noteRoomTurnWords',
        'mark-record/switch-reads.ts noteSwitchRead',
      ])
    );
  });

  it.each(HALVES)('%s %s calls the feed for the helper it writes through', (file, caller) => {
    const body = read(POWER + file).split(new RegExp(`^export function ${caller}\\(`, 'm'))[1]!;
    expect(body.split(/^}/m)[0]).toMatch(FEED);
  });

  it('is in a store the rules object is read from: no other file calls the feed', () => {
    // Only a file that names the feed at all is worth stripping of its comments.
    const callers = sources.filter(
      (file) =>
        /marksRose|chatMarkRose/.test(readFileSync(path.join(SRC, file), 'utf8')) &&
        FEED.test(read(file))
    );
    const own = [...Object.keys(STORES), 'running-turn-marks.ts'].map((file) => POWER + file);
    expect(callers.sort()).toEqual(own.sort());
  });

  it('keeps each store’s maps to its own file, so nothing can write one from outside', () => {
    for (const file of Object.keys(STORES)) {
      expect(read(POWER + file)).not.toMatch(/^export (?:const|let) \w+[^=]*= new (?:Map|Set)/m);
    }
  });
});

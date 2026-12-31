/**
 * A schedule or a to-do keeps where its writers' words came from, and hands that to each chat that
 * gets them. It is a record only, and it only grows.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { Db } from '@dorkos/db';
import { addEverOutside, everOutsideOf, setEverOutsideDb } from '../ever-outside.js';
import type { ReadMarkSource } from '../mark-source.js';
import { addWorkWords, carryWorkWords, noteWorkWriter, workWordsKept } from '../work-words.js';
import { restart } from './whole-chat-fixture.js';

const PAGE: ReadMarkSource = { kind: 'web', host: 'example.com' };
const OTHER: ReadMarkSource = { kind: 'web', host: 'example.org' };
const UNKNOWN: ReadMarkSource = { kind: 'unknown' };

let db: Db;
let counter = 0;
const fresh = () => `work-${(counter += 1)}`;

/** A chat whose saved record names `sources`. */
function chatWith(...sources: ReadMarkSource[]): string {
  const chat = fresh();
  addEverOutside(chat, sources);
  return chat;
}

/** What a new chat that gets the work's words then has on its record. */
function handedOn(id: string): unknown {
  const reader = fresh();
  carryWorkWords('todo', id, reader);
  return everOutsideOf(reader);
}

beforeEach(() => {
  db = createTestDb();
  restart(db);
});
afterEach(() => setEverOutsideDb(undefined));

describe('saved work keeps where its words came from', () => {
  it('from every writer, through a clean edit and a restart', () => {
    const id = fresh();
    noteWorkWriter('todo', id, chatWith(PAGE));
    noteWorkWriter('todo', id, chatWith(OTHER));
    noteWorkWriter('todo', id, chatWith());
    restart(db);
    expect(handedOn(id)).toEqual([PAGE, OTHER]);
  });

  it('nothing from a clean writer, unknown from one nobody knows', () => {
    const [clean, unknown] = [fresh(), fresh()];
    noteWorkWriter('todo', clean, chatWith());
    noteWorkWriter('todo', unknown, undefined);
    expect(workWordsKept('todo', clean)).toBe(false);
    expect(workWordsKept('todo', unknown)).toBe(true);
    expect(handedOn(clean)).toEqual([]);
    expect(handedOn(unknown)).toEqual([UNKNOWN]);
  });

  it('apart for a schedule and a to-do with the same id', () => {
    const id = fresh();
    addWorkWords('schedule', id, [PAGE]);
    expect(workWordsKept('todo', id)).toBe(false);
  });

  it('and a copy whose transaction rolls back was never made', () => {
    const [id, reader] = [fresh(), fresh()];
    addWorkWords('todo', id, [PAGE]);
    expect(() =>
      db.transaction(() => {
        carryWorkWords('todo', id, reader);
        throw new Error('the start was not saved');
      })
    ).toThrow('the start was not saved');
    expect(everOutsideOf(reader)).toEqual([]);
    // The next copy is written, not taken for one already there.
    carryWorkWords('todo', id, reader);
    restart(db);
    expect(everOutsideOf(reader)).toEqual([PAGE]);
  });
});

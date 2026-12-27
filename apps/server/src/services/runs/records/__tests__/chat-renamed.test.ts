/**
 * A renamed chat's marks follow it, on the space's own say (spec
 * `computer-side-starts-alone` §5.5, C23b part 3, Security B3): the old id must
 * be the named run's chat, the new one unknown or the same chat's, and what
 * the new id holds is only ever made stricter.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import type { RunStatus } from '@dorkos/shared/turn-port';
import {
  aliasTurnLevel,
  markRunningTurnOutsider,
  marksOf,
} from '../../../core/turn-power/turn-levels.js';
import {
  noteRoomTurnWords,
  roomTurnReadOutsideWords,
} from '../../../core/turn-power/outside-words.js';
import { createRunBackgroundWork } from '../../run-background-work.js';
import { RunStore } from '../../run-store.js';
import { mintLocalRecordFrom } from '../from.js';
import { createRecordWriters, resetRecordPorts, setRecordPorts } from '../index.js';
import { createRunFactsSink } from '../../run-facts-sink.js';

const AGENT = '01HZY8X3K7Q4M2N6P9R5T1V0WB';
const EPOCH = '01BOOTEPOCH000000000000000';

let db: Db;
let store: RunStore;
let known: Set<string>;
let rename: (runId: string, from: string, to: string) => boolean;

/** A run of `chat`, put straight into `status`. */
function runOf(chat: string, status: RunStatus = 'running'): string {
  const run = store.create({ chatKey: chat, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ status, agentId: AGENT, runtime: 'claude-code', ownerEpoch: EPOCH })
    .where(eq(turnRuns.id, run.id))
    .run();
  return run.id;
}

const marked = (chat: string) => marksOf(chat, undefined).outsider === true;

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: EPOCH });
  known = new Set();
  const writers = createRecordWriters({ work: createRunBackgroundWork(db, store), store });
  setRecordPorts({ chatKnown: (id) => known.has(id), renamed: aliasTurnLevel });
  rename = (runId, fromChatId, toChatId) =>
    writers.write(
      {
        kind: 'chat_renamed',
        actor: { kind: 'agent', agentId: AGENT },
        at: 1_764_547_200_000,
        runId,
        fromChatId,
        toChatId,
      },
      mintLocalRecordFrom()
    );
});

afterEach(() => resetRecordPorts());

describe('a renamed chat', () => {
  it('carries its marks to a fresh id, keeps its own, and may say so twice', () => {
    const [from, to] = [randomUUID(), randomUUID()];
    const run = runOf(from);
    markRunningTurnOutsider(from);
    noteRoomTurnWords(from, true);
    expect(rename(run, from, to)).toBe(true);
    known.add(to);
    expect(rename(run, from, to)).toBe(true);
    expect([marked(to), roomTurnReadOutsideWords(to)]).toEqual([true, true]);
    expect([marked(from), roomTurnReadOutsideWords(from)]).toEqual([true, true]);
  });

  it('carries them once its runs already moved, and after its turn ended', () => {
    const [from, to] = [randomUUID(), randomUUID()];
    const run = runOf(from, 'settled');
    markRunningTurnOutsider(from);
    createRunFactsSink(store).dispatcher.rekeyChat(from, to);
    known.add(to);
    expect(rename(run, from, to)).toBe(true);
    expect(marked(to)).toBe(true);
  });

  it('never clears a mark the new id holds', () => {
    const [from, to] = [randomUUID(), randomUUID()];
    const run = runOf(from);
    markRunningTurnOutsider(to);
    expect(rename(run, from, to)).toBe(true);
    expect(marked(to)).toBe(true);
  });

  it('is refused onto another chat’s id, which stays as it was', () => {
    const [from, withRuns, withRecord] = [randomUUID(), randomUUID(), randomUUID()];
    const run = runOf(from);
    markRunningTurnOutsider(from);
    runOf(withRuns, 'settled');
    known.add(withRecord);
    expect(rename(run, from, withRuns)).toBe(false);
    expect(rename(run, from, withRecord)).toBe(false);
    expect([marked(withRuns), marked(withRecord)]).toEqual([false, false]);
    // Moving the runs there first makes it no less another chat's.
    createRunFactsSink(store).dispatcher.rekeyChat(from, withRuns);
    expect(rename(run, from, withRuns)).toBe(false);
    expect(marked(withRuns)).toBe(false);
  });

  it('is refused for a chat that is not the run’s', () => {
    const [mine, theirs, to] = [randomUUID(), randomUUID(), randomUUID()];
    const run = runOf(mine);
    runOf(theirs);
    expect(rename(run, theirs, to)).toBe(false);
  });
});

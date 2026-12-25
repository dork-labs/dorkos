/**
 * What work of an agent holds a move of it up (spec `space-computer-contract`
 * §9, W18), on a real run record: a live run anywhere, and on this Mac also
 * words in line, a launch under way and background work.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { createRunRecord, type RunRecord } from '../../index.js';
import { AgentWork } from '../agent-work.js';

const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const OTHER = '01KJXYKJYW4N8QGQ5W4GB6YA02';

let db: Db;
let record: RunRecord;
let work: AgentWork;
let rows: Set<string>;
let held: Set<string>;
let background: string[];

beforeEach(() => {
  db = createTestDb();
  record = createRunRecord(db, { epoch: 'home-boot', ownerHolds: () => true });
  rows = new Set();
  held = new Set();
  background = [];
  work = new AgentWork({
    liveRuns: () => record.store.liveRuns(),
    waitingRuns: () => record.store.waitingRuns(),
    agentOfChat: (sessionId) => (sessionId.startsWith('scout') ? AGENT : OTHER),
    rowExists: (id) => rows.has(id),
    holds: (id) => held.has(id),
    backgroundChats: () => background,
  });
});
afterEach(() => db.$client.close());

function run(chatKey: string, agentId?: string): string {
  return record.store.create({
    chatKey,
    status: 'queued',
    openedBy: 'caller',
    origin: null,
    ...(agentId ? { agentId } : {}),
  }).id;
}
const live = (id: string) =>
  db
    .update(turnRuns)
    .set({ status: 'running', ownerEpoch: 'home-boot' })
    .where(eq(turnRuns.id, id))
    .run();

describe('the work a move waits for', () => {
  it('is a live run of the agent, or of its chat when the run names no agent', () => {
    live(run('elsewhere-1', AGENT));
    expect([work.running(AGENT), work.running(OTHER)]).toEqual([true, false]);
    live(run('else-2'));
    expect(work.running(OTHER)).toBe(true);
  });

  it('is not a run that only waits, which goes wherever its agent runs', () => {
    run('scout-1');
    expect([work.running(AGENT), work.worksHere(AGENT)]).toEqual([false, false]);
  });

  it('is here a launch under way, words in this Mac’s line, or background work', () => {
    const id = run('scout-1');
    held.add(id);
    expect([work.worksHere(AGENT), work.worksHere(OTHER)]).toEqual([true, false]);
    held.clear();
    record.store.annotate(id, { queueMessageId: 'row-1' });
    expect(work.worksHere(AGENT)).toBe(false);
    rows.add('row-1');
    expect([work.worksHere(AGENT), work.worksHere(OTHER)]).toEqual([true, false]);
    rows.clear();
    background = ['scout-2'];
    expect([work.worksHere(AGENT), work.worksHere(OTHER)]).toEqual([true, false]);
  });
});

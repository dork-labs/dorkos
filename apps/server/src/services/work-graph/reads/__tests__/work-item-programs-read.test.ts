/**
 * Programs in `work-graph.work_item_chats` (DOR-5463), through the real mount: claims written by
 * the real program claim service through the real recorder, names read from the real key table by
 * the composition root's port. Security's visibility rows: the owner reads a program's span with
 * its name and its note; an agent, a caller nobody named and a program key read only the private
 * span (days, no note, no name); a removed key's span reads as a removed program; and no reader
 * ever sees a key's id or first characters.
 */
import { beforeEach, describe, expect, it, afterEach } from 'vitest';
import { apikey, eq } from '@dorkos/db';
import { ProgramClaimService } from '../../../conversations/claims/program-claim-service.js';
import { WorkClaimService } from '../../../conversations/claims/work-claim-service.js';
import { recordChatClaim, recordProgramClaim } from '../../index.js';
import { bind, get, invoke, SCOUT, stores, useWorkGraphReads } from './work-graph-reads-fixture.js';
import { installProgramReach } from '../../../../lib/program-reach/program-reach.js';
import { everyKeyReachesAll } from '../../../../lib/program-reach/__tests__/program-fixture.js';

// Spec right, setup changes (§8.7): these lists are the person's for an `own` key; this file reads as a key with `all`.
beforeEach(() => everyKeyReachesAll());
afterEach(() => installProgramReach(null));

useWorkGraphReads();

const NIGHTLY = { accountId: 'owner-1', keyId: 'kNightlyRecord0000000000000001' };
const DAY = '2026-11-29';

let now: number;
let programs: ProgramClaimService;

beforeEach(() => {
  now = Date.parse('2026-11-29T09:00:00.000Z');
  const at = new Date(now);
  stores.db
    .insert(apikey)
    .values({
      id: NIGHTLY.keyId,
      referenceId: NIGHTLY.accountId,
      key: 'hash-nightly',
      name: 'Nightly fixer',
      start: 'dork_ab',
      createdAt: at,
      updatedAt: at,
    })
    .run();
  programs = new ProgramClaimService({
    db: stores.db,
    now: () => now,
    liveKeys: () => new Set([NIGHTLY.keyId]),
    recordChange: recordProgramClaim,
    audit: () => {},
  });
});

/** A private chat that holds DOR-1, and the nightly program that holds it too. */
function plant(): void {
  bind('c-private', 'private');
  new WorkClaimService({ db: stores.db, now: () => now, recordChange: recordChatClaim }).claim(
    SCOUT.id,
    'c-private',
    'DOR-1'
  );
  now += 60_000;
  programs.claim(NIGHTLY, { kind: 'ticket', id: 'DOR-1' }, 'fixing the login loop');
}

const PROGRAM_SPAN = {
  relation: 'claims',
  holder: 'program',
  program: { name: 'Nightly fixer', removed: false },
  note: 'fixing the login loop',
  claimedAt: '2026-11-29T09:01:00.000Z',
  startDay: DAY,
  endedAt: null,
  endDay: null,
  endedBy: null,
};

describe('a program’s span', () => {
  it('reads to the owner with the program’s name and note, beside the chat’s', async () => {
    plant();
    const res = await get('/api/work-items/chats?ref=DOR-1');
    expect(res.status).toBe(200);
    expect(res.body.spans).toEqual([
      {
        relation: 'claims',
        holder: 'chat',
        chatId: 'c-private',
        claimedAt: '2026-11-29T09:00:00.000Z',
        startDay: DAY,
        endedAt: null,
        endDay: null,
        endedBy: null,
      },
      PROGRAM_SPAN,
    ]);
  });

  it.each([
    ['an agent', () => get('/api/work-items/chats?ref=DOR-1', 'ranger')],
    [
      'a caller nobody named (`dorkos call`)',
      () => invoke('work-graph.work_item_chats', { ref: 'DOR-1' }),
    ],
    ['a program key, with login on', () => get('/api/work-items/chats?ref=DOR-1', 'api-key')],
  ])('reads to %s as the private span only: days, no note, no name', async (_who, read) => {
    plant();
    const res = await read();
    expect(res.status).toBe(200);
    // The private chat's span and the program's read the same, so they are one row.
    expect(res.body.spans).toEqual([{ relation: 'claims', startDay: DAY, endDay: null }]);
    const text = JSON.stringify(res.body);
    for (const leak of ['Nightly', 'fixing', NIGHTLY.keyId, 'dork_ab', 'program'])
      expect(text).not.toContain(leak);
  });

  it('reads to the owner as a removed program once its key is gone, never as nothing', async () => {
    plant();
    stores.db.delete(apikey).where(eq(apikey.id, NIGHTLY.keyId)).run();
    now += 60_000;
    programs.endForKey(NIGHTLY.keyId);
    const res = await get('/api/work-items/chats?ref=DOR-1');
    expect(res.body.spans.at(-1)).toEqual({
      ...PROGRAM_SPAN,
      program: { name: null, removed: true },
      note: null,
      endedAt: '2026-11-29T09:02:00.000Z',
      endDay: DAY,
      endedBy: 'released',
    });
  });

  it('never shows the owner a key’s first characters for a key with no name', async () => {
    stores.db.update(apikey).set({ name: null }).where(eq(apikey.id, NIGHTLY.keyId)).run();
    plant();
    const res = await get('/api/work-items/chats?ref=DOR-1');
    expect(res.body.spans.at(-1).program).toEqual({ name: 'Program', removed: false });
    expect(JSON.stringify(res.body)).not.toContain('dork_ab');
  });
});

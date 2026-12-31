/**
 * What a turn on another computer leaves on its chat outlives a restart of the
 * home (spec `space-computer-contract` §6.5; step W17): a later start in the
 * chat carries its marks until a clean turn starts.
 *
 * @vitest-environment node
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { eq, sessionBirthAllocations, sessionMetadata, turnRuns, type Db } from '@dorkos/db';
import { WRITTEN_MAX } from '@dorkos/shared/merged-holds';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import { refuseChatRows } from './chat-rows-refused.fixture.js';
import { CHAT, CLEAN, MESSAGE, TEAMMATE, boot, shutDown } from './remote-chat.fixture.js';
import '../../../__tests__/setup/reaches-a-turn.js';

afterEach(shutDown);

describe('a chat on another computer, after the home restarts', () => {
  it('carries a turn’s outside words on to the turn that follows', async () => {
    const db = createTestDb();
    const first = await boot(db);
    await first.reads(first.runs(CLEAN));
    const after = await boot(db);
    expect(after.wakes()).toEqual({ outsider: true });
  });

  it('carries a teammate’s limit on to the turn that follows', async () => {
    const db = createTestDb();
    const first = await boot(db);
    first.runs({ ...MESSAGE, permissionCeiling: first.teammateLimit });
    const after = await boot(db);
    expect(after.carryOn()).toMatchObject({ permissionCeiling: after.teammateLimit });
    expect(after.wakes()).toEqual({ teammate: TEAMMATE });
  });

  it('marks nothing once a clean turn started since', async () => {
    const db = createTestDb();
    const first = await boot(db);
    first.runs({ ...MESSAGE, permissionCeiling: first.teammateLimit });
    await first.reads(first.runs(CLEAN));
    first.runs(CLEAN);
    const after = await boot(db);
    expect(after.wakes()).toEqual({});
    expect(after.marksOf(after.runs(MESSAGE))).toEqual({});
    expect(after.marksOf(after.opens())).toEqual({});
  });

  it('marks another chat’s message, a turn its runtime opens, and a start on this computer', async () => {
    const db = createTestDb();
    const first = await boot(db);
    await first.reads(first.runs(CLEAN));
    // A turn that is no clean start stands between, so the last run is not where the mark began.
    first.runs({ ...CLEAN, attempt: 2 });
    const after = await boot(db);
    expect(after.marksOf(after.runs(MESSAGE))).toEqual({ outsider: true });
    const opened = after.opens();
    expect(after.marksOf(opened)).toEqual({ outsider: true });
    expect(after.withHeldChatMark(CHAT, {})).toEqual({ carriedMarks: { outsider: true } });
  });

  it('marks a schedule’s turn, and leaves a room’s own to its posts', async () => {
    const db = createTestDb();
    const first = await boot(db);
    await first.reads(first.runs(CLEAN));
    const after = await boot(db);
    const schedule = { origin: { kind: 'schedule' } } as Partial<TurnStartRequest>;
    expect(after.marksOf(after.runs(schedule))).toEqual({ outsider: true });
    const room = { origin: { kind: 'room' } } as Partial<TurnStartRequest>;
    expect(after.marksOf(after.runs(room))).toEqual({});
    expect(after.wakes()).toEqual({ outsider: true });
  });

  it('keeps no run’s mark its chat could not keep, and both once it is told again', async () => {
    const db = createTestDb();
    const first = await boot(db);
    const run = first.runs(CLEAN);
    const allow = refuseChatRows(db);
    await expect(first.reads(run)).rejects.toMatchObject({ name: 'MarkNotKeptError' });
    expect(first.marksOf(run)).toEqual({});
    expect(() => first.sends({ ...MESSAGE, permissionCeiling: 'runtime-default' })).toThrow();
    allow();
    db.update(turnRuns).set({ status: 'settled' }).run();
    await first.reads(run);
    const after = await boot(db);
    expect(after.marksOf(run)).toEqual({ outsider: true });
    expect(after.wakes()).toEqual({ outsider: true });
  });

  it('reads a mark its row could not keep on the last run, until a clean turn', async () => {
    const db = createTestDb();
    const first = await boot(db);
    first.runs(CLEAN);
    expect(first.keepsOnRun()).toBe(true);
    const after = await boot(db);
    expect(after.marksOf(after.runs(MESSAGE))).toEqual({ outsider: true });
    expect(after.marksOf(after.runs(CLEAN))).toEqual({});
    await Promise.resolve();
    expect(after.wakes()).toEqual({});
  });

  it('reads it on a turn cancelled after it was sent, with none seen to start', async () => {
    const db = createTestDb();
    const first = await boot(db);
    first.ends(first.sends(CLEAN));
    expect(first.keepsOnRun()).toBe(true);
    const after = await boot(db);
    expect(after.marksOf(after.runs(MESSAGE))).toEqual({ outsider: true });
    expect(after.marksOf(after.runs(CLEAN))).toEqual({});
    await Promise.resolve();
    expect(after.wakes()).toEqual({});
  });

  it('never lends a limit the chat’s earlier turn on this computer had', async () => {
    const db = createTestDb();
    const first = await boot(db);
    first.record.noteChatTurn(CHAT, { asks: 'never', reach: 'everything' } as never, undefined);
    await first.reads(first.runs(CLEAN));
    expect(first.carryOn()).toMatchObject({ permissionCeiling: 'runtime-default' });
    const after = await boot(db);
    expect(after.carryOn()).toMatchObject({ permissionCeiling: 'runtime-default' });
  });

  it('carries the mark to a turn here before any restart, until a free turn', async () => {
    const held = { asks: 'always', reach: 'workspace', outsider: true } as never;
    const home = await boot(createTestDb());
    await home.reads(home.runs(CLEAN));
    const marked = { permissionCeiling: 'runtime-default', carriedMarks: { outsider: true } };
    expect(home.carryOn()).toMatchObject(marked);
    // A held turn that carries the chat on here leaves the hold as it is, never its own limit.
    const own = { asks: 'always', reach: 'workspace' };
    home.record.noteChatTurn(CHAT, held, {
      continuationHold: true,
      permissionCeiling: own,
    } as never);
    expect(home.carryOn()).toMatchObject(marked);
    home.record.noteChatTurn(CHAT, { asks: 'never', reach: 'everything' } as never, undefined);
    expect(home.carryOn()).toEqual({ continues: true });
  });

  it('marks what DorkOS starts after contact was lost, and never the person’s own message', async () => {
    const db = createTestDb();
    const first = await boot(db);
    const lost = first.sends(CLEAN);
    expect(first.started(lost, 'caller')).toBe(true);
    first.losesContact();
    expect(first.endingOf(lost)).toBe('lost_contact');
    expect(first.wakes()).toEqual({ outsider: true });
    const after = await boot(db);
    expect(after.wakes()).toEqual({ outsider: true });
    const schedule = { origin: { kind: 'schedule' } } as Partial<TurnStartRequest>;
    expect(after.marksOf(after.runs(schedule))).toEqual({ outsider: true });
    expect(after.marksOf(after.runs(MESSAGE))).toEqual({ outsider: true });
    expect(after.marksOf(after.runs(CLEAN))).toEqual({});
    await Promise.resolve();
    expect(after.wakes()).toEqual({});
  });

  it('keeps a teammate’s limit from a turn there over the free turn that ran here before it', async () => {
    const home = await boot(createTestDb());
    await home.ranHere();
    home.runs({ ...MESSAGE, permissionCeiling: home.teammateLimit });
    expect(home.carryOn()).toMatchObject({ permissionCeiling: home.teammateLimit });
    // The next free turn here is the chat's latest again.
    await home.ranHere();
    expect(home.carryOn()).toEqual({ continues: true });
  });

  it('keeps that limit once too many chats ran there to note each one', async () => {
    // Purpose (Security): fails if a chat whose note was dropped runs on under no limit.
    const home = await boot(createTestDb());
    await home.ranHere();
    home.runs({ ...MESSAGE, permissionCeiling: home.teammateLimit });
    for (let n = 0; n < WRITTEN_MAX; n++) {
      home.record.raiseChatRow(`chat-other-${n}`, { teammate: TEAMMATE });
    }
    expect(home.record.teammatesRaisedElsewhere(CHAT)).toBe('unknown');
    expect(home.carryOn()).toMatchObject({ permissionCeiling: home.teammateLimit });
    // A free turn here clears the chat's row, so nothing holds it any more.
    await home.ranHere();
    expect(home.carryOn()).toEqual({ continues: true });
    // Fills the whole cap, a write per chat: seconds, on a busy machine.
  }, 30_000);

  it('leaves a run out of contact live while its chat cannot keep the mark', async () => {
    const db = createTestDb();
    const home = await boot(db);
    const lost = home.sends(CLEAN);
    const allow = refuseChatRows(db);
    home.losesContact();
    expect(home.endingOf(lost)).toBeNull();
    allow();
    home.losesContact();
    expect(home.endingOf(lost)).toBe('lost_contact');
    expect(home.wakes()).toEqual({ outsider: true });
  });

  it('carries on under both the chat’s limit and the start’s own, whichever is stricter', async () => {
    const saved = { asks: 'always', reach: 'workspace' };
    const kept = { asks: 'never', reach: 'read' };
    const held = { asks: 'never', reach: 'everything', outsider: true } as never;
    const boundOf = (db: Db, id: string) => {
      const row = db.select().from(turnRuns).where(eq(turnRuns.id, id)).get()!;
      return (JSON.parse(row.permissionCeiling!) as { permissionCeiling: unknown })
        .permissionCeiling;
    };
    const resume = {
      origin: { kind: 'resume' },
      permissionCeiling: saved,
      continues: true,
    } as unknown as Partial<TurnStartRequest>;

    // The chat's latest turn ran here, held, with a limit that is known.
    const db = createTestDb();
    const here = await boot(db);
    here.record.noteChatTurn(CHAT, held, { permissionCeiling: kept } as never);
    let after = await boot(db);
    let run = after.runs(resume);
    expect(boundOf(db, run)).toEqual([saved, kept]);
    expect(after.marksOf(run)).toEqual({ outsider: true });

    // A turn on the other computer then read outside words, so the known limit is not enough.
    await after.reads(run);
    after = await boot(db);
    run = after.runs(resume);
    expect(boundOf(db, run)).toEqual([saved, 'runtime-default']);
    expect(after.marksOf(run)).toEqual({ outsider: true });

    // Nothing kept on the chat leaves the start's own.
    after.runs(CLEAN);
    await Promise.resolve();
    after = await boot(db);
    run = after.runs(resume);
    expect(boundOf(db, run)).toEqual(saved);
    expect(after.marksOf(run)).toEqual({});
  });

  it('marks a chat whose birth still waits for its first turn', async () => {
    const db = createTestDb();
    const first = await boot(db);
    db.insert(sessionMetadata)
      .values({ sessionId: CHAT, runtime: null, createdAt: new Date().toISOString() })
      .onConflictDoNothing()
      .run();
    db.insert(sessionBirthAllocations)
      .values({
        sessionId: CHAT,
        version: 1,
        createdAt: new Date().toISOString(),
        sourceKind: 'internal',
        internalSource: { kind: 'server-mint', owner: 'todo-turn', mintedSessionId: CHAT },
      })
      .run();
    first.runs({ ...MESSAGE, permissionCeiling: 'runtime-default' });
    await first.reads(first.runs(MESSAGE));
    const after = await boot(db);
    expect(after.wakes()).toEqual({ outsider: true });
  });

  it('keeps the marks when the clean turn never started, or its own start was held', async () => {
    const db = createTestDb();
    const first = await boot(db);
    await first.reads(first.runs(CLEAN));
    first.runs({ ...CLEAN, permissionCeiling: 'runtime-default' });
    first.ends(first.sends(CLEAN));
    const after = await boot(db);
    expect(after.wakes()).toEqual({ outsider: true });
  });

  it('keeps a mark an ended turn reports after a clean turn started', async () => {
    const db = createTestDb();
    const first = await boot(db);
    const earlier = first.runs(CLEAN);
    first.runs(CLEAN);
    await first.reads(earlier);
    const after = await boot(db);
    expect(after.wakes()).toEqual({ outsider: true });
  });

  it('never takes a room turn carried on for a clean one', async () => {
    const db = createTestDb();
    const first = await boot(db);
    const cut = first.runs(CLEAN);
    const room = { origin: { kind: 'room' }, continues: true } as Partial<TurnStartRequest>;
    const carriedOn = first.sends(room);
    await first.reads(cut);
    expect(first.started(carriedOn, 'caller')).toBe(true);
    first.ends(carriedOn);
    const after = await boot(db);
    expect(after.wakes()).toEqual({ outsider: true });
    expect(after.marksOf(after.runs(room))).toEqual({ outsider: true });
  });

  it('counts marks that cannot be read as marked, on the run and on the chat', async () => {
    const db = createTestDb();
    const first = await boot(db);
    await first.reads(first.runs(CLEAN));
    const clean = first.sends(CLEAN);
    db.update(turnRuns).set({ marks: 'not json' }).where(eq(turnRuns.id, clean)).run();
    expect(first.started(clean, 'caller')).toBe(true);
    first.ends(clean);
    const after = await boot(db);
    expect(after.wakes()).toEqual({ outsider: true });

    const other = createTestDb();
    const home = await boot(other);
    home.runs({ ...MESSAGE, permissionCeiling: home.teammateLimit });
    other.$client.exec(`UPDATE session_metadata SET last_turn_teammates = 'not json'`);
    const later = await boot(other);
    expect(later.carryOn()).toMatchObject({ permissionCeiling: 'runtime-default' });
    expect(later.marksOf(later.runs(MESSAGE))).toMatchObject({ outsider: true });
  });
});

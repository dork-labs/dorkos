/**
 * What a turn on another computer leaves on its chat outlives a restart of the
 * home (spec `space-computer-contract` §6.5; step W17): a later start in the
 * chat carries its marks until a clean turn starts. Each "boot" is a fresh copy
 * of the modules over the same database, through the real hand-over and facts.
 *
 * @vitest-environment node
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ulid } from 'ulidx';
import { createTestDb } from '@dorkos/test-utils/db';
import { eq, sessionBirthAllocations, sessionMetadata, turnRuns, type Db } from '@dorkos/db';
import { WRITTEN_MAX } from '@dorkos/shared/merged-holds';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';
import { refuseChatRows } from './chat-rows-refused.fixture.js';
import '../../../__tests__/setup/reaches-a-turn.js';

const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const COMPUTER = 'cmp-otter';
const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const TEAMMATE = [{ roomId: 'room-ops', authorId: 'author-priya' }];

/** A person's own message, typed in the chat. */
const CLEAN = {
  origin: { kind: 'interactive' },
  launcher: { kind: 'person' },
  chatBox: { window: 'window-made-up' },
} as Partial<TurnStartRequest>;

/** Another chat's message. */
const MESSAGE = { origin: { kind: 'chat-message' } } as Partial<TurnStartRequest>;

/** An API key's limit, as its turn starts with it. */
const KEY = { asks: 'when-risky', reach: 'edit', byKey: true } as const;
const BY_KEY = { ...MESSAGE, permissionCeiling: KEY } as Partial<TurnStartRequest>;

/** A new home process over `db`: nothing in memory, the same rows. */
async function boot(db: Db) {
  vi.resetModules();
  const record = await import('../../../services/core/turn-power/chat-row/chat-turn-record.js');
  const { ceilingForCarryOn } =
    await import('../../../services/core/turn-power/carry-on-ceiling.js');
  const { handedKeyLimit } =
    await import('../../../services/core/turn-power/chat-row/chat-key-limit.js');
  const { withHeldChatMark } = await import('../../../services/core/turn-power/held-chat-mark.js');
  const { ceilingCarrying } = await import('../../../services/core/turn-power/turn-marks.js');
  const { ranUnder } =
    await import('../../../services/core/turn-power/__tests__/teammate-turn.fixture.js');
  const { installRunRecord } = await import('../../../services/runs/index.js');
  const { addOutsiderMark } = await import('../../../services/runs/turn-levels/run-marks.js');
  const { runMarksOf } = await import('../../../services/runs/remote-runs/run-bounds.js');
  const { createRemoteFacts } = await import('../../../services/runs/remote-runs/remote-facts.js');
  const { ChatComputerBindings } =
    await import('../../../services/runs/remote-runs/chat-bindings.js');
  const { remoteRunOwner } = await import('../../../services/runs/wire-receipts/remote-owner.js');
  const { RemoteLeases } = await import('../../../services/runs/remote-runs/remote-lease.js');
  const { runStartSources } = await import('../remote-hand-over.js');
  const { endRemoteRunsOutOfContact } = await import('../remote-lost-contact.js');
  const { remoteFactPorts } = await import('../remote-fact-ports.js');

  record.setChatTurnRecordDb(db);
  const store = installRunRecord(db, { epoch: ulid(), ownerHolds: () => true });
  const remote = runStartSources(db, {} as never).remote!;
  const facts = createRemoteFacts(
    store,
    () => {},
    remoteFactPorts(db, () => null),
    { itemsOf: () => [] }
  );
  const from = { hostId: HOST, bootId: BOOT };
  const bindings = new ChatComputerBindings(db);
  if (!bindings.get(CHAT)) {
    bindings.bind({
      sessionId: CHAT,
      hostId: HOST,
      agentId: AGENT,
      runtimeType: 'codex',
      boundAt: new Date().toISOString(),
    });
  }

  const started = (runId: string, openedBy: 'caller' | 'runtime') =>
    facts.apply(
      {
        kind: 'started',
        runId,
        sessionId: CHAT,
        runtime: 'codex',
        runtimeTurnRef: 1,
        openedBy,
      } as never,
      from
    );

  /** The home sends a start in the chat to the computer. */
  function sends(over: Partial<TurnStartRequest>): string {
    const run = store.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
    const moved = store.move(run, 'starting', { ownerEpoch: remoteRunOwner(HOST, BOOT) });
    const request = {
      runId: run.id,
      attempt: 1,
      sessionId: CHAT,
      agentId: AGENT,
      content: 'Go on.',
      wireOrigin: 'chat',
      tier: 'owner',
      ...over,
    } as TurnStartRequest;
    remote.startOf(moved, request, COMPUTER);
    return run.id;
  }

  const marksOf = (runId: string) => runMarksOf(store.frozen, runId);
  const ends = (runId: string) =>
    db
      .update(turnRuns)
      .set({ status: 'settled', ending: 'completed', endedAt: new Date().toISOString() })
      .where(eq(turnRuns.id, runId))
      .run();

  return {
    record,
    withHeldChatMark,
    started,
    sends,
    marksOf,
    ends,
    teammateLimit: ceilingCarrying({ teammate: TEAMMATE })!,
    /** The bound a turn DorkOS starts on its own in the chat takes. */
    carryOn: () => ceilingForCarryOn(CHAT),
    /** A free turn of the owner's here, on this computer. */
    ranHere: () => ranUnder(CHAT),
    /** What work the chat starts elsewhere takes from its latest turn. */
    hands: () => handedKeyLimit(CHAT),
    /** A whole turn there: sent, started, ended. */
    runs(over: Partial<TurnStartRequest>): string {
      const id = sends(over);
      expect(started(id, 'caller')).toBe(true);
      ends(id);
      return id;
    },
    /** The computer reports that a run read outside words. */
    async reads(runId: string) {
      addOutsiderMark(store, runId);
      await Promise.resolve();
    },
    /** A lease's whole length passes with no word from the computer. */
    losesContact() {
      let now = 0;
      const leases = new RemoteLeases(() => now);
      for (const run of store.liveRuns()) leases.ensure(run.id, 0);
      now = 24 * 3_600_000;
      endRemoteRunsOutOfContact(leases);
    },
    endingOf: (runId: string) => store.get(runId)?.ending ?? null,
    /** The computer's runtime opens a turn by itself. */
    opens(): string {
      const id = ulid();
      expect(started(id, 'runtime')).toBe(true);
      return id;
    },
    /** DorkOS carries the chat on by itself: the marks its start is kept with. */
    wakes() {
      const id = sends({ origin: { kind: 'resume' }, ...ceilingForCarryOn(CHAT) } as never);
      ends(id);
      return marksOf(id);
    },
  };
}

afterEach(async () => {
  (
    await import('../../../services/core/turn-power/chat-row/chat-turn-record.js')
  ).setChatTurnRecordDb(undefined);
  (await import('../../../services/runs/index.js')).uninstallRunRecord();
  vi.resetModules();
});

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

describe('the limit of a key whose turn ran on another computer', () => {
  it('holds the turn that carries the chat on, before and after a restart', async () => {
    const db = createTestDb();
    const first = await boot(db);
    // An earlier free turn here says nothing about the turn there.
    await first.ranHere();
    first.runs(BY_KEY);
    await Promise.resolve();
    for (const home of [first, await boot(db)]) {
      expect(home.carryOn()).toEqual({ permissionCeiling: KEY, continues: true });
      expect(home.hands()).toEqual(KEY);
      // Carrying it on keeps the limit for the turn after.
      expect(home.wakes()).toEqual({});
      await Promise.resolve();
      expect(home.carryOn()).toMatchObject({ permissionCeiling: KEY });
    }
    const after = await boot(db);
    after.runs({ origin: { kind: 'resume' }, ...after.carryOn() } as never);
    await Promise.resolve();
    expect((await boot(db)).carryOn()).toMatchObject({ permissionCeiling: KEY });
  });

  it('stays while its turn waits in line and a person’s starts, across a restart', async () => {
    const db = createTestDb();
    const home = await boot(db);
    const waits = eq(turnRuns.id, home.sends(BY_KEY));
    db.update(turnRuns).set({ status: 'queued', ownerEpoch: null }).where(waits).run();
    home.runs(CLEAN);
    await Promise.resolve();
    for (const now of [home, await boot(db)]) expect(now.hands()).toEqual(KEY);
  });

  it('stays beside the hold when that turn read outside words', async () => {
    const db = createTestDb();
    const first = await boot(db);
    await first.reads(first.runs(BY_KEY));
    for (const home of [first, await boot(db)]) {
      const { permissionCeiling, carriedMarks } = home.carryOn();
      expect(permissionCeiling).toEqual(expect.arrayContaining(['runtime-default', KEY]));
      expect(carriedMarks).toEqual({ outsider: true });
      expect(home.hands()).toEqual(KEY);
    }
  });

  it.each([
    ['a person’s message', CLEAN],
    ['another chat’s message', MESSAGE],
  ])('ends when %s starts a turn there, not when it is sent', async (_who, start) => {
    const db = createTestDb();
    const first = await boot(db);
    first.runs(BY_KEY);
    const next = first.sends(start);
    await Promise.resolve();
    expect(first.hands()).toEqual(KEY);
    expect(first.started(next, 'caller')).toBe(true);
    await Promise.resolve();
    expect(first.carryOn()).toEqual({ continues: true });
    expect((await boot(db)).carryOn()).toEqual({ continues: true });
  });

  it('ends when a free turn starts on this computer', async () => {
    const db = createTestDb();
    const first = await boot(db);
    first.runs(BY_KEY);
    await Promise.resolve();
    await first.ranHere();
    expect(first.carryOn()).toEqual({ continues: true });
    expect((await boot(db)).carryOn()).toEqual({ continues: true });
  });

  it('follows the limit of a turn that started here to a turn there', async () => {
    const db = createTestDb();
    const first = await boot(db);
    first.record.noteChatTurn(CHAT, KEY, { permissionCeiling: KEY } as never);
    await first.reads(first.runs({ ...MESSAGE, permissionCeiling: KEY }));
    expect((await boot(db)).hands()).toEqual(KEY);
    first.runs(CLEAN);
    await Promise.resolve();
    expect((await boot(db)).carryOn()).toEqual({ continues: true });
  });

  it('is kept as the turn is sent, or nothing is sent', async () => {
    const db = createTestDb();
    const home = await boot(db);
    const allow = refuseChatRows(db);
    expect(() => home.sends(BY_KEY)).toThrow();
    allow();
    db.update(turnRuns).set({ status: 'settled' }).run();
    // Its start is never seen, and the home restarts.
    home.ends(home.sends(BY_KEY));
    for (const now of [home, await boot(db)]) {
      expect(now.carryOn()).toMatchObject({ permissionCeiling: KEY });
    }
  });

  it('leaves no limit after a turn of a person, an agent or a key at Full', async () => {
    const db = createTestDb();
    const full = { asks: 'never', reach: 'everything' };
    const home = await boot(db);
    for (const start of [CLEAN, MESSAGE, { ...MESSAGE, permissionCeiling: full }]) {
      home.runs(start as Partial<TurnStartRequest>);
      await Promise.resolve();
      expect(home.carryOn()).toEqual({ continues: true });
      expect(home.hands()).toBeUndefined();
    }
    expect((await boot(db)).carryOn()).toEqual({ continues: true });
  });
});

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
import { eq, turnRuns, type Db } from '@dorkos/db';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';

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

/** A new home process over `db`: nothing in memory, the same rows. */
async function boot(db: Db) {
  vi.resetModules();
  const record = await import('../../../services/core/turn-power/chat-row/chat-turn-record.js');
  const { ceilingForCarryOn } =
    await import('../../../services/core/turn-power/carry-on-ceiling.js');
  const { withHeldChatMark } = await import('../../../services/core/turn-power/held-chat-mark.js');
  const { ceilingCarrying } = await import('../../../services/core/turn-power/turn-marks.js');
  const { installRunRecord } = await import('../../../services/runs/index.js');
  const { addOutsiderMark } = await import('../../../services/runs/turn-levels/run-marks.js');
  const { runMarksOf } = await import('../../../services/runs/remote-runs/run-bounds.js');
  const { createRemoteFacts } = await import('../../../services/runs/remote-runs/remote-facts.js');
  const { ChatComputerBindings } =
    await import('../../../services/runs/remote-runs/chat-bindings.js');
  const { remoteRunOwner } = await import('../../../services/runs/wire-receipts/remote-owner.js');
  const { runStartSources } = await import('../remote-hand-over.js');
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

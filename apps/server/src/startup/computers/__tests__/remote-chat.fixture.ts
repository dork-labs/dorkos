/**
 * A home whose chat runs on another computer. Each "boot" is a fresh copy of the modules over the
 * same database, through the real hand-over and facts.
 */
import { expect, vi } from 'vitest';
import { ulid } from 'ulidx';
import { eq, turnRuns, type Db } from '@dorkos/db';
import type { TurnStartRequest } from '@dorkos/shared/turn-port';

export const CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';
const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YA01';
const COMPUTER = 'cmp-otter';
const HOST = 'dork:host:01KJXYKJYW4N8QGQ5W4GB6YH01';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
export const TEAMMATE = [{ roomId: 'room-ops', authorId: 'author-priya' }];

/** A person's own message, typed in the chat. */
export const CLEAN = {
  origin: { kind: 'interactive' },
  launcher: { kind: 'person' },
  chatBox: { window: 'window-made-up' },
} as Partial<TurnStartRequest>;

/** Another chat's message. */
export const MESSAGE = { origin: { kind: 'chat-message' } } as Partial<TurnStartRequest>;

/** An API key's limit, as its turn starts with it. */
export const KEY = { asks: 'when-risky', reach: 'edit', byKey: true } as const;
export const BY_KEY = { ...MESSAGE, permissionCeiling: KEY } as Partial<TurnStartRequest>;

/** A new home process over `db`: nothing in memory, the same rows. */
export async function boot(db: Db) {
  vi.resetModules();
  const record = await import('../../../services/core/turn-power/chat-row/chat-turn-record.js');
  const { ceilingForCarryOn } =
    await import('../../../services/core/turn-power/carry-on-ceiling.js');
  const { handedKeyLimit } =
    await import('../../../services/core/turn-power/chat-row/chat-key-limit.js');
  const { withHeldChatMark } = await import('../../../services/core/turn-power/held-chat-mark.js');
  const { ceilingCarrying } = await import('../../../services/core/turn-power/turn-marks.js');
  const { markRunningTurnOutsider } =
    await import('../../../services/core/turn-power/turn-levels.js');
  const { ranUnder } =
    await import('../../../services/core/turn-power/__tests__/teammate-turn.fixture.js');
  const { installRunRecord } = await import('../../../services/runs/index.js');
  const { addOutsiderMark, markLastRun } =
    await import('../../../services/runs/turn-levels/run-marks.js');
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
    /** The chat reads outside words through this home. */
    readsHere: () => markRunningTurnOutsider(CHAT),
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
    /** The chat read outside words, and its row could not keep the mark. */
    keepsOnRun: () => markLastRun(store, CHAT),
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

/** Forget the last boot, so the next test starts with none. */
export async function shutDown(): Promise<void> {
  (
    await import('../../../services/core/turn-power/chat-row/chat-turn-record.js')
  ).setChatTurnRecordDb(undefined);
  (await import('../../../services/runs/index.js')).uninstallRunRecord();
  vi.resetModules();
}

/**
 * What a marked beat raised keeps its mark (spec `fewer-asks` §8.2.1): a held room raise is judged
 * again when it sends, a note reaches only the owner's own chat, and a beat with no record of its
 * mark counts as unknown, never as clean. Over a real database with a fake clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '@dorkos/test-utils/db';
import { heartbeatBeats, type Db } from '@dorkos/db';
import type { AdapterBinding } from '@dorkos/shared/relay-schemas';
import { resolveWorkingHours } from '@dorkos/shared/working-hours';
import { HeartbeatStore } from '../../heartbeat-store.js';
import { RaiseStore } from '../raise-store.js';
import { BeatOutbox } from '../../outbox.js';
import { createDeliveries, type DeliveryDeps } from '../../heartbeat-adapters.js';
import type { BeatAgent } from '../../beat-runner.js';

/** Monday 23:00 in New York, outside working hours. */
const MONDAY_11PM = Date.parse('2026-10-13T03:00:00Z');
/** Tuesday 09:00 in New York. */
const TUESDAY_9AM = Date.parse('2026-10-13T13:00:00Z');
const HOURS = resolveWorkingHours({ timezone: 'America/New_York', workingHours: null });
const juno: BeatAgent = { id: 'agent-juno', name: 'Juno', runtime: 'doe', projectPath: '/a/juno' };

let db: Db;
let store: HeartbeatStore;

beforeEach(() => {
  vi.useFakeTimers({ now: MONDAY_11PM });
  db = createTestDb();
  store = new HeartbeatStore(db);
});
afterEach(() => {
  vi.useRealTimers();
});

/** A beat row, marked, clean, or from before marks were kept. */
function beat(id: string, marked: 0 | 1 | null): void {
  store.insertBeat({
    id,
    agentId: juno.id,
    startedAt: '2026-10-13T02:00:00Z',
    kind: 'pulse',
    wake: 'timer',
  });
  db.update(heartbeatBeats).set({ marked }).run();
}

describe("a beat's mark on its row", () => {
  it('reads marked, clean, or unknown for a beat with no record or no row', () => {
    store.insertBeat({
      id: 'b-on',
      agentId: juno.id,
      startedAt: 'x',
      kind: 'pulse',
      wake: 'timer',
    });
    store.insertBeat({
      id: 'b-off',
      agentId: juno.id,
      startedAt: 'x',
      kind: 'pulse',
      wake: 'timer',
    });
    store.markBeat('b-on');
    expect(store.beatsMark(['b-off'])).toBe('clean');
    expect(store.beatsMark(['b-off', 'b-on'])).toBe('marked');
    expect(store.beatsMark(['b-off', 'b-gone'])).toBe('unknown');
    db.update(heartbeatBeats).set({ marked: null }).run();
    expect(store.beatsMark(['b-off'])).toBe('unknown');
    expect(store.beatsMark([])).toBe('clean');
  });
});

describe('a held room raise, judged again when it sends', () => {
  let teamOnly: boolean;
  let refused: ReturnType<typeof vi.fn>;
  let postFromTool: ReturnType<typeof vi.fn>;

  /** The outbox over the real delivery seam, with a room whose members can change. */
  function outbox(): BeatOutbox {
    refused = vi.fn();
    postFromTool = vi.fn(() => ({ id: 'entry-room' }));
    const deps = {
      db,
      rooms: {
        postFromTool,
        workSpace: () => ({ private: true }),
        teamForReads: () => (teamOnly ? {} : null),
      },
      roomAuthors: { resolveAgent: () => ({ id: 'author-juno' }) },
      notifyDm: undefined,
      relay: () => undefined,
      turnMarks: { refused },
    } as unknown as DeliveryDeps;
    const ways = createDeliveries(deps, (id) => id === 'acct-owner');
    let ids = 0;
    return new BeatOutbox({
      store,
      raises: new RaiseStore(db),
      managerOf: () => 'acct-owner',
      chainPersonOf: () => 'acct-owner',
      isAgent: (id) => id.startsWith('agent-'),
      presenceOf: () => ({ hours: HOURS, away: null }),
      ...ways,
      // The room reaches the owner directly, so the raise waits for their hours.
      roomReachesPerson: () => true,
      agentOf: () => juno,
      enabled: () => true,
      mintId: () => `row-${++ids}`,
    });
  }

  /** Raise into a team-only room at night, let a guest in, then send in the morning. */
  async function raiseThenGuest(beatId: string): Promise<void> {
    teamOnly = true;
    const box = outbox();
    await box.accept({
      agent: juno,
      beatId,
      chatSessionId: 'beat-chat',
      raises: [{ text: 'Invoices are late.', rung: 'room', roomId: 'r-1' }],
    });
    expect(postFromTool).not.toHaveBeenCalled();
    teamOnly = false;
    vi.setSystemTime(TUESDAY_9AM);
    await box.tick();
  }

  it('drops a marked raise when the room has gained a guest, with the refusal', async () => {
    beat('b-marked', 1);
    await raiseThenGuest('b-marked');
    expect(postFromTool).not.toHaveBeenCalled();
    expect(refused).toHaveBeenCalledWith(expect.anything(), { rung: 'room' });
    // Dropped at once: no retry posts it later.
    vi.setSystemTime(TUESDAY_9AM + 2 * 60 * 60_000);
    expect(store.dueOutbox(new Date(Date.now()).toISOString())).toEqual([]);
  });

  it('treats a raise from before marks were kept as marked', async () => {
    beat('b-old', null);
    await raiseThenGuest('b-old');
    expect(postFromTool).not.toHaveBeenCalled();
  });

  it('sends a clean raise in the same case', async () => {
    beat('b-clean', 0);
    await raiseThenGuest('b-clean');
    expect(postFromTool).toHaveBeenCalledTimes(1);
    expect(postFromTool.mock.calls[0]![2]).not.toHaveProperty('carriesOutsider');
    expect(refused).not.toHaveBeenCalled();
  });

  it('names the chats its beats ran in, for its readers’ records', async () => {
    beat('b-clean', 0);
    store.setBeatChat('b-clean', 'chat-night');
    teamOnly = true;
    await raiseThenGuest('b-clean');
    expect(postFromTool.mock.calls[0]![2]).toMatchObject({ recordOf: ['chat-night'] });
    expect(postFromTool.mock.calls[0]![2]).not.toHaveProperty('callerSessionId');
  });

  it('posts a marked raise into a room still team-only with its mark kept', async () => {
    beat('b-marked', 1);
    teamOnly = true;
    const box = outbox();
    await box.accept({
      agent: juno,
      beatId: 'b-marked',
      chatSessionId: 'beat-chat',
      raises: [{ text: 'Invoices are late.', rung: 'room', roomId: 'r-1' }],
    });
    vi.setSystemTime(TUESDAY_9AM);
    await box.tick();
    expect(postFromTool).toHaveBeenCalledTimes(1);
    expect(postFromTool.mock.calls[0]![2]).toMatchObject({ carriesOutsider: true });
  });
});

describe("a marked beat's note", () => {
  /** A Telegram binding for Juno, its chat's kind, and whether its other end is an approver. */
  function relay(kind: 'private' | 'group', approver: boolean) {
    const publish = vi.fn(async () => ({ deliveredTo: 1 }));
    const binding = {
      id: '00000000-0000-4000-8000-000000000001',
      adapterId: 'tg-1',
      agentId: juno.id,
      platformChatType: kind,
      canInitiate: true,
      enabled: true,
    } as unknown as AdapterBinding;
    return {
      publish,
      deps: {
        isRelayEnabled: () => true,
        relayCore: { publish },
        bindingStore: { getAll: () => [binding] },
        bindingRouter: {
          getSessionsByBinding: () => [
            { scope: 'chat' as const, chatId: '555', sessionId: 's-1', lastActivityAt: 1 },
          ],
        },
        adapterManager: {
          listAdapters: () => [
            {
              config: {
                id: 'tg-1',
                type: 'telegram',
                config: { approverAllowlist: approver ? '555' : '' },
              },
            },
          ],
        },
      },
    };
  }

  /** Juno's note over the real delivery seam, with no in-app DM to fall back to. */
  function note(kind: 'private' | 'group', approver: boolean, marked: boolean) {
    const refused = vi.fn();
    const { publish, deps: relayDeps } = relay(kind, approver);
    const ways = createDeliveries(
      {
        db,
        rooms: {} as never,
        roomAuthors: {} as never,
        notifyDm: undefined,
        relay: () => relayDeps,
        turnMarks: { refused },
      },
      (id) => id === 'acct-owner'
    );
    return {
      publish,
      refused,
      sent: ways.deliverNote(juno, 'acct-owner', 'Invoices are late.', marked),
    };
  }

  it('reaches a group only from a clean beat', async () => {
    const clean = note('group', true, false);
    await clean.sent;
    expect(clean.publish).toHaveBeenCalledTimes(1);
    const marked = note('group', true, true);
    // Refused for good, never moved to another chat a later reader would take as clean.
    expect(await marked.sent).toMatchObject({ ok: false, final: true });
    expect(marked.publish).not.toHaveBeenCalled();
    expect(marked.refused).toHaveBeenCalledWith(expect.anything(), { rung: 'note' });
  });

  it("goes to the owner's own one-to-one chat, and to no one else's", async () => {
    const owner = note('private', true, true);
    await owner.sent;
    expect(owner.publish).toHaveBeenCalledTimes(1);
    const someone = note('private', false, true);
    await someone.sent;
    expect(someone.publish).not.toHaveBeenCalled();
    expect(someone.refused).toHaveBeenCalledTimes(1);
  });
});

describe("a marked beat's words in the owner's DorkOS DM", () => {
  let dmPosts: Array<{ text: string; bound: unknown }>;
  /** The chats each DM named as its writers. */
  let writers: unknown[];
  let roomFails: boolean;
  /** The relay runs, with no chat linked to it. */
  let relayRuns: boolean;

  /** The outbox over the real delivery seam, with an in-app DM that records how it posted. */
  function outbox(): BeatOutbox {
    dmPosts = [];
    writers = [];
    const relayDeps = {
      isRelayEnabled: () => true,
      relayCore: { publish: vi.fn() },
      bindingStore: { getAll: () => [] },
      bindingRouter: { getSessionsByBinding: () => [] },
      adapterManager: { listAdapters: () => [] },
    };
    const deps = {
      db,
      rooms: {
        postFromTool: () => {
          if (roomFails) throw new Error('the room refused the post');
          return { id: 'entry-room' };
        },
        workSpace: () => ({ private: true }),
        teamForReads: () => ({}),
      },
      roomAuthors: { resolveAgent: () => ({ id: 'author-juno' }) },
      notifyDm: {
        rooms: {
          createRoom: () => ({ id: 'dm-owner' }),
          post: (
            _room: string,
            _viewer: unknown,
            input: { text: string; recordOf?: unknown },
            _u: unknown,
            bound: unknown
          ) => {
            dmPosts.push({ text: input.text, bound });
            writers.push(input.recordOf);
            return { id: `dm-${dmPosts.length}` };
          },
          workSpace: () => ({ private: true }),
        },
        authors: { resolveAgent: () => ({ id: 'author-juno' }) },
        mesh: { getProjectPath: () => '/a/juno', get: () => ({ name: 'Juno' }) },
        operatorAuthorId: () => 'author-owner',
        logger: { warn: () => undefined },
      },
      relay: (): unknown => (relayRuns ? { ...relayDeps, notifyDm: deps.notifyDm } : undefined),
      turnMarks: { refused: vi.fn() },
    };
    let ids = 0;
    return new BeatOutbox({
      store,
      raises: new RaiseStore(db),
      managerOf: () => 'acct-owner',
      chainPersonOf: () => 'acct-owner',
      isAgent: (id) => id.startsWith('agent-'),
      presenceOf: () => ({ hours: HOURS, away: null }),
      ...createDeliveries(deps as unknown as DeliveryDeps, (id) => id === 'acct-owner'),
      roomReachesPerson: () => false,
      agentOf: () => juno,
      enabled: () => true,
      mintId: () => `row-${++ids}`,
    });
  }

  /** Hand one raise from this beat at night, and deliver it in the morning. */
  async function raise(beatId: string, rung: 'dm' | 'note' | 'room'): Promise<void> {
    const box = outbox();
    await box.accept({
      agent: juno,
      beatId,
      chatSessionId: 'beat-chat',
      raises: [{ text: 'Invoices are late.', rung, ...(rung === 'room' ? { roomId: 'r-1' } : {}) }],
    });
    vi.setSystemTime(TUESDAY_9AM);
    await box.tick();
  }

  const MARKED = { marks: { outsider: true } };

  beforeEach(() => {
    roomFails = false;
    relayRuns = false;
  });

  it('keeps the mark on a DM raise', async () => {
    beat('b-marked', 1);
    await raise('b-marked', 'dm');
    expect(dmPosts).toEqual([{ text: 'Invoices are late.', bound: MARKED }]);
  });

  it('keeps the mark on a note that falls back to the DM', async () => {
    beat('b-marked', 1);
    await raise('b-marked', 'note');
    expect(dmPosts).toEqual([{ text: 'Invoices are late.', bound: MARKED }]);
  });

  it('keeps the mark on a refused room post moved to a DM', async () => {
    beat('b-marked', 1);
    roomFails = true;
    await raise('b-marked', 'room');
    expect(dmPosts.at(-1)?.bound).toEqual(MARKED);
  });

  it.each([
    ['dm', false],
    ['note', false],
    ['note', true],
  ] as const)(
    'names every beat’s chat for its reader’s record, and one it lost as unknown (%s, relay on: %s)',
    async (rung, relayOn) => {
      relayRuns = relayOn;
      for (const id of ['b-one', 'b-two', 'b-gone']) beat(id, 0);
      store.setBeatChat('b-one', 'chat-monday');
      store.setBeatChat('b-two', 'chat-tuesday');
      const box = outbox();
      for (const beatId of ['b-one', 'b-two', 'b-gone'])
        await box.accept({
          agent: juno,
          beatId,
          chatSessionId: 'beat-chat',
          raises: [{ text: `From ${beatId}.`, rung }],
        });
      db.delete(heartbeatBeats).where(eq(heartbeatBeats.id, 'b-gone')).run();
      vi.setSystemTime(TUESDAY_9AM);
      await box.tick();
      expect(writers).toEqual([['chat-monday', 'chat-tuesday', undefined]]);
    }
  );

  it('leaves a clean beat’s DM clean', async () => {
    beat('b-clean', 0);
    await raise('b-clean', 'dm');
    expect(dmPosts).toEqual([{ text: 'Invoices are late.', bound: undefined }]);
  });
});

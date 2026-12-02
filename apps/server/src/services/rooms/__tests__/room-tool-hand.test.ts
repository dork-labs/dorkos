/**
 * The service half of the room tool hand (room-participation spec §10.2, §10.3,
 * and the E16b reversal recorded in ADR 260814-195522).
 *
 * Everything here is driven through the REAL service, store, author registry and
 * trigger dispatcher — only the turn runner stands in, because the alternative is
 * a model call. That matters most for two claims: that a tool post inherits the
 * live cascade rather than minting a fresh one, and that an agent which has
 * already spoken deliberately does not also get its narration posted.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import type { RoomEntry, RoomWithRoster } from '@dorkos/shared/room-schemas';
import type { AuthorRegistry } from '../author-registry.js';
import type { RoomService } from '../room-service.js';
import type { RoomStore } from '../room-store.js';
import {
  agentLookupFor,
  createRoomHarness,
  outcomeRunner,
  scriptedRunner,
  settleUntil,
  type ScriptedTurnRunner,
  viewerOf,
} from './room-test-harness.js';

const agents = agentLookupFor({
  '/agents/ana': { name: 'ana', displayName: 'Ana', responseMode: 'always' },
  '/agents/bo': { name: 'bo', displayName: 'Bo', responseMode: 'mention-only' },
});

describe('the room tool hand', () => {
  let service: RoomService;
  let store: RoomStore;
  let authors: AuthorRegistry;
  let runner: ScriptedTurnRunner;
  let channel: RoomWithRoster;
  let human: string, ownerViewer: ReturnType<typeof createRoomHarness>['viewer'];
  let ana: string;
  let bo: string;
  /** Sweep the message index, so what has been posted is findable. */
  let index: () => Promise<void>;

  /** Wire a harness whose runner answers with `reply`, and open a channel in it. */
  function harness(runnerOverride?: ScriptedTurnRunner): void {
    ({
      service,
      store,
      authors,
      runner,
      human,
      indexMessages: index,
      viewer: ownerViewer,
    } = createRoomHarness({
      agents,
      runner: runnerOverride ?? scriptedRunner(() => null),
    }));
    channel = service.createRoom(
      { kind: 'channel', title: 'Backend', members: [], agentPaths: ['/agents/ana', '/agents/bo'] },
      ownerViewer
    );
    ana = authors.resolveAgent('/agents/ana', 'Ana').id;
    bo = authors.resolveAgent('/agents/bo', 'Bo').id;
  }

  beforeEach(() => {
    harness();
  });

  /** Everything Ana has said in the channel, oldest first. */
  function anaSaid(): string[] {
    return store
      .listEntries(channel.id, { limit: 50 })
      .filter((entry) => entry.authorId === ana)
      .map((entry) => entry.body.text);
  }

  // ── RP6: post_to_room ───────────────────────────────────────────────────

  describe('postFromTool', () => {
    it('writes a post through the guarded path, addressing whoever it names', () => {
      const entry = service.postFromTool(channel.id, viewerOf(service, ana), {
        authorId: ana,
        text: 'the migration is running, @bo',
      });

      expect(entry.body.text).toBe('the migration is running, @bo');
      expect(entry.mentions).toEqual([bo]);
      expect(store.listEntries(channel.id, { limit: 10 }).at(-1)?.id).toBe(entry.id);
    });

    it('lands in a direct message, because a reply is nobody’s message any more', () => {
      // §2.6 refused this while a turn's own text was posted for it: the agent
      // was unambiguously addressed, answering was obligatory, and a posting
      // verb added nothing but a second way to fail. Every clause of that is
      // gone (spec §D3, completed by DOR-2099), and a reply into a human's DM
      // triggers nobody, so nothing about it can loop.
      const dm = service.createRoom(
        { kind: 'dm', title: 'Ana', members: [], agentPaths: ['/agents/ana'] },
        ownerViewer
      );

      const entry = service.postFromTool(dm.id, viewerOf(service, ana), {
        authorId: ana,
        text: 'hello',
      });

      expect(entry.body.text).toBe('hello');
      expect(store.listEntries(dm.id, { limit: 10 }).map((line) => line.id)).toEqual([entry.id]);
    });

    it('refuses a room the agent is not a member of, the way a missing room refuses', () => {
      const private_ = service.createRoom(
        { kind: 'channel', title: 'Private', members: [], agentPaths: ['/agents/bo'] },
        ownerViewer
      );

      expect(() =>
        service.postFromTool(private_.id, viewerOf(service, ana), { authorId: ana, text: 'hi' })
      ).toThrow(expect.objectContaining({ code: 'ROOM_NOT_FOUND' }));
      expect(() =>
        service.postFromTool('room_nope', viewerOf(service, ana), { authorId: ana, text: 'hi' })
      ).toThrow(expect.objectContaining({ code: 'ROOM_NOT_FOUND' }));
    });

    it('lands a thread reply under the entry it names', () => {
      const root = service.post(channel.id, ownerViewer, { authorId: human, text: 'ship it?' });

      const reply = service.postFromTool(channel.id, viewerOf(service, ana), {
        authorId: ana,
        text: 'not yet',
        replyTo: root.id,
      });

      expect(reply.threadRootEntryId).toBe(root.id);
    });

    it('inherits the live cascade mid-turn instead of minting a fresh one', async () => {
      // Ana answers by posting through the tool from inside her own turn, which
      // is the shape `activeTurnFor` exists for.
      let posted: RoomEntry | undefined;
      harness(
        outcomeRunner((request) => {
          posted = service.postFromTool(request.room.id, viewerOf(service, request.authorId), {
            authorId: request.authorId,
            text: 'looking',
          });
          return { text: null };
        })
      );

      const asked = service.post(channel.id, ownerViewer, {
        authorId: human,
        text: '@ana status?',
      });
      await settleUntil(() => posted !== undefined, 'Ana posted through the tool');

      expect(posted?.cascadeRoot).toBe(asked.cascadeRoot);
      expect(posted?.cascadeDepth).toBe(1);
    });

    it('is pre-spent at the ceiling when the agent has no turn running', () => {
      const entry = service.postFromTool(channel.id, viewerOf(service, ana), {
        authorId: ana,
        text: 'heads up',
      });

      // `deriveCascade` stamps an un-provenanced agent post at the ceiling under
      // its own root, so nothing downstream of it is triggered.
      expect(entry.cascadeRoot).toBe(entry.id);
      expect(entry.cascadeDepth).toBe(3);
    });

    it('suppresses the turn narration when the agent already spoke deliberately', async () => {
      harness(
        outcomeRunner((request) => {
          service.postFromTool(request.room.id, viewerOf(service, request.authorId), {
            authorId: request.authorId,
            text: 'deployed — logs look clean',
          });
          return { text: 'I posted the deploy note into the channel.' };
        })
      );

      service.post(channel.id, ownerViewer, { authorId: human, text: '@ana deploy please' });
      await service.triggersIdle();

      const said = store
        .listEntries(channel.id, { limit: 20 })
        .filter((entry) => entry.authorId === ana)
        .map((entry) => entry.body.text);
      expect(said).toEqual(['deployed — logs look clean']);
    });

    it('suppresses only the answer it was spoken for, never the next one', async () => {
      // The RP8 shape this guards: a claim can outlive the answer it was taken
      // for, so a mark left standing would swallow a SECOND answer nobody had
      // spoken for. Ana posts by hand while answering A; her answer to B — a
      // separate turn, with no tool call in it — must still land.
      let turns = 0;
      harness(
        scriptedRunner((request) => {
          turns += 1;
          if (turns === 1) {
            service.postFromTool(request.room.id, viewerOf(service, request.authorId), {
              authorId: request.authorId,
              text: 'looking at it now',
            });
            return null;
          }
          return 'and here is the answer to the second one';
        })
      );

      service.post(channel.id, ownerViewer, { authorId: human, text: '@ana first question' });
      await service.triggersIdle();
      service.post(channel.id, ownerViewer, { authorId: human, text: '@ana second question' });
      await service.triggersIdle();

      expect(anaSaid()).toEqual(['looking at it now', 'and here is the answer to the second one']);
    });

    it('does not swallow a late answer it was not spoken for', async () => {
      // The other half of the same claim-lifetime risk. Nothing calls the tool
      // here at all; the turn simply outruns the room's wait, and the answer
      // that lands afterwards must still be posted.
      let land: (() => void) | undefined;
      const landed = new Promise<void>((resolve) => {
        land = resolve;
      });
      const slow: ScriptedTurnRunner = outcomeRunner((request) => ({
        text: null,
        late: landed.then(() => {
          slow.sayInRoom(request, 'sorry — took a while');
          return { text: null, waitedMs: 1_000 };
        }),
      }));
      harness(slow);

      service.post(channel.id, ownerViewer, { authorId: human, text: '@ana slow question' });
      await settleUntil(() => land !== undefined, 'the turn went late');
      land?.();
      await settleUntil(() => anaSaid().length > 0, 'the late answer was posted');

      expect(anaSaid()[0]).toContain('sorry — took a while');
    });

    it('suppresses a late answer the agent DID speak for, which is one thought', async () => {
      // Same turn, same thought: the agent put its words in front of the reader
      // by hand and its narration landed late. One message, not two.
      let land: (() => void) | undefined;
      const landed = new Promise<void>((resolve) => {
        land = resolve;
      });
      harness(
        outcomeRunner((request) => {
          service.postFromTool(request.room.id, viewerOf(service, request.authorId), {
            authorId: request.authorId,
            text: 'deployed — logs look clean',
          });
          return {
            text: null,
            late: landed.then(() => ({ text: 'I posted the deploy note.', waitedMs: 1_000 })),
          };
        })
      );

      service.post(channel.id, ownerViewer, { authorId: human, text: '@ana deploy please' });
      await settleUntil(() => anaSaid().length > 0, 'the tool post landed');
      land?.();
      await service.triggersIdle();

      expect(anaSaid()).toEqual(['deployed — logs look clean']);
    });

    it('keeps the greeter quiet when an aside turn spoke for itself', async () => {
      // An offer turn that reached for `post_to_room` has already spoken, and
      // the greeter adds nothing to it: the narration below reaches nobody.
      harness(
        outcomeRunner((request) => {
          service.postFromTool(request.room.id, viewerOf(service, request.authorId), {
            authorId: request.authorId,
            text: 'want me to open the PR?',
          });
          return { text: 'I asked them in the channel.' };
        })
      );
      const about = service.post(channel.id, ownerViewer, {
        authorId: human,
        text: 'back at my desk',
      });

      await service.askAside({
        roomId: channel.id,
        authorId: ana,
        aboutEntryId: about.id,
        prompt: 'anything worth offering?',
      });

      expect(anaSaid()).toEqual(['want me to open the PR?']);
    });

    it('leaves nothing in the room when an aside turn used no tool', async () => {
      // The other half of the D12 reversal: the greeter no longer posts what an
      // offer turn wrote back, so a turn that narrated an offer and never called
      // the tool made no offer at all — and, because nobody asked for the turn,
      // it makes no notice either.
      harness(outcomeRunner(() => ({ text: 'want me to open the PR?' })));
      const about = service.post(channel.id, ownerViewer, {
        authorId: human,
        text: 'back at my desk',
      });

      await service.askAside({
        roomId: channel.id,
        authorId: ana,
        aboutEntryId: about.id,
        prompt: 'anything worth offering?',
      });

      expect(anaSaid()).toEqual([]);
      expect(store.listEntries(channel.id, { limit: 20 }).map((e) => e.kind)).toEqual(['post']);
    });

    it('still posts the turn narration when the agent used no tool', async () => {
      harness(scriptedRunner(() => 'on it'));

      service.post(channel.id, ownerViewer, { authorId: human, text: '@ana deploy please' });
      await service.triggersIdle();

      const said = store
        .listEntries(channel.id, { limit: 20 })
        .filter((entry) => entry.authorId === ana)
        .map((entry) => entry.body.text);
      expect(said).toEqual(['on it']);
    });
  });

  // ── RP7: history ────────────────────────────────────────────────────────

  describe('readHistory', () => {
    it('returns the room newest-first, capped by the caller"s limit', () => {
      for (const text of ['one', 'two', 'three']) {
        service.post(channel.id, ownerViewer, { authorId: human, text });
      }

      const page = service.readHistory(channel.id, viewerOf(service, ana), { limit: 2 });

      expect(page.map((entry) => entry.body.text)).toEqual(['three', 'two']);
    });

    it('clamps a limit above the cap to exactly the cap', () => {
      // 201 entries, and the assertion is an equality. `<= 200` over a room with
      // five messages in it is true whether or not anything clamps — a test that
      // certifies the cap and could never see it removed.
      for (let n = 0; n < 201; n += 1) {
        service.post(channel.id, ownerViewer, { authorId: human, text: `line ${n}` });
      }

      expect(() =>
        service.readHistory(channel.id, viewerOf(service, ana), { limit: 10_000 })
      ).not.toThrow();
      expect(
        service.readHistory(channel.id, viewerOf(service, ana), { limit: 10_000 })
      ).toHaveLength(200);
    });

    it('cannot read below the seq the agent joined at', () => {
      const late = service.createRoom(
        { kind: 'channel', title: 'Late', members: [], agentPaths: [] },
        ownerViewer
      );
      const before = service.post(late.id, ownerViewer, {
        authorId: human,
        text: 'said before ana arrived',
      });
      service.addMember(late.id, ownerViewer, { agentPath: '/agents/ana' });
      const after = service.post(late.id, ownerViewer, {
        authorId: human,
        text: 'said after ana arrived',
      });

      const seen = service
        .readHistory(late.id, viewerOf(service, ana), { limit: 50 })
        .map((entry) => entry.id);

      expect(seen).toContain(after.id);
      expect(seen).not.toContain(before.id);
    });

    it('answers a room it is not in exactly as it answers a room that does not exist', () => {
      const private_ = service.createRoom(
        { kind: 'channel', title: 'Private', members: [], agentPaths: ['/agents/bo'] },
        ownerViewer
      );

      const outsider = (): unknown =>
        service.readHistory(private_.id, viewerOf(service, ana), { limit: 5 });
      const missing = (): unknown =>
        service.readHistory('room_nope', viewerOf(service, ana), { limit: 5 });

      expect(outsider).toThrow(expect.objectContaining({ code: 'ROOM_NOT_FOUND' }));
      expect(missing).toThrow(expect.objectContaining({ code: 'ROOM_NOT_FOUND' }));
    });

    it('refuses the owner in a room they can see but have not joined', () => {
      // The one caller `requireVisibleRoom` does NOT already refuse: the owner
      // sees every room on the install, and seeing a room is not being in it.
      // Reading a room's log is a membership, and the answer is the same
      // `ROOM_NOT_FOUND` a stranger gets, because a room id is not a capability.
      const {
        service: solo,
        authors: soloAuthors,
        human: owner,
        viewer,
      } = createRoomHarness({ agents });
      const priya = soloAuthors.human('priya').id;
      const theirs = solo.createRoom(
        { kind: 'channel', title: 'Theirs', members: [], agentPaths: [] },
        viewerOf(solo, priya)
      );
      solo.post(theirs.id, viewerOf(solo, priya), { authorId: priya, text: 'mine' });

      expect(() => solo.readHistory(theirs.id, viewer, { limit: 5 })).toThrow(
        expect.objectContaining({ code: 'ROOM_NOT_FOUND' })
      );
    });

    it('narrows to one thread when asked', () => {
      const root = service.post(channel.id, ownerViewer, {
        authorId: human,
        text: 'thread opener',
      });
      service.post(channel.id, ownerViewer, {
        authorId: human,
        text: 'in the thread',
        replyTo: root.id,
      });
      service.post(channel.id, ownerViewer, { authorId: human, text: 'top level again' });

      const thread = service.readHistory(channel.id, viewerOf(service, ana), {
        limit: 50,
        threadRootEntryId: root.id,
      });

      expect(thread.map((entry) => entry.body.text)).toEqual(['in the thread']);
    });
  });

  describe('searchHistory', () => {
    it('matches word stems through the shipped index, best first', async () => {
      service.post(channel.id, ownerViewer, {
        authorId: human,
        text: 'the migration is DOGGED by locks',
      });
      service.post(channel.id, ownerViewer, {
        authorId: human,
        text: 'nothing to do with animals',
      });
      await index();

      const hits = service.searchHistory(channel.id, viewerOf(service, ana), {
        query: 'dogs',
        limit: 10,
      });

      expect(hits.map((entry) => entry.body.text)).toEqual(['the migration is DOGGED by locks']);
    });

    it('cannot find anything said before the agent joined', async () => {
      const late = service.createRoom(
        { kind: 'channel', title: 'Late', members: [], agentPaths: [] },
        ownerViewer
      );
      service.post(late.id, ownerViewer, { authorId: human, text: 'kubernetes rollout notes' });
      service.addMember(late.id, ownerViewer, { agentPath: '/agents/ana' });
      service.post(late.id, ownerViewer, { authorId: human, text: 'kubernetes rollout finished' });
      await index();

      const hits = service.searchHistory(late.id, viewerOf(service, ana), {
        query: 'kubernetes',
        limit: 10,
      });

      expect(hits.map((entry) => entry.body.text)).toEqual(['kubernetes rollout finished']);
    });

    it('answers a room it is not in exactly as it answers a room that does not exist', async () => {
      const private_ = service.createRoom(
        { kind: 'channel', title: 'Private', members: [], agentPaths: ['/agents/bo'] },
        ownerViewer
      );
      service.post(private_.id, ownerViewer, { authorId: human, text: 'secret kubernetes plan' });
      await index();

      expect(() =>
        service.searchHistory(private_.id, viewerOf(service, ana), {
          query: 'kubernetes',
          limit: 5,
        })
      ).toThrow(expect.objectContaining({ code: 'ROOM_NOT_FOUND' }));
      expect(() =>
        service.searchHistory('room_nope', viewerOf(service, ana), {
          query: 'kubernetes',
          limit: 5,
        })
      ).toThrow(expect.objectContaining({ code: 'ROOM_NOT_FOUND' }));
    });

    it('narrows to one thread when asked', async () => {
      const root = service.post(channel.id, ownerViewer, { authorId: human, text: 'deploy plan' });
      service.post(channel.id, ownerViewer, {
        authorId: human,
        text: 'deploy blocked on migration',
        replyTo: root.id,
      });
      service.post(channel.id, ownerViewer, {
        authorId: human,
        text: 'deploy done at the top level',
      });
      await index();

      const hits = service.searchHistory(channel.id, viewerOf(service, ana), {
        query: 'deploy',
        limit: 10,
        threadRootEntryId: root.id,
      });

      expect(hits.map((entry) => entry.body.text)).toEqual(['deploy blocked on migration']);
    });

    it('clamps a limit above the cap to exactly the cap', async () => {
      // 201 matches, so `toBeLessThanOrEqual(200)` could not pass by accident on
      // a room with nothing in it — the shape the reviewer caught in the read
      // tool's own clamp test.
      for (let n = 0; n < 201; n += 1) {
        service.post(channel.id, ownerViewer, { authorId: human, text: `kubernetes rollout ${n}` });
      }
      await index();

      expect(
        service.searchHistory(channel.id, viewerOf(service, ana), {
          query: 'kubernetes',
          limit: 10_000,
        })
      ).toHaveLength(200);
    });

    it('finds nothing for a query with no word in it, rather than throwing', async () => {
      service.post(channel.id, ownerViewer, { authorId: human, text: 'kubernetes' });
      await index();

      expect(
        service.searchHistory(channel.id, viewerOf(service, ana), { query: '"" NEAR(', limit: 5 })
      ).toEqual([]);
    });
  });

  // ── The reaction reversal ───────────────────────────────────────────────

  describe('agents may react', () => {
    it('lets an agent put an emoji on a message', async () => {
      const entry = service.post(channel.id, ownerViewer, {
        authorId: human,
        text: 'shipping today',
      });
      // Past Ana's turn, so the room's 👀 receipt on the post is gone (DOR-2823).
      await service.triggersIdle();

      expect(
        service.toggleReaction(channel.id, entry.id, viewerOf(service, ana), '👍').reacted
      ).toBe(true);
      expect(service.reactionsFor(channel.id, entry.id)).toEqual([
        { emoji: '👍', authorIds: [ana], firstAt: expect.any(String) },
      ]);
    });

    it('writes no entry, spends no turn and triggers nobody', async () => {
      // No lead: this case is about a reaction, and a lead would answer the
      // unaddressed post (DOR-2823).
      service.updateRoom(channel.id, ownerViewer, { leadAuthorId: null });
      const entry = service.post(channel.id, ownerViewer, {
        authorId: human,
        text: 'shipping today',
      });
      const before = store.listEntries(channel.id, { limit: 50 }).length;
      runner.turns.length = 0;

      service.toggleReaction(channel.id, entry.id, viewerOf(service, ana), '🎉');
      await service.triggersIdle();

      expect(store.listEntries(channel.id, { limit: 50 })).toHaveLength(before);
      expect(runner.turns).toEqual([]);
    });

    it('lets an agent react as often as a person can — no hourly count (DOR-2739)', async () => {
      const entries = Array.from({ length: 40 }, (_, n) =>
        service.post(channel.id, ownerViewer, { authorId: human, text: `line ${n}` })
      );
      // Past Ana's turns, so the room's 👀 receipts on the posts are gone (DOR-2823).
      await service.triggersIdle();

      // Forty is twice the retired 20-an-hour ceiling: every one lands.
      for (const entry of entries) {
        expect(
          service.toggleReaction(channel.id, entry.id, viewerOf(service, ana), '👍').reacted
        ).toBe(true);
      }
      expect(service.reactionsFor(channel.id, entries[39]!.id)).toEqual([
        { emoji: '👍', authorIds: [ana], firstAt: expect.any(String) },
      ]);
    });

    it('still refuses an agent that is not a member of the room', () => {
      const private_ = service.createRoom(
        { kind: 'channel', title: 'Private', members: [], agentPaths: ['/agents/bo'] },
        ownerViewer
      );
      const entry = service.post(private_.id, ownerViewer, { authorId: human, text: 'private' });

      expect(() =>
        service.toggleReaction(private_.id, entry.id, viewerOf(service, ana), '👍')
      ).toThrow(expect.objectContaining({ code: 'ROOM_NOT_FOUND' }));
    });
  });
});

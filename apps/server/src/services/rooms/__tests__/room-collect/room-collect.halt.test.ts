/**
 * room-collect: halting and stopping one agent drop what was gathered; one clock across rooms.
 * The suite's full rationale is on `room-collect.fixtures.ts`.
 */
import { describe, it, expect } from 'vitest';
import { scriptedRunner, settleUntil, viewerOf } from '../room-test-harness.js';

import {
  ana,
  authors,
  DEBOUNCE_MS,
  heldRunner,
  human,
  notices,
  open,
  postsBy,
  room,
  runner,
  service,
  type HeldRunner,
} from './room-collect.fixtures.js';

describe('a room gathers a burst into one turn', () => {
  describe('halt', () => {
    it('drops the gathered messages as well as the running turns', async () => {
      const held = heldRunner();
      open(held, { debounceMs: DEBOUNCE_MS, maxEntries: 20 });

      service.post(room.id, viewerOf(service, human), {
        authorId: human,
        text: '@ana can you check the deploy?',
      });
      await settleUntil(() => held.holdsFor(ana) === 1, 'Ana mid-turn');
      // Held behind the claim — no window is counting for it at all — and it
      // would become Ana's next turn if the room were left alone.
      service.post(room.id, viewerOf(service, human), {
        authorId: human,
        text: '@ana and the migration?',
      });

      const stopped = await service.haltRoom(room.id, viewerOf(service, human));
      expect(stopped).toBe(1);
      expect(held.interrupted).toHaveLength(1);

      // The claim is gone, so nothing is holding the gathered message back — and
      // it still does not run, because the halt dropped it. `triggersIdle`
      // resolving at all is half the assertion: a dropped collection that kept
      // its accounting would never let the room settle.
      await service.triggersIdle();
      expect(runner.turns).toHaveLength(1);
      const halted = notices().filter((entry) => entry.body.notice === 'halted');
      expect(halted).toHaveLength(1);
    });

    it('drops the gathered messages BEFORE it releases any claim', async () => {
      // **The ordering, pinned with a runtime that takes its time stopping.**
      // Releasing a claim is what runs a held batch, so a halt that dropped the
      // buffers after the release loop would start those turns one macrotask
      // later — answering, seconds after Stop, exactly the messages the person
      // pressed it over.
      //
      // Two things make that reachable and neither is decoration. TWO agents,
      // so there is a second `await` inside the loop for the first agent's
      // resumed batch to fire during; and an `interrupt` that yields for real
      // rather than resolving on a microtask, because the resume rides a
      // `setTimeout(0)` and a loop that only awaits microtasks completes before
      // any macrotask runs — which would let a broken order pass.
      const held = heldRunner();
      const slow: HeldRunner = {
        ...held,
        async interrupt(request) {
          await new Promise((resolve) => setTimeout(resolve, 30));
          return held.interrupt(request);
        },
      };
      open(slow, { debounceMs: DEBOUNCE_MS, maxEntries: 20 }, ['/agents/ana', '/agents/bo']);
      const bo = authors.resolveAgent('/agents/bo', 'Bo').id;

      service.post(room.id, viewerOf(service, human), {
        authorId: human,
        text: '@ana @bo can you both look?',
      });
      await settleUntil(
        () => held.holdsFor(ana) === 1 && held.holdsFor(bo) === 1,
        'both agents mid-turn'
      );
      // One held message apiece, so either agent's release could start a turn.
      service.post(room.id, viewerOf(service, human), {
        authorId: human,
        text: '@ana and the migration?',
      });
      service.post(room.id, viewerOf(service, human), {
        authorId: human,
        text: '@bo and the cache?',
      });

      const stopped = await service.haltRoom(room.id, viewerOf(service, human));
      expect(stopped).toBe(2);

      // **Asserted the instant the halt returns, before anything is awaited.**
      // A resumed batch fires DURING the halt's own interrupt await, so by the
      // time this line runs a wrong order has already started the turn — and
      // asserting after `triggersIdle()` would meet it as a hang rather than as
      // a countable third turn.
      expect(runner.turns).toHaveLength(2);
      expect(runner.turns.map((turn) => turn.prompt)).toEqual([
        '@ana @bo can you both look?',
        '@ana @bo can you both look?',
      ]);

      // And it stays two: nothing is waiting to start.
      await service.triggersIdle();
      expect(runner.turns).toHaveLength(2);
    });

    it('drops a window that has not closed yet, so nothing answers a stopped room', async () => {
      // A gathering window is work the room is about to do. Leaving it would
      // answer, half a second later, the very messages the person pressed Stop
      // over.
      open(scriptedRunner(), { debounceMs: 60_000, maxEntries: 20 });

      service.post(room.id, viewerOf(service, human), {
        authorId: human,
        text: '@ana the build is red',
      });
      const stopped = await service.haltRoom(room.id, viewerOf(service, human));

      expect(stopped).toBe(0);
      await service.triggersIdle();
      expect(runner.turns).toEqual([]);
    });

    it('runs a normal turn for a message whose text is exactly "stop"', async () => {
      // **This test is the guard on the rule**, not a description of a feature.
      // Halting is a control action — a button and a route — and nothing
      // anywhere pattern-matches a message for it. In the Hermes loop incident
      // of 26 May 2026 an operator typed "you are in a loop, stop" and the bot
      // answered it as one more conversational turn; inferring the verb from
      // text would be that same failure wearing the opposite clothes, because
      // the model would then be the thing deciding whether to obey.
      //
      // `room-stopped-turns.test.ts` pins the same rule from the other side.
      const held = heldRunner();
      open(held, { debounceMs: DEBOUNCE_MS, maxEntries: 20 });

      service.post(room.id, viewerOf(service, human), {
        authorId: human,
        text: '@ana can you check the deploy?',
      });
      await settleUntil(() => held.holdsFor(ana) === 1, 'Ana mid-turn');
      service.post(room.id, viewerOf(service, human), { authorId: human, text: 'stop' });
      service.post(room.id, viewerOf(service, human), { authorId: human, text: '@ana stop' });
      held.release(ana);
      await settleUntil(() => runner.turns.length === 2, 'the ordinary next turn');

      // Not interrupted, not halted, and no notice — just another message.
      expect(held.interrupted).toEqual([]);
      expect(notices()).toHaveLength(0);
      expect(runner.turns[1].prompt).toBe('@ana stop');
      held.release(ana);
      await service.triggersIdle();
    });
  });

  describe('stopping one agent', () => {
    it('drops every batch that agent was waiting on, including one the cap already closed', async () => {
      // **Why `dropOne` hands back a LIST.** At a cap of one, two messages in a
      // tick leave two collections under one `(room, agent)` key: the cap takes
      // the first out of the map and parks it for a macrotask, and the second
      // opens a fresh one behind it. Both are turns this room has not taken and
      // both hold one of the dispatcher's in-flight credits, so a drop that
      // handed back only one would leak the other's — and `triggersIdle()` would
      // never resolve again. Its resolving here is half of this assertion.
      open(scriptedRunner(), { debounceMs: 60_000, maxEntries: 1 }, ['/agents/ana', '/agents/bo']);
      const bo = authors.resolveAgent('/agents/bo', 'Bo').id;
      service.post(room.id, viewerOf(service, human), {
        authorId: human,
        text: '@ana the build is red',
      });
      service.post(room.id, viewerOf(service, human), {
        authorId: human,
        text: '@ana and so is the deploy',
      });
      service.post(room.id, viewerOf(service, human), {
        authorId: human,
        text: '@bo what about the cache?',
      });

      expect(await service.haltAgent(room.id, ana, viewerOf(service, human))).toBe(0);

      // Bo was never stopped, so Bo's batch is still owed a turn — which is what
      // makes `triggersIdle` a real wait rather than a formality. Landing it is
      // also what proves the stop left another agent's collection alone.
      await settleUntil(() => runner.turns.length === 1, "Bo's own batch to run");
      await service.triggersIdle();

      expect(runner.turns.map((turn) => turn.authorId)).toEqual([bo]);
      expect(postsBy(ana)).toHaveLength(0);
    });
  });
});

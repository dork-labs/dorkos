/**
 * The one reach rule (`chat-reach.ts`, spec `one-wake-and-watchers` §4.6):
 * moving it out of `agent-send.ts` changes nothing `ctx.agent.send` allows, a
 * watch reaches those chats plus a scheduled run's chat and an agent's direct
 * chat (O14) and a beat's chat (§10.4 gap 4, its fires kept for the next
 * tick), and the computer face's refusal of a watcher's wake answers exactly
 * the rule's computer part for a wake but for a beat's chat, which it still
 * refuses. Every case runs over every launch origin, with and without a room,
 * and for each owner a chat can have.
 */
import { h, EXT, chat, quickTurn, settle } from './harness.js';
import { describe, expect, it } from 'vitest';
import {
  BEAT_KEPT_ORIGINS,
  MESSAGEABLE_ORIGINS,
  WAKE_ONLY_ORIGINS,
} from '@dorkos/shared/turn-port';
import { watcherWakeRefusal } from '../../../../session/turn-port/launch-reads.js';
import { mayAppReachChat } from '../../chat-reach.js';

/** Every launch origin a chat can carry, and none (a chat DorkOS can't place). */
const ORIGINS: (string | null)[] = [
  'interactive',
  'session-relay',
  'agent-launch',
  'chat-message',
  'extension-start',
  'extension-message',
  'account-handoff',
  'account-resume',
  'room',
  'schedule',
  'relay-binding',
  'agent-dm',
  'resume',
  'heartbeat',
  'test-harness',
  'connector-event',
  'outside-sender',
  'watcher-wake',
  null,
];

/** Who a chat belongs to: nobody, this mini app, another, by the start record or a kept chat. */
const OWNERS = ['none', 'mine-started', 'other-started', 'mine-kept', 'other-kept'] as const;

/**
 * `ctx.agent.send`'s rule as `agent-send.ts` wrote it inline before the move,
 * copied here unchanged: the oracle the moved rule must match.
 */
function allowedBefore(
  launchOrigin: string | null,
  roomBound: boolean,
  owner: string | null
): boolean {
  if (roomBound || launchOrigin === null || !MESSAGEABLE_ORIGINS.has(launchOrigin)) return false;
  const extensionKind = launchOrigin === 'extension-start' || launchOrigin === 'extension-message';
  return !((owner !== null && owner !== EXT) || (extensionKind && owner !== EXT));
}

/**
 * A watch's rule (O14, §10.4 gap 4): what a message may reach, and also a
 * scheduled run's chat, an agent's direct chat and a beat's chat, when no
 * room answers and no other mini app owns it.
 */
function wakeAllowed(
  launchOrigin: string | null,
  roomBound: boolean,
  owner: string | null
): boolean {
  if (allowedBefore(launchOrigin, roomBound, owner)) return true;
  const wakeOnly =
    launchOrigin !== null &&
    (WAKE_ONLY_ORIGINS.has(launchOrigin) || BEAT_KEPT_ORIGINS.has(launchOrigin));
  return wakeOnly && !roomBound && (owner === null || owner === EXT);
}

const CASES = ORIGINS.flatMap((launchOrigin) =>
  [false, true].flatMap((roomBound) => OWNERS.map((owner) => ({ launchOrigin, roomBound, owner })))
);

describe('one reach rule for a mini app', () => {
  it('lets ctx.agent.send reach exactly the chats it reached before, and a watch those plus O14’s two and a beat’s', async () => {
    const allowed = CASES.filter((c) =>
      allowedBefore(c.launchOrigin, c.roomBound, ownerOf(c.owner))
    );
    h.runtime.withScenarios(allowed.map(() => quickTurn()));
    for (const [i, c] of CASES.entries()) {
      const to = `chat-${i}`;
      const started = c.owner.endsWith('started') ? ownerOf(c.owner) : null;
      h.sessions.set(
        to,
        chat({ launchOrigin: c.launchOrigin, roomBound: c.roomBound, startedByExtension: started })
      );
      if (c.owner.endsWith('kept')) h.store.keepChat(ownerOf(c.owner)!, `agent-${i}`, to);
      const owner = ownerOf(c.owner);
      const before = allowedBefore(c.launchOrigin, c.roomBound, owner);
      // The moved rule, read directly, says the same.
      const facts = { bound: true, launchOrigin: c.launchOrigin, roomBound: c.roomBound, owner };
      expect(mayAppReachChat(EXT, facts) === null, JSON.stringify(c)).toBe(before);
      // A watch's register asks the service the same question, for a wake (P28, O14).
      const wake = wakeAllowed(c.launchOrigin, c.roomBound, owner);
      expect(mayAppReachChat(EXT, facts, 'wake') === null, JSON.stringify(c)).toBe(wake);
      expect((await h.service.reachOf(EXT, to)) === null, JSON.stringify(c)).toBe(wake);
      const send = h.service.send(EXT, { to, text: 'x', idempotencyKey: to });
      if (before) {
        await expect(send, JSON.stringify(c)).resolves.toMatchObject({ sessionId: to });
        h.projectors.push(to);
      } else {
        await expect(send, JSON.stringify(c)).rejects.toMatchObject({ code: 'not_allowed' });
      }
    }
    await settle();
  });

  it('refuses a chat nobody bound as not found, before anything else', () => {
    expect(
      mayAppReachChat(EXT, {
        bound: false,
        launchOrigin: 'interactive',
        roomBound: true,
        owner: 'x',
      })
    ).toBe('not_found');
  });

  it('answers what the computer face answers for a watcher’s wake, but for a beat’s chat', () => {
    for (const launchOrigin of ORIGINS) {
      for (const bound of [true, false]) {
        const registry = {
          getSessionBindings: (ids: readonly string[]) =>
            new Map(bound ? ids.map((id) => [id, {}] as const) : []),
          getSessionLaunchOrigin: () => launchOrigin,
        } as unknown as Parameters<typeof watcherWakeRefusal>[1];
        const face = watcherWakeRefusal(
          { origin: { kind: 'watcher-wake' }, sessionId: 'chat' },
          registry
        );
        // The rule's computer part alone: no room, and the chat is this app's own.
        const rule = mayAppReachChat(
          EXT,
          { bound, launchOrigin, roomBound: false, owner: EXT },
          'wake'
        );
        // The one difference: a beat's chat may hold a watch, but the computer
        // face still refuses to wake it (its fires are kept, never started).
        const beatKept = bound && launchOrigin !== null && BEAT_KEPT_ORIGINS.has(launchOrigin);
        if (beatKept) expect(rule, launchOrigin).toBeNull();
        const expected =
          rule === 'not_found'
            ? 'chat_not_found'
            : rule === 'not_reachable' || beatKept
              ? 'chat_not_reachable'
              : undefined;
        expect(face, `${launchOrigin} bound=${bound}`).toBe(expected);
      }
    }
  });
});

/** The mini app a case's owner names, or `null`. */
function ownerOf(owner: (typeof OWNERS)[number]): string | null {
  if (owner === 'none') return null;
  return owner.startsWith('mine') ? EXT : 'other-app';
}

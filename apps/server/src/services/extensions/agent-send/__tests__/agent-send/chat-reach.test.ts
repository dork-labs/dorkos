/**
 * The one reach rule (`chat-reach.ts`, spec `one-wake-and-watchers` §4.6):
 * moving it out of `agent-send.ts` changes nothing `ctx.agent.send` allows,
 * and the computer face's refusal of a watcher's wake answers exactly the
 * rule's computer part. Every case runs over every launch origin, with and
 * without a room, and for each owner a chat can have.
 */
import { h, EXT, chat, quickTurn, settle } from './harness.js';
import { describe, expect, it } from 'vitest';
import { MESSAGEABLE_ORIGINS } from '@dorkos/shared/turn-port';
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

const CASES = ORIGINS.flatMap((launchOrigin) =>
  [false, true].flatMap((roomBound) => OWNERS.map((owner) => ({ launchOrigin, roomBound, owner })))
);

describe('one reach rule for a mini app', () => {
  it('lets ctx.agent.send and a watch reach exactly the chats send reached before the move', async () => {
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
      // A watch's register asks the service the same question (P28, Security ask 3).
      expect((await h.service.reachOf(EXT, to)) === null, JSON.stringify(c)).toBe(before);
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

  it('answers what the computer face answers for a watcher’s wake', () => {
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
        const rule = mayAppReachChat(EXT, { bound, launchOrigin, roomBound: false, owner: EXT });
        const expected =
          rule === 'not_found'
            ? 'chat_not_found'
            : rule === 'not_reachable'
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

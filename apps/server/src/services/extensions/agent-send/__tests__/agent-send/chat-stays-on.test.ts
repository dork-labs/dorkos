import { h, EXT, build, chat, quickTurn, settle } from './harness.js';
import { describe, expect, it } from 'vitest';
import { getRunRecord } from '../../../../runs/index.js';

/** A made-up agent's Mesh id and home. */
const AGENT = '01KJXYKJYW4N8QGQ5W4GB6YM9J';
const HOME = '/agents/reviewer';

describe('ctx.agent.send — a chat that stays on the computer its agent left', () => {
  const send = (to: string, idempotencyKey: string) =>
    h.service.send(EXT, { to, text: 'Look at this.', idempotencyKey });
  /** What a refused send answered. */
  const refused = (to: string, key: string) =>
    send(to, key).then(
      (receipt) => ({ receipt }),
      ({ code, message }) => ({ code, message })
    );

  it('refuses a message to the chat, and a watch on it, and keeps nothing', async () => {
    h.service.stop();
    h.service = build({ staysOn: () => ({}) });
    expect(await refused(h.session, 'k')).toEqual({
      code: 'not_allowed',
      message: 'That chat takes no new messages. Send to its agent instead.',
    });
    expect(await h.service.reachOf(EXT, h.session)).toBe('not_reachable');
    expect(h.store.findByKey(EXT, 'k')).toBeNull();
    expect(getRunRecord()!.port.list(h.session)).toEqual([]);
  });

  it('answers an app that may not write there exactly as it does for any other chat', async () => {
    h.sessions.set('another-app', chat({ startedByExtension: 'someone-else' }));
    h.sessions.set('a-room', chat({ roomBound: true }));
    const targets = ['another-app', 'a-room', 'no-such-chat'];
    const answers = async (round: string) => {
      const all = [];
      for (const to of targets) {
        all.push([await refused(to, `${round}-${to}`), await h.service.reachOf(EXT, to)]);
      }
      return all;
    };
    const before = await answers('before');
    h.service.stop();
    h.service = build({ staysOn: () => ({}) });
    expect(await answers('after')).toEqual(before);
  });

  it('opens one new chat for messages to the agent, and keeps to it', async () => {
    h.agents.set(AGENT, HOME);
    h.sessions.set(h.session, chat({ agentPath: HOME }));
    h.store.keepChat(EXT, AGENT, h.session);
    h.runtime.withScenarios([quickTurn(), quickTurn(), quickTurn()]);
    h.service.stop();
    h.service = build({ staysOn: (id) => (id === h.session ? {} : undefined) });

    const [first, second] = await Promise.all([send(AGENT, 'one'), send(AGENT, 'two')]);
    await settle();
    const third = await send(AGENT, 'three');
    await settle();

    expect(first.sessionId).not.toBe(h.session);
    expect([second.sessionId, third.sessionId]).toEqual([first.sessionId, first.sessionId]);
    expect(h.reserved).toEqual([first.sessionId]);
    h.projectors.push(first.sessionId!);
  });

  it('fails a waiting message to a chat that stays by the time there is room', async () => {
    h.agents.set(AGENT, HOME);
    let stays = false;
    h.service.stop();
    h.service = build({ staysOn: () => (stays ? {} : undefined) });
    h.service.subscribe(EXT, (event) => h.events.push(event));
    const { messageId } = await send(h.session, 'k');
    h.store.update(messageId, { status: 'held' });
    stays = true;
    await h.service.drainHeld();
    expect(h.store.get(messageId)).toMatchObject({
      status: 'failed',
      failureReason: 'undeliverable',
    });
  });
});

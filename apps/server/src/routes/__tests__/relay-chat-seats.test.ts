/**
 * @vitest-environment node
 *
 * `POST /api/relay/messages` for a key with `own` reach (spec
 * `send-to-an-agent` §8.7, DOR-5325): a key reaches its own chats only, so a
 * subject naming a chat not seated under it answers as a chat that does not
 * exist, and nothing is published. A seated chat goes on to the route's other
 * rules, and a key with `all` reach is not asked.
 */
import { afterEach, describe, expect, it } from 'vitest';
import request from '@dorkos/test-utils/supertest';
import type { RequestFacts } from '../../http/request-facts.js';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { installPrograms, keyUser } from '../../lib/program-reach/__tests__/program-fixture.js';
import { relayChatUnseated } from '../relay-chat-place.js';
import { relayRoutesListener } from './relay-routes-listener.js';
import { createMockRelayCore, target, useLoginOffConfig } from './relay/relay.fixtures.js';

useLoginOffConfig();
afterEach(() => installProgramReach(null));

const OWN_CHAT = '00000000-0000-4000-8000-00000000c001';
const OTHER_CHAT = '00000000-0000-4000-8000-00000000c002';

/** Install one key with this reach, seated in `OWN_CHAT`. */
function installKey(reach: 'own' | 'all'): void {
  installPrograms(
    [{ id: 'key-1', row: { reach } }],
    [{ callerKey: 'program:key-1', sessionId: OWN_CHAT }]
  );
}

/** A message from the key into a chat. */
function message(chat: string, payload: unknown = { content: 'hi' }) {
  return { subject: `relay.agent.claude-code.${chat}`, payload };
}

const keyFacts = {
  headers: { host: 'localhost' },
  user: keyUser('key-1'),
} as unknown as RequestFacts;

describe('a relay message from a key', () => {
  it('reaches only the chats seated under a key with own reach', () => {
    installKey('own');
    expect(relayChatUnseated(keyFacts, message(OWN_CHAT), undefined)).toBe(false);
    expect(relayChatUnseated(keyFacts, message(OTHER_CHAT), undefined)).toBe(true);
    // A conversation inside its own chat is a chat of its own, with no seat.
    const inner = message(OWN_CHAT, { content: 'hi', conversationId: 'c-1' });
    expect(relayChatUnseated(keyFacts, inner, undefined)).toBe(true);
  });

  it('binds no key with all reach', () => {
    installKey('all');
    expect(relayChatUnseated(keyFacts, message(OTHER_CHAT), undefined)).toBe(false);
  });

  it('answers a chat outside its seats as no chat, and publishes nothing', async () => {
    installKey('own');
    const relayCore = createMockRelayCore();
    const server = target.mount(
      relayRoutesListener(
        { relayCore },
        {
          before: async (c, next) => {
            c.set('user', keyUser('key-1'));
            await next();
          },
        }
      )
    );
    const res = await request(server)
      .post('/api/relay/messages')
      .send({ ...message(OTHER_CHAT), from: 'relay.external.http' });
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ code: 'session_not_found', detail: 'No chat with that id.' });
    expect(relayCore.publish).not.toHaveBeenCalled();
  });
});

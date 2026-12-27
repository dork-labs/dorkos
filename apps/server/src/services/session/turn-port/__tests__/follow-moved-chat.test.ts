/**
 * `followChat` (DOR-5190): a run sent to a chat whose work already went on in a
 * new chat follows the moves, bounded, never in a circle, and only to a chat the
 * run may write into. The chat links are the real store on a test database.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { sessionMetadata, type Db } from '@dorkos/db';
import { createTestDb } from '@dorkos/test-utils/db';
import { MOVED_CHAT_MAX_HOPS } from '@dorkos/shared/turn-account';
import type { RoomSessionPlacePort } from '../../../workspace/room-session-place.js';
import { ChatLinkStore } from '../../fleet/chat-link-store.js';
import { isChatSendable } from '../../../conversations/chat-messages/chat-target.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import { describeSessionFor } from '../../../extensions/agent-send/agent-send-defaults.js';
import { followMovedChat, type AddressFacts } from '../follow-moved-chat.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../rooms/reseat/required-launch-store.js';

const AGENT = '/demo/agents/juno';
let links: ChatLinkStore;
let facts: Record<string, Partial<AddressFacts>>;
let minute: number;

/** A started chat of Juno's that a chat message may write into. */
const SENDABLE: AddressFacts = {
  bound: true,
  agentPath: AGENT,
  roomBound: false,
  launchOrigin: 'interactive',
  roomsWired: true,
};

function move(
  from: string,
  to: string,
  why: 'account_out' | 'person' = 'account_out',
  firstSave: Parameters<ChatLinkStore['saveMove']>[1] = () => {}
): void {
  minute += 1;
  links.saveMove(
    {
      toSessionId: to,
      fromSessionId: from,
      why,
      fromRuntime: 'claude-code',
      toRuntime: 'claude-code',
      createdAt: `2026-12-01T09:${String(minute).padStart(2, '0')}:00.000Z`,
      createdBy: why === 'person' ? 'person-1' : null,
      seed: null,
    },
    firstSave
  );
}

function follow(sessionId: string, originKind = 'chat-message') {
  return followMovedChat(
    { sessionId, originKind },
    {
      links: () => links,
      describe: async (id) => ({ ...SENDABLE, ...facts[id] }),
      isChatSendable,
    }
  );
}

beforeEach(() => {
  links = new ChatLinkStore(createTestDb());
  facts = {};
  minute = 0;
});

describe('following a chat’s automatic moves', () => {
  it('leaves a run where it was sent when its chat never moved', async () => {
    expect(await follow('chat-a')).toEqual({ sessionId: 'chat-a', hops: 0 });
  });

  it('follows each chat’s newest move to the chat the work goes on in', async () => {
    move('chat-a', 'chat-old');
    move('chat-a', 'chat-b');
    move('chat-b', 'chat-c');
    expect(await follow('chat-a')).toEqual({ sessionId: 'chat-c', hops: 2 });
  });

  it('never follows a person’s own move: the old chat stays theirs', async () => {
    move('chat-a', 'chat-b', 'person');
    expect(await follow('chat-a')).toEqual({ sessionId: 'chat-a', hops: 0 });
  });

  it('refuses moves that lead in a circle', async () => {
    move('chat-a', 'chat-b');
    move('chat-b', 'chat-a');
    expect(await follow('chat-a')).toEqual({ refused: 'link_loop' });
  });

  it(`follows ${MOVED_CHAT_MAX_HOPS} moves, and refuses one more`, async () => {
    for (let i = 0; i < MOVED_CHAT_MAX_HOPS; i++) move(`chat-${i}`, `chat-${i + 1}`);
    expect(await follow('chat-0')).toEqual({
      sessionId: `chat-${MOVED_CHAT_MAX_HOPS}`,
      hops: MOVED_CHAT_MAX_HOPS,
    });
    move(`chat-${MOVED_CHAT_MAX_HOPS}`, 'chat-last');
    expect(await follow('chat-0')).toEqual({ refused: 'too_many_hops' });
  });
});

describe('the may-address check on the chat the moves lead to', () => {
  beforeEach(() => move('chat-a', 'chat-b'));

  it('lands in a chat that has not started yet', async () => {
    facts['chat-b'] = { bound: false, agentPath: null, launchOrigin: null };
    expect(await follow('chat-a')).toEqual({ sessionId: 'chat-b', hops: 1 });
  });

  it('refuses a room’s chat', async () => {
    facts['chat-b'] = { roomBound: true };
    expect(await follow('chat-a')).toEqual({ refused: 'not_addressable' });
  });

  it('refuses another agent’s chat', async () => {
    facts['chat-b'] = { agentPath: '/demo/agents/orla' };
    expect(await follow('chat-a', 'schedule')).toEqual({ refused: 'not_addressable' });
  });

  it('refuses a chat message into a started chat a chat may not write into', async () => {
    facts['chat-b'] = { launchOrigin: 'schedule' };
    expect(await follow('chat-a')).toEqual({ refused: 'not_addressable' });
    // A scheduled run's own follow-up is not a chat message: it lands there.
    expect(await follow('chat-a', 'schedule')).toEqual({ sessionId: 'chat-b', hops: 1 });
  });

  // A direct send follows only a move the server made, and still never to another agent's
  // chat or a room's.
  it('follows a direct send, and holds it to the same agent and to no room', async () => {
    facts['chat-b'] = { launchOrigin: 'schedule' };
    expect(await follow('chat-a', 'direct-send')).toEqual({ sessionId: 'chat-b', hops: 1 });
    for (const elsewhere of [{ agentPath: '/demo/agents/orla' }, { roomBound: true }]) {
      facts['chat-b'] = elsewhere;
      expect(await follow('chat-a', 'direct-send')).toEqual({ refused: 'not_addressable' });
    }
  });

  it('leaves the run where it was sent when a chat’s facts cannot be read', async () => {
    const answer = await followMovedChat(
      { sessionId: 'chat-a', originKind: 'chat-message' },
      {
        links: () => links,
        describe: () => Promise.reject(new Error('registry not ready')),
        isChatSendable,
      }
    );
    expect(answer).toEqual({ sessionId: 'chat-a', hops: 0 });
  });
});

describe('through the facts startup hands it (`describeSessionFor`)', () => {
  let db: Db;
  let rooms: Pick<RoomSessionPlacePort, 'roomFor'> | undefined;

  function chat(sessionId: string, writer: Pick<Db, 'insert'> = db): void {
    writer
      .insert(sessionMetadata)
      .values({
        sessionId,
        runtime: 'claude-code',
        agentPath: AGENT,
        launchOrigin: 'interactive',
        createdAt: '2026-12-01T09:00:00.000Z',
      })
      .run();
  }

  function followWired(sessionId: string) {
    return followMovedChat(
      { sessionId, originKind: 'schedule' },
      {
        links: () => links,
        describe: describeSessionFor(() => rooms as RoomSessionPlacePort | undefined),
        isChatSendable,
      }
    );
  }

  beforeEach(() => {
    db = createTestDb();
    links = new ChatLinkStore(db);
    runtimeRegistry.setDb(db);
    chat('chat-a');
    move('chat-a', 'chat-b', 'account_out', (tx) => chat('chat-b', tx));
  });

  it('follows into a chat no room answers for', async () => {
    rooms = { roomFor: () => null };
    expect(await followWired('chat-a')).toEqual({ sessionId: 'chat-b', hops: 1 });
  });

  it('refuses a room seat’s chat', async () => {
    rooms = {
      roomFor: (id) =>
        id === 'chat-b' ? { roomId: 'room-1', agentName: 'Juno', agentPath: AGENT } : null,
    };
    expect(await followWired('chat-a')).toEqual({ refused: 'not_addressable' });
  });

  it('follows nowhere while the rooms are still loading: a seat is not known yet', async () => {
    rooms = undefined;
    expect(await followWired('chat-a')).toEqual({ sessionId: 'chat-a', hops: 0 });
  });
});

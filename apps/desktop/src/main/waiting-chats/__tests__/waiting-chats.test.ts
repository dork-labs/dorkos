import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => import('../../__tests__/electron-mock'));
vi.mock('electron-log', () => import('../../__tests__/electron-log-mock'));

import { watchWaitingChats, type WaitingChat, type WaitingChatsWatch } from '../index';
import { FakeEventSource } from '../../__tests__/fake-event-stream';
import { resetElectronMock } from '../../__tests__/electron-mock';

let source: FakeEventSource;
let watch: WaitingChatsWatch;
let chats: WaitingChat[];
/** What the server lists as waiting, and each chat's title. */
let waiting: ReturnType<typeof ask>[];
let titles: Record<string, string>;

function ask(id: string, sessionId: string, startedAt = 0) {
  return {
    sessionId,
    cwd: '/projects/shop',
    agentPath: '/agents/ana',
    interaction: { type: 'approval', id, startedAt, remainingMs: 60_000, toolName: 'Bash' },
  };
}

function answer(url: string): Response {
  const { pathname } = new URL(url);
  if (pathname === '/api/sessions/pending-interactions') {
    return Response.json({ interactions: waiting });
  }
  const title = titles[pathname.replace('/api/sessions/', '')];
  return title ? Response.json({ title }) : new Response(null, { status: 404 });
}

/** Let the reads finish: every step is a mocked promise, so turns of the loop are enough. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

const labels = (): string[] => chats.map((chat) => chat.label);

beforeEach(() => {
  resetElectronMock();
  waiting = [];
  titles = {};
  chats = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => answer(url))
  );
  source = new FakeEventSource();
  watch = watchWaitingChats({
    getPort: () => 4242,
    onChange: (next) => {
      chats = next;
    },
    subscribe: source.subscribe,
  });
});

afterEach(() => {
  watch.stop();
  vi.unstubAllGlobals();
});

describe('watchWaitingChats', () => {
  it('names a chat once however much it asks, and drops it when the last ask ends', async () => {
    titles['chat-a'] = 'Fix the checkout';
    source.emitEvent('interaction_pending', ask('one', 'chat-a'));
    expect(labels()).toEqual(['ana']);
    source.emitEvent('interaction_pending', ask('two', 'chat-a'));
    await settle();
    expect(chats).toEqual([
      {
        sessionId: 'chat-a',
        label: 'ana: Fix the checkout',
        route: '/session?session=chat-a',
      },
    ]);

    source.emitEvent('interaction_resolved', { sessionId: 'chat-a', interactionId: 'one' });
    expect(chats).toHaveLength(1);
    source.emitEvent('interaction_resolved', { sessionId: 'chat-a', interactionId: 'two' });
    expect(chats).toEqual([]);
  });

  it('asks for the list when the stream comes back, longest wait first', async () => {
    source.emitEvent('interaction_pending', ask('gone', 'chat-c'));
    source.dropConnection();
    expect(chats).toEqual([]);

    waiting = [ask('new', 'chat-b', 2), ask('old', 'chat-a', 1)];
    titles = { 'chat-a': 'First', 'chat-b': 'Second' };
    source.connect();
    await settle();

    expect(labels()).toEqual(['ana: First', 'ana: Second']);
  });

  it('does not bring back an ask that ended while the list was being read', async () => {
    waiting = [ask('one', 'chat-a')];
    source.connect();
    source.emitEvent('interaction_resolved', { sessionId: 'chat-a', interactionId: 'one' });
    await settle();

    expect(chats).toEqual([]);
  });

  it('follows a rename, and still names the agent when the title cannot be read', async () => {
    source.emitEvent('interaction_pending', ask('one', 'chat-a'));
    await settle();
    expect(labels()).toEqual(['ana']);

    source.emitEvent('session_upserted', { session: { id: 'chat-a', title: 'New name' } });

    expect(labels()).toEqual(['ana: New name']);
  });
});

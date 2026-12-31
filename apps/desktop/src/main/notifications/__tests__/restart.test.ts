import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => import('../../__tests__/electron-mock'));
vi.mock('electron-log', () => import('../../__tests__/electron-log-mock'));

import { watchNotifications, type NotificationsWatch } from '../index';
import { launchRoute, parseBannerId } from '../banner-id';
import { FakeEventSource } from '../../__tests__/fake-event-stream';
import {
  Notification,
  resetElectronMock,
  type MockNotification,
} from '../../__tests__/electron-mock';

const PORT = 4242;
const realPlatform = process.platform;
const focusAndNavigate = vi.fn<(path: string) => void>();

/** What the server says is still waiting. `null` for a list makes that read fail. */
interface ServerState {
  asks: string[] | null;
  approvals: { approvalId: string; expiresAt?: string }[];
  tasks: { id: string; status: string }[];
  unread: string[];
  moreUnread: boolean;
}
let server: ServerState;
let watch: NotificationsWatch | null = null;

function answer(url: string): Response {
  const { pathname } = new URL(url);
  switch (pathname) {
    case '/api/sessions/pending-interactions':
      if (server.asks === null) return new Response(null, { status: 401 });
      return Response.json({ interactions: server.asks.map((id) => ({ interaction: { id } })) });
    case '/api/approvals/pending':
      return Response.json({ approvals: server.approvals, nextCursor: null });
    case '/api/tasks':
      return Response.json({ tasks: server.tasks, nextCursor: null });
    case '/api/notifications':
      return Response.json({
        notifications: server.unread.map((id) => ({ id })),
        nextCursor: server.moreUnread ? 'more' : null,
      });
    default:
      throw new Error(`Unexpected request: ${url}`);
  }
}

beforeEach(() => {
  resetElectronMock();
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
  server = { asks: [], approvals: [], tasks: [], unread: [], moreUnread: false };
  focusAndNavigate.mockClear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => answer(url))
  );
});

afterEach(() => {
  watch?.stop();
  watch = null;
  Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Start the app: a fresh watch on a fresh stream, with nothing remembered in memory. */
function launch(): FakeEventSource {
  const source = new FakeEventSource();
  watch = watchNotifications({
    getPort: () => PORT,
    isWindowUnfocused: () => true,
    focusAndNavigate,
    subscribe: source.subscribe,
  });
  return source;
}

/**
 * Quit and open the app again. Notification Center keeps what was shown, as new
 * objects holding only the fields macOS gives back: no buttons, no listeners.
 */
async function restart(): Promise<FakeEventSource> {
  watch?.stop();
  const kept = Notification.instances.map(
    ({ options: { id, groupId, title } }) => new Notification({ id, groupId, title })
  );
  Notification.instances.length = 0;
  Notification.history = kept;
  const source = launch();
  await settle();
  return source;
}

/** Let the reads finish: every step is a mocked promise, so turns of the loop are enough. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

function ask(source: FakeEventSource, id: string, sessionId: string): void {
  source.emitEvent('interaction_pending', {
    sessionId,
    cwd: '/projects/shop',
    agentPath: '/agents/ana',
    interaction: { type: 'approval', id, startedAt: 0, remainingMs: 60_000, toolName: 'Bash' },
  });
}

function standing(source: FakeEventSource, subjectKey: string): void {
  source.emitEvent('standing_pending', {
    kind: 'approval.pending',
    subjectKey,
    tier: 'blocking',
    title: 'Ana needs your approval',
    deepLink: '/',
    since: '2026-12-30T00:00:00.000Z',
  });
}

function note(source: FakeEventSource, id: string, sessionId: string): void {
  source.emitEvent('notification', {
    notification: {
      id,
      kind: 'turn.completed',
      tier: 'notable',
      subject: { type: 'session', id: sessionId },
      sessionId,
      title: 'ana finished a turn',
      createdAt: '2026-12-30T00:00:00.000Z',
    },
  });
}

/** A banner's id without its route; one this app did not name, as it is. */
const nameOf = (id: string): string => {
  const ref = parseBannerId(id);
  return ref ? `${ref.family}:${ref.key}` : id;
};
const removed = (): string[] => Notification.remove.mock.calls.map(([id]) => nameOf(String(id)));
const kept = (name: string): MockNotification =>
  Notification.history.find((n) => nameOf(String(n.id)) === name)!;

describe('banners on a Mac', () => {
  it('stacks everything from one chat, and gives the agent its own line', () => {
    const source = launch();
    ask(source, 'tool-1', 'chat-a');
    note(source, '01A', 'chat-a');
    note(source, '01B', 'chat-b');

    const groups = Notification.instances.map((n) => n.groupId);
    expect(groups[0]).toBe(groups[1]);
    expect(groups[2]).not.toBe(groups[0]);
    expect(Notification.instances[0]?.options).toMatchObject({
      title: 'ana',
      subtitle: 'Waiting on your answer',
    });
  });
});

describe('after a restart', () => {
  it('opens the right chat from an old banner, and clears the ones already settled', async () => {
    const before = launch();
    ask(before, 'still-open', 'chat-a');
    ask(before, 'answered', 'chat-b');
    standing(before, 'approval:open');
    standing(before, 'approval:decided');
    standing(before, 'schedule:parked');
    standing(before, 'schedule:approved');
    note(before, '01UNREAD', 'chat-c');
    note(before, '01READ', 'chat-d');

    server.asks = ['still-open'];
    server.approvals = [{ approvalId: 'open' }];
    server.tasks = [
      { id: 'parked', status: 'pending_approval' },
      { id: 'approved', status: 'active' },
    ];
    server.unread = ['01UNREAD'];
    const after = await restart();
    after.connect();
    await settle();

    expect(removed().sort()).toEqual([
      'ask:answered',
      'note:01READ',
      'standing:approval:decided',
      'standing:schedule:approved',
    ]);
    await kept('ask:still-open').emitClick();
    expect(focusAndNavigate).toHaveBeenLastCalledWith('/session?session=chat-a');
    await kept('note:01UNREAD').emitClick();
    expect(focusAndNavigate).toHaveBeenLastCalledWith('/session?session=chat-c');
  });

  it('knows where to go when a click on an old banner is what starts the app', () => {
    note(launch(), '01A', 'chat-a');
    const { id } = Notification.instances[0]!;

    expect(launchRoute({ identifier: id })).toBe('/session?session=chat-a');
    expect(launchRoute({ identifier: '3F2504E0-4F89' })).toBeNull();
    expect(launchRoute({ identifier: 'note:01A://elsewhere.test' })).toBeNull();
    expect(launchRoute({})).toBeNull();
  });

  it('asks again when the server is not ready to answer', async () => {
    ask(launch(), 'tool-1', 'chat-a');
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
    const after = await restart();
    after.connect();

    await vi.waitFor(() => expect(removed()).toEqual(['ask:tool-1']), { timeout: 8_000 });
  }, 10_000);

  it('clears an old banner when its request is answered later', async () => {
    ask(launch(), 'tool-1', 'chat-a');
    server.asks = ['tool-1'];
    const after = await restart();
    after.connect();
    await settle();
    expect(removed()).toEqual([]);

    after.emitEvent('interaction_resolved', { sessionId: 'chat-a', interactionId: 'tool-1' });

    expect(removed()).toEqual(['ask:tool-1']);
  });

  it('retires an old approval when its time runs out', async () => {
    standing(launch(), 'approval:open');
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    server.approvals = [{ approvalId: 'open', expiresAt }];
    const after = await restart();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    after.connect();
    await settle();
    expect(removed()).toEqual([]);

    vi.advanceTimersByTime(61_000);

    expect(removed()).toEqual(['standing:approval:open']);
  });

  it('clears nothing when the server will not say, and the click still works', async () => {
    ask(launch(), 'tool-1', 'chat-a');
    server.asks = null;
    const after = await restart();
    after.connect();
    await settle();

    // A refusal is final: it is not asked again.
    expect(fetch).toHaveBeenCalledOnce();
    expect(removed()).toEqual([]);
    await kept('ask:tool-1').emitClick();
    expect(focusAndNavigate).toHaveBeenCalledWith('/session?session=chat-a');
  });

  it('keeps a notification older than the page the server answered with', async () => {
    const before = launch();
    note(before, '01A-OLD', 'chat-a');
    note(before, '01C-READ', 'chat-a');
    server.unread = ['01D', '01B'];
    server.moreUnread = true;
    const after = await restart();
    after.connect();
    await settle();

    expect(removed()).toEqual(['note:01C-READ']);
  });

  it('clears a banner from a version that gave it a random id', async () => {
    Notification.history = [new Notification({ id: '3F2504E0-4F89', groupId: '' })];
    launch();
    await settle();

    expect(removed()).toEqual(['3F2504E0-4F89']);
  });
});

describe('after the stream drops', () => {
  it('clears a request that was answered while nobody was listening', async () => {
    const source = launch();
    await settle();
    ask(source, 'tool-1', 'chat-a');
    source.dropConnection();
    source.connect();
    await settle();

    expect(Notification.instances[0]?.close).toHaveBeenCalledOnce();
  });
});

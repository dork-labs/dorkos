// @vitest-environment jsdom
/** Sign in from the error card, and the message that failed sends itself (DOR-1650). */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { Transport } from '@dorkos/shared/transport';
import type { Session } from '@dorkos/shared/types';
import type { ErrorCategory } from '@dorkos/shared/schemas';
import type { SessionSnapshot } from '@dorkos/shared/session-stream';

// The durable stream: attach/connect must never open a real fetch in jsdom.
vi.mock('@/layers/features/continue-on-account', () => ({
  AccountLimitBanner: () => null,
  AccountLimitMarker: () => null,
  useLimitComposer: () => ({ canSubmit: true, placeholder: null }),
  useSessionHasLimit: () => false,
}));

vi.mock('@/layers/entities/attention', () => ({
  usePendingInteractions: () => ({ interactions: [], isLoading: false }),
}));

vi.mock('@/layers/shared/lib/transport', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/layers/shared/lib/transport');
  return {
    ...actual,
    streamManager: {
      connectList: vi.fn(),
      setListeners: vi.fn(),
      attachSession: vi.fn(),
      detachSession: vi.fn(),
      releaseSession: vi.fn(),
      getAttachedSessionId: vi.fn().mockReturnValue(null),
      subscribeListConnectionState: vi.fn().mockReturnValue(() => {}),
      getListConnectionState: vi.fn().mockReturnValue('connected'),
      getListFailedAttempts: vi.fn().mockReturnValue(0),
      subscribeEvent: vi.fn().mockReturnValue(() => {}),
    },
  };
});

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn(),
  useRouter: () => ({ state: { location: { pathname: '/session', search: {} } } }),
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) =>
    select({ location: { pathname: '/session' } }),
  useSearch: () => ({ dir: scope.cwd }),
  useLocation: () => ({ pathname: '/session' }),
}));

// The settings deep-link needs router context; everything else stays real,
// because the card reaches the transport through the real provider.
const { openSettings, scope } = vi.hoisted(() => ({
  openSettings: vi.fn(),
  scope: { cwd: undefined as string | undefined, runtime: 'claude-code' },
}));
vi.mock('@/layers/shared/model', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/layers/shared/model');
  return { ...actual, useSettingsDeepLink: () => ({ open: openSettings }) };
});

// The card resolves the failing runtime off the session list. Mocking the LIST
// rather than a lookup keeps the card's own resolution running for real.
vi.mock('@/layers/entities/session/model/query/use-sessions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/layers/entities/session/model/query/use-sessions')>()),
  useSessions: () => ({
    sessions: [{ id: 's1', runtime: scope.runtime } as Session],
    isLoading: false,
  }),
}));

vi.mock('@/layers/entities/config/model/use-config', () => ({
  useConfig: () => ({ data: { version: '0.66.0', latestVersion: null } }),
}));
vi.mock('@/layers/entities/command/model/use-commands', () => ({
  useCommands: () => ({ data: { commands: [] } }),
}));
vi.mock('@/layers/features/chat/ui/tasks/TaskListPanel', () => ({ TaskListPanel: () => null }));
vi.mock('@/layers/features/chat/ui/CelebrationOverlay', () => ({ CelebrationOverlay: () => null }));
/** Standing state for the mocked permission-picker store — see the mock below. */
const PICKER_STUB = {
  available: false,
  open: false,
  setOpen: () => {},
  setAvailable: () => {},
};
vi.mock('@/layers/features/status', () => ({
  // The panel closes the permission picker as the session changes.
  useSessionPermissionPicker: (select: (s: typeof PICKER_STUB) => unknown) => select(PICKER_STUB),
  // The panel reads this to decide whether a read-only session needs its one explanation
  // (DOR-2019).
  useReadOnlyModeHint: () => ({ eligible: false, runtimeLabel: 'Codex', dismiss: () => {} }),
  ReadOnlyModeNotice: () => null,
  useRuntimeChip: () => ({ runtime: scope.runtime }),
}));

// The composer, reduced to a box — the draft is one of the reasons the resume
// declines, so a test needs to be able to type into it.
vi.mock('../ui/SessionComposer', async () => {
  const { useConversation } = await import('@/layers/features/conversation');
  return {
    SessionComposer: ({ input, setInput }: { input: string; setInput: (v: string) => void }) => {
      const { target } = useConversation();
      return (
        <>
          <textarea
            data-testid="composer"
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
          <button onClick={() => void target?.send({ text: input })}>Send</button>
        </>
      );
    },
  };
});

import { ChatPanel } from '../ui/ChatPanel';
import { EventStreamProvider, TransportProvider, useAppStore } from '@/layers/shared/model';
import {
  useSessionChatStore,
  useSessionListStore,
  useSessionStreamStore,
  resetSessionStreamBinding,
} from '@/layers/entities/session';

const SESSION_ID = 's1';
const FAILED_PROMPT = 'fix the build';

/** A conversation whose last turn died on a dead sign-in. */
function authFailedSnapshot({
  inline,
  queued = [],
  historyText = FAILED_PROMPT,
  category = 'auth_error',
}: {
  inline: boolean;
  historyText?: string;
  category?: ErrorCategory;
  queued?: { id: string; content: string; restored?: true; packageCommandRestored?: true }[];
}): SessionSnapshot {
  return {
    messages: [
      { id: 'h1', role: 'user', content: historyText, timestamp: '2026-01-01T00:00:00Z' },
      ...(inline
        ? [
            {
              id: 'h2',
              role: 'assistant' as const,
              content: '',
              parts: [
                {
                  type: 'error' as const,
                  message: 'Your Claude sign-in stopped working.',
                  category,
                },
              ],
              timestamp: '2026-01-01T00:00:01Z',
            },
          ]
        : []),
    ],
    inProgressTurn: null,
    status: {
      contextUsage: null,
      cost: null,
      usage: null,
      cacheStats: null,
      model: 'claude-opus-4-6',
      permissionMode: 'default',
      todoCounts: null,
      runningSubagentCount: 0,
      lifecycle: 'error',
      lastError: {
        type: 'error',
        message: 'Your Claude sign-in stopped working.',
        category,
      },
    },
    pendingInteractions: [],
    queuedMessages: queued.map((q) => ({
      ...q,
      disposition: 'queue',
      enqueuedAt: 1,
      // Another client's id — the case the rule is actually about.
      enqueuedBy: 'some-other-window',
    })),
    cursor: 2,
  } as unknown as SessionSnapshot;
}

/** Mount the panel and hydrate it with a session that just auth-failed. */
async function mountFailedSession(
  transport: Transport,
  opts: Parameters<typeof authFailedSnapshot>[0]
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        <EventStreamProvider>
          <ChatPanel sessionId={SESSION_ID} />
        </EventStreamProvider>
      </TransportProvider>
    </QueryClientProvider>
  );
  act(() => {
    useSessionStreamStore.getState().applySnapshot(SESSION_ID, authFailedSnapshot(opts));
  });
  return view;
}

/**
 * A `BroadcastChannel` that fans a post out to every OTHER instance, so a test
 * can act as the second browser window. jsdom ships none.
 */
function installFakeBroadcastChannel() {
  const instances: FakeChannel[] = [];
  class FakeChannel {
    listeners = new Set<(event: MessageEvent) => void>();
    constructor(public name: string) {
      instances.push(this);
    }
    postMessage(data: unknown): void {
      for (const other of instances) {
        if (other === this || other.name !== this.name) continue;
        for (const listener of other.listeners) listener({ data } as MessageEvent);
      }
    }
    addEventListener(_t: string, h: (event: MessageEvent) => void): void {
      this.listeners.add(h);
    }
    removeEventListener(_t: string, h: (event: MessageEvent) => void): void {
      this.listeners.delete(h);
    }
    close(): void {
      this.listeners.clear();
    }
  }
  const original = globalThis.BroadcastChannel;
  globalThis.BroadcastChannel = FakeChannel as unknown as typeof BroadcastChannel;
  return () => {
    globalThis.BroadcastChannel = original;
  };
}

/** Type into the panel's composer, the way a person would mid-sign-in. */
async function typeDraft(text: string) {
  const composer = screen.getByTestId('composer') as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    'value'
  )!.set!;
  act(() => {
    setter.call(composer, text);
    composer.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await waitFor(() => expect(composer.value).toBe(text));
}

/** A transport whose sign-in and send are both recorded. */
function recordingTransport() {
  const postMessage = vi
    .fn()
    .mockImplementation((sessionId: string) => Promise.resolve({ sessionId }));
  const delegateRuntimeLogin = vi.fn(async () => ({ ok: true }));
  return {
    transport: createMockTransport({ postMessage, delegateRuntimeLogin }),
    postMessage,
    delegateRuntimeLogin,
  };
}

/** Press the card's own Sign in button and let the login settle. */
async function clickSignIn() {
  const button = await screen.findByTestId('auth-error-signin-button');
  await act(async () => {
    button.click();
  });
  await act(async () => {
    await Promise.resolve();
  });
}

/** Press Sign in and wait for the card to confirm the login landed. */
async function signInAndSettle() {
  await clickSignIn();
  await waitFor(() => {
    expect(screen.getByTestId('auth-error-signin-success')).toBeInTheDocument();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  scope.cwd = undefined;
  scope.runtime = 'claude-code';
  useSessionChatStore.setState({ sessions: {}, sessionAccessOrder: [] });
  useSessionStreamStore.setState({ sessions: {}, sessionAccessOrder: [] });
  useSessionListStore.setState({
    sessions: {},
    statuses: {},
    statusCwds: {},
    unseen: {},
    rekeys: {},
  });
  resetSessionStreamBinding();
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(cleanup);

describe('ChatPanel — signing in re-sends the turn that failed (DOR-1650)', () => {
  it('re-sends the failed prompt from the inline card in the transcript', async () => {
    // **Seeded defect:** drop `onSigninComplete` at any hop on the TRANSCRIPT path — `ChatPanel`
    // → `SessionTranscript` → `SessionMessage` → `MessageProvider` → `AssistantMessageContent` →
    // `ErrorMessageBlock` — and this is what goes red.
    const { transport, postMessage } = recordingTransport();
    await mountFailedSession(transport, { inline: true });

    await clickSignIn();

    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
    expect(postMessage.mock.calls[0][1]).toBe(FAILED_PROMPT);
  });

  it('re-sends on the account just signed in to, not one an earlier failed send asked for', async () => {
    // DorkOS credits were chosen, that send never arrived, then the person signed in (DOR-5849).
    const { transport, postMessage } = recordingTransport();
    useAppStore.getState().setRetryAccount({ id: 'dorkos-credits', sessionId: SESSION_ID });
    await mountFailedSession(transport, { inline: true });

    await clickSignIn();

    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
    expect(postMessage.mock.calls[0][3]).not.toHaveProperty('account');
  });

  it('sends nothing when another client has a message waiting on the queue', async () => {
    // Purpose: the seam between the rule and where its input comes from, which the rule's own
    // unit tests cannot cross — they are handed `queuedCount`.
    const { transport, postMessage } = recordingTransport();
    await mountFailedSession(transport, {
      inline: true,
      queued: [{ id: 'q1', content: 'and then deploy it' }],
    });

    await clickSignIn();

    expect(postMessage).not.toHaveBeenCalled();
  });

  it('sends once per sign-in, not once per settled read', async () => {
    // The once-only latch lives in `useDelegateRuntimeLogin`, keyed by mutation id per
    // QueryClient.
    const { transport, postMessage, delegateRuntimeLogin } = recordingTransport();
    await mountFailedSession(transport, { inline: true });

    await clickSignIn();

    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
    expect(delegateRuntimeLogin).toHaveBeenCalledTimes(1);
    // Settle anything still queued behind the login before counting.
    await act(async () => {
      await Promise.resolve();
    });
    expect(postMessage).toHaveBeenCalledTimes(1);
  });

  it('sends nothing when the person is already typing something else', async () => {
    // The moved-on rule, at the seam that owns it.
    const { transport, postMessage } = recordingTransport();
    await mountFailedSession(transport, { inline: true });
    await typeDraft('actually, do this instead');

    // Nothing is sent, so the status stays `error` and the card stays put —
    // which is the whole point: it is the surface that hands the choice back.
    await signInAndSettle();

    expect(postMessage).not.toHaveBeenCalled();
    expect(screen.getByTestId('composer')).toHaveValue('actually, do this instead');
    // The card says so honestly and hands the decision back.
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('sends nothing when another window already announced this resume', async () => {
    // Purpose: the wiring of the cross-window claim, at the seam that owns it.
    const restore = installFakeBroadcastChannel();
    try {
      const { transport, postMessage } = recordingTransport();
      await mountFailedSession(transport, { inline: true });

      // The other window gets there first.
      const otherWindow = new BroadcastChannel('dorkos:signin-resume');
      act(() => otherWindow.postMessage({ sessionId: SESSION_ID }));

      await clickSignIn();

      expect(postMessage).not.toHaveBeenCalled();
      otherWindow.close();
    } finally {
      restore();
    }
  });

  it('sends nothing when the sign-in itself failed', async () => {
    // No retry loop, and no send: a sign-in that did not land fixed nothing.
    const postMessage = vi
      .fn()
      .mockImplementation((sessionId: string) => Promise.resolve({ sessionId }));
    const transport = createMockTransport({
      postMessage,
      delegateRuntimeLogin: vi.fn(async () => ({ ok: false, error: 'Sign-in timed out.' })),
    });
    await mountFailedSession(transport, { inline: true });

    const button = await screen.findByTestId('auth-error-signin-button');
    await act(async () => {
      button.click();
    });

    expect(await screen.findByRole('alert')).toHaveTextContent('Sign-in timed out.');
    expect(postMessage).not.toHaveBeenCalled();
  });
});

const commandInput = {
  content: '/greet  blue ribbon',
  name: 'greet',
  reference: 'a'.repeat(64),
  attachments: [{ filename: 'f341d9d1-greeting.txt', digest: 'c'.repeat(64) }],
};

it.each([
  { category: 'execution_error', available: true, picked: true },
  { category: 'auth_error', available: true, picked: true },
  { category: 'auth_error', available: false, picked: true },
  { category: 'execution_error', available: true, picked: false },
] as const)(
  'retries a cold history message ($category, picked: $picked, available: $available)',
  async ({ category, available, picked }) => {
    scope.runtime = 'opencode';
    scope.cwd = '/fixture/workspace';
    const getMessages = vi.fn<Transport['getMessages']>(async (_id, _cwd, page) => {
      if (page?.packageCommandMessageId !== 'h1') return { messages: [] };
      if (!picked) throw Object.assign(new Error('Row absent'), { status: 404 });
      return { messages: [], packageCommandRetry: commandInput };
    });
    const postMessage = vi.fn<Transport['postMessage']>(async (id) => {
      if (!available)
        throw Object.assign(new Error('Command unavailable'), {
          code: 'package_command_unavailable',
        });
      return { sessionId: id };
    });
    await mountFailedSession(createMockTransport({ getMessages, postMessage }), {
      inline: true,
      historyText: 'Expanded native command text',
      category,
    });
    await typeDraft('newer draft');
    if (category === 'auth_error') {
      const fixSignin = await screen.findByRole('button', { name: 'Fix sign-in' });
      act(() => fixSignin.click());
      expect(openSettings).toHaveBeenCalledTimes(1);
      expect(postMessage).not.toHaveBeenCalled();
    }
    act(() => screen.getByRole('button', { name: 'Retry' }).click());
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
    expect(getMessages).toHaveBeenCalledWith(SESSION_ID, scope.cwd, {
      packageCommandMessageId: 'h1',
    });
    if (!picked) {
      expect(postMessage.mock.calls[0]?.[1]).toBe('Expanded native command text');
      expect(postMessage.mock.calls[0]?.[3]).not.toHaveProperty('packageCommand');
      return;
    }
    expect(postMessage).toHaveBeenCalledWith(
      SESSION_ID,
      commandInput.content,
      scope.cwd,
      expect.objectContaining({
        packageCommand: {
          kind: 'selected',
          reference: commandInput.reference,
          attachments: commandInput.attachments,
        },
      })
    );
    expect(postMessage.mock.calls[0]?.[3]).not.toHaveProperty('seedContext');
    expect(screen.getByTestId('composer')).toHaveValue('newer draft');
    if (!available) {
      expect(
        await screen.findByText('Choose the command again or replace missing files.')
      ).toBeInTheDocument();
      const restore = screen.getByRole('button', { name: 'Restore command draft' });
      expect(restore).toBeDisabled();
      await typeDraft('');
      act(() => restore.click());
      expect(screen.getByTestId('composer')).toHaveValue(commandInput.content);
      expect(screen.getByText('greeting.txt')).toBeInTheDocument();
      act(() => screen.getByRole('button', { name: 'Remove greeting.txt' }).click());
      expect(screen.queryByText('greeting.txt')).not.toBeInTheDocument();
    }
  }
);

it.each([
  { code: undefined, message: undefined },
  { code: 'temporarily_unavailable', message: 'Couldn’t send the command draft yet. Try again.' },
  { code: 'queued_message_not_found', message: 'This command draft is no longer available.' },
])(
  'restores the exact refused queue row and answers its replacement ($code)',
  async ({ code, message }) => {
    scope.runtime = 'opencode';
    scope.cwd = '/fixture/workspace';
    const getMessages = vi.fn<Transport['getMessages']>(async (_id, _cwd, page) =>
      page?.packageCommandMessageId === 'q-exact'
        ? { messages: [], packageCommandRetry: commandInput }
        : { messages: [] }
    );
    const postMessage = vi.fn<Transport['postMessage']>(async (id) => {
      if (code) throw Object.assign(new Error(message), { code });
      return { sessionId: id };
    });
    const removeQueuedMessage = vi.fn<Transport['removeQueuedMessage']>();
    await mountFailedSession(
      createMockTransport({ getMessages, postMessage, removeQueuedMessage }),
      {
        inline: false,
        queued: [
          {
            id: 'q-exact',
            content: commandInput.content,
            restored: true,
            packageCommandRestored: true,
          },
        ],
      }
    );
    const restore = await screen.findByRole('button', { name: 'Restore draft' });
    act(() => restore.click());
    await waitFor(() => expect(screen.getByTestId('composer')).toHaveValue(commandInput.content));
    expect(getMessages).toHaveBeenCalledWith(SESSION_ID, scope.cwd, {
      packageCommandMessageId: 'q-exact',
      packageCommandSource: 'restored',
    });
    expect(useSessionChatStore.getState().getSession(SESSION_ID).packageCommand).toMatchObject({
      reference: commandInput.reference,
      attachments: commandInput.attachments,
      restoredId: 'q-exact',
    });
    expect(postMessage).not.toHaveBeenCalled();
    act(() => screen.getByRole('button', { name: 'Send' }).click());
    await waitFor(() => expect(postMessage).toHaveBeenCalledOnce());
    expect(postMessage).toHaveBeenCalledWith(
      SESSION_ID,
      commandInput.content,
      scope.cwd,
      expect.objectContaining({
        packageCommand: {
          kind: 'selected',
          reference: commandInput.reference,
          attachments: commandInput.attachments,
          restoredMessageId: 'q-exact',
        },
      })
    );
    expect(removeQueuedMessage).not.toHaveBeenCalled();
    if (message) expect(await screen.findByText(message)).toBeInTheDocument();
    const kept = code === 'temporarily_unavailable' ? commandInput.content : '';
    await waitFor(() => expect(screen.getByTestId('composer')).toHaveValue(kept));
    expect(screen.queryByRole('button', { name: 'Restore draft' })).not.toBeInTheDocument();
  }
);

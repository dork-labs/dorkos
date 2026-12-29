// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach, beforeAll } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { useExtensionRegistry, createInitialSlots } from '@/layers/shared/model';

// Mock useIsMobile — default to mobile
const mockUseIsMobile = vi.fn(() => true);
// Nothing is waiting on anybody. The lane reads the fleet-wide list now, and a
// bare render has no global stream behind it.
// An ordinary chat: the Direct chat log (rule S12) is read for real in its own tests.
// The handoff card reads the browser's state, which these tests don't serve.
vi.mock('@/layers/features/browser-handoff', () => ({ BrowserHandoffCard: () => null }));
vi.mock('../model/use-direct-chat-notes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../model/use-direct-chat-notes')>()),
  useDirectChatLog: () => undefined,
}));

vi.mock('@/layers/entities/attention', () => ({
  usePendingInteractions: () => ({ interactions: [], isLoading: false }),
}));

// The status line now also asks where NEW sessions start, so it reads config and
// can write it (spec `trust-dial`, decision 6C). Stubbed to "nothing configured,
// writes go nowhere" — the offer is its own suite's subject
// (`ChatStatusSection-permission-mode.test.tsx`), and every case below is about
// something else.
vi.mock('@/layers/entities/config/model/use-config', () => ({
  useConfig: () => ({ data: undefined }),
}));
vi.mock('@/layers/entities/config/model/use-update-config', () => ({
  useUpdateConfig: () => ({ mutate: vi.fn(), isPending: false }),
}));

// The Ask DorkBot seed hook reads the roster so it can say how big the fleet is
// (BC-48). Stubbed to "no roster", which is what an unseeded session sees and
// what every case below is: none of them carry `?seed=`.
vi.mock('@/layers/entities/mesh/model/use-mesh-agent-paths', () => ({
  useMeshAgentPaths: () => ({ data: undefined }),
}));

vi.mock('@/layers/shared/model/media/use-is-mobile', () => ({
  useIsMobile: () => mockUseIsMobile(),
}));

// Mock useChatSession — status is controllable so the suggestion-chip idle gate
// can be exercised.
let mockChatStatus = 'idle';
// The model's follow-up lines. Non-empty in the arbitration case, where they are
// the higher-priority offer.
let mockPromptSuggestions: string[] = [];
vi.mock('@/layers/features/chat/model/use-chat-session', () => ({
  useChatSession: () => ({
    messages: [],
    input: '',
    setInput: vi.fn(),
    handleSubmit: vi.fn(),
    submitContent: vi.fn(),
    status: mockChatStatus,
    error: null,
    stop: vi.fn(),
    retryMessage: vi.fn(),
    isLoadingHistory: false,
    hydrated: true,
    sessionStatus: null,
    streamStartTime: null,
    estimatedTokens: null,
    isTextStreaming: false,
    isWaitingForUser: false,
    waitingType: null,
    activeInteraction: null,
    pendingInteractions: [],
    markToolCallResponded: vi.fn(),
    systemStatus: null,
    promptSuggestions: mockPromptSuggestions,
    syncConnectionState: 'connected',
  }),
}));

// Mock useCommands
vi.mock('@/layers/entities/command/model/use-commands', () => ({
  useCommands: () => ({ data: { commands: [] } }),
}));

// Mock useTaskState
vi.mock('@/layers/features/chat/model/use-task-state', () => ({
  useTaskState: () => ({
    tasks: [],
    taskMap: new Map(),
    activeForm: null,
    isCollapsed: true,
    toggleCollapse: vi.fn(),
    handleTaskEvent: vi.fn(),
    statusTimestamps: new Map(),
  }),
}));

// Mock useFileUpload — avoids TransportProvider requirement
vi.mock('@/layers/features/chat/model/use-file-upload', () => ({
  useFileUpload: () => ({
    pendingFiles: [],
    addFiles: vi.fn(),
    removeFile: vi.fn(),
    clearFiles: vi.fn(),
    uploadAndGetPaths: vi.fn().mockResolvedValue([]),
    hasPendingFiles: false,
    isUploading: false,
  }),
}));

// Mock useSessionId
vi.mock('@/layers/entities/session/model/navigation/use-session-id', () => ({
  useSessionId: () => ['test-session', vi.fn()],
  useStartNewSession: () => vi.fn(),
}));

// Mock useSessionStatus
vi.mock('@/layers/entities/session/model/settings/use-session-status', () => ({
  useSessionStatus: () => ({
    permissionMode: 'default',
    // A SETTLED session: something has answered what it runs at, so the
    // permissions control draws the mode rather than its loading placeholder
    // (DOR-2103). Omitting it made every one of these trees render the
    // placeholder, silently — `vi.mock` factories are not checked against the
    // module's own types, so nothing said so.
    permissionModeKnown: true,
    cwd: null,
    model: null,
    costUsd: null,
    contextPercent: null,
    updateSession: vi.fn(),
  }),
}));

// This suite supplies no query cache; cached identity is covered by the surface suite.
vi.mock('@/layers/entities/agent/model/use-cached-agent', () => ({ useCachedAgent: () => null }));

// Mock TanStack Query — ChatStatusSection uses useQuery and useQueryClient
vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();
  return {
    ...actual,
    useQuery: vi.fn(() => ({ data: undefined })),
    useQueryClient: vi.fn(() => ({
      invalidateQueries: vi.fn(),
      getQueryData: vi.fn(),
      getQueriesData: vi.fn(() => []),
    })),
    // The notification-preferences hook (the turn-finished cue, and the
    // permission card near the composer) writes through a mutation. The real
    // one reaches for a provider this file deliberately does not stand up.
    useMutation: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
  };
});

// Mock useTransport — ChatStatusSection fetches config via transport
vi.mock('@/layers/shared/model/TransportContext', () => ({
  useTransport: vi.fn(() => ({
    getConfig: vi.fn().mockResolvedValue({}),
    updateConfig: vi.fn().mockResolvedValue(undefined),
  })),
}));

// Mock useDirectoryState
vi.mock('@/layers/entities/session/model/navigation/use-directory-state', () => ({
  useDirectoryState: () => ['/test/dir', vi.fn()],
  useSessionRow: () => ({ data: null, refetch: vi.fn() }),
}));

// Mock useAppStore — supports both selector call and no-selector (destructure) call patterns
vi.mock('@/layers/shared/model/app-store', () => ({
  useAppStore: (selector?: (s: Record<string, unknown>) => unknown) => {
    const state = {
      pendingRuntime: null,
      setPendingRuntime: vi.fn(),
      pendingAccount: null,
      setPendingAccount: vi.fn(),
      setIsStreaming: vi.fn(),
      setIsTextStreaming: vi.fn(),
      setIsWaitingForUser: vi.fn(),
      enableMessagePolling: false,
      setEnableMessagePolling: vi.fn(),
    };
    return selector ? selector(state) : state;
  },
}));

// Mock child components. The composer forwards a real handle so the tests can
// see WHICH focus entry point the panel reaches for.
const chatInputFocus = vi.fn();
const chatInputFocusIfDesktop = vi.fn();
vi.mock('@/layers/features/composer', async (importActual) => {
  const actual = await importActual<typeof import('@/layers/features/composer')>();
  return {
    Composer: {
      // ChatPanel renders the real SessionComposer, which composes the card
      // and the lane — so both keys must exist or the container renders
      // `undefined` and every test in this file dies at mount. Root is a
      // pass-through (nothing here asserts the chrome, and a real one would
      // mount react-dropzone's document listeners); the lane is real, since it
      // is a single positioned div with nothing to stub.
      Root: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
      OverlayLane: actual.Composer.OverlayLane,
      Input: function MockComposerInput({ ref }: { ref?: React.Ref<unknown> }) {
        React.useImperativeHandle(ref, () => ({
          focus: chatInputFocus,
          focusUnlessTouch: chatInputFocusIfDesktop,
          focusAt: vi.fn(),
        }));
        return <div data-testid="chat-input">Composer.Input</div>;
      },
      Attachments: actual.Composer.Attachments,
      ClearArmedHint: actual.Composer.ClearArmedHint,
    },
  };
});

vi.mock('../ui/SessionTranscript', () => ({
  SessionTranscript: vi.fn(() => <div data-testid="message-list">SessionTranscript</div>),
}));

vi.mock('@/layers/features/status', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/layers/features/status')>()),
  StatusLine: vi.fn(() => <div data-testid="status-line">StatusLine</div>),
  SessionPopover: vi.fn(({ children }: { children: React.ReactNode }) => <>{children}</>),
  AutoModeConfirmDialog: vi.fn(() => null),
  UsageRevealPopover: vi.fn(() => null),
  useGitStatus: vi.fn(() => ({ data: undefined })),
  // Pins live in server config (`ui.statusBar.pins`); stub the bridge so this
  // suite needs no query client or transport.
  useStatusBarPins: () => ({ pins: [], toggle: vi.fn(), reset: vi.fn() }),
}));

vi.mock('@/layers/features/chat/ui/tasks/TaskListPanel', () => ({
  TaskListPanel: vi.fn(() => null),
}));

vi.mock('@/layers/features/slash-commands', () => ({
  SlashCommandList: vi.fn(() => null),
}));

vi.mock('@/layers/features/files', () => ({
  FilePalette: vi.fn(() => null),
  useFiles: () => ({ data: { files: [] } }),
}));

import {
  DEFAULT_SESSION_STREAM_STATE,
  useSessionStreamStore,
  type SessionStreamState,
} from '@/layers/entities/session';
import { ChatPanel } from '../ui/ChatPanel';

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  vi.clearAllMocks();
  mockUseIsMobile.mockReturnValue(true);
  mockChatStatus = 'idle';
  mockPromptSuggestions = [];
  useExtensionRegistry.setState({ slots: createInitialSlots() });
  useSessionStreamStore.setState({ sessions: {} });
  localStorage.clear();
});

describe('ChatPanel status line', () => {
  // The width budget caps the line at one row of at most a few items, so there is
  // nothing left to collapse: no drag handle, no swipe gesture, and no hint to
  // teach either of them.
  it.each([
    ['a phone', true],
    ['desktop', false],
  ])('shows one uncollapsible status line on %s', (_label, mobile) => {
    mockUseIsMobile.mockReturnValue(mobile);
    render(<ChatPanel sessionId="test" />);
    expect(screen.getByTestId('status-line')).toBeTruthy();
    expect(screen.queryByLabelText(/input extras/)).toBeNull();
    expect(screen.queryByText('Swipe to collapse')).toBeNull();
  });
});

describe('ChatPanel turn status', () => {
  // The browser suite's "a turn is running" signal (ChatPage.turnRunning). It
  // must follow the turn's own status exactly, both ways.
  it('mirrors the turn status onto the panel', () => {
    mockChatStatus = 'streaming';
    const { rerender } = render(<ChatPanel sessionId="test" />);
    expect(screen.getByTestId('chat-panel')).toHaveAttribute('data-turn-status', 'streaming');

    mockChatStatus = 'idle';
    rerender(<ChatPanel sessionId="test" />);
    expect(screen.getByTestId('chat-panel')).toHaveAttribute('data-turn-status', 'idle');
  });

  // The rendered status collapses a turn parked on a person into `idle`, so the
  // panel carries the server's lifecycle too — without it, a spec waiting for
  // the turn to end would return while an approval is still up.
  it('mirrors a parked turn as blocked, though its rendered status reads idle', () => {
    mockChatStatus = 'idle';
    useSessionStreamStore.setState({
      sessions: {
        test: {
          ...DEFAULT_SESSION_STREAM_STATE,
          // Only the lifecycle is read here; the rest of the status is irrelevant.
          status: { lifecycle: 'blocked' } as SessionStreamState['status'],
        },
      },
    });
    render(<ChatPanel sessionId="test" />);
    const panel = screen.getByTestId('chat-panel');
    expect(panel).toHaveAttribute('data-turn-status', 'idle');
    expect(panel).toHaveAttribute('data-turn-lifecycle', 'blocked');
  });

  it('carries no lifecycle before the session hydrates', () => {
    render(<ChatPanel sessionId="test" />);
    expect(screen.getByTestId('chat-panel')).not.toHaveAttribute('data-turn-lifecycle');
  });
});

describe('ChatPanel suggestion-chip slot', () => {
  function registerChip() {
    useExtensionRegistry.getState().register('chat.suggestion-chips', {
      id: 'test-chip',
      component: () => <div data-testid="suggestion-chip" />,
    });
  }

  it('arbitrates the offers that can answer for themselves, and only those', async () => {
    // Offers that used to gate themselves independently and co-occur now share
    // one slot (DOR-1759) — but ONLY the ones whose eligibility is answerable
    // without rendering them.
    //
    // An extension's chip is not one of those: a contribution decides it has
    // nothing to offer by rendering null, so declared as a candidate it wins the
    // slot on `length > 0` and then draws nothing. That cost a real bug — an
    // empty padded box in the session column, moving on every status change,
    // which the transcript above read as the reader reaching the bottom and
    // marked the session read, dropping its unread rule on every device. So the
    // chip draws OUTSIDE the arbitrated slot, exactly where it always did.
    registerChip();
    mockPromptSuggestions = ['Try the next thing'];

    render(<ChatPanel sessionId="test" />);

    const suggestion = await screen.findByRole('button', { name: 'Try the next thing' });
    const slot = document.querySelector('[data-slot="session-bottom-slot"]');
    expect(slot).not.toBeNull();
    // The follow-up won the slot.
    expect(slot!.contains(suggestion)).toBe(true);

    // And the chip is on screen beside it rather than starved behind it — but
    // never inside the slot, which is what would let it win and draw nothing.
    const chip = screen.getByTestId('suggestion-chip');
    expect(slot!.contains(chip)).toBe(false);
  });

  it('renders suggestion chips only while idle, never mid-stream', () => {
    registerChip();

    mockChatStatus = 'idle';
    const { rerender } = render(<ChatPanel sessionId="test" />);
    expect(screen.getByTestId('suggestion-chip')).toBeTruthy();

    // A turn starts: the chip must not interrupt it.
    mockChatStatus = 'streaming';
    rerender(<ChatPanel sessionId="test" />);
    expect(screen.queryByTestId('suggestion-chip')).toBeNull();

    // The turn settles: the chip returns.
    mockChatStatus = 'idle';
    rerender(<ChatPanel sessionId="test" />);
    expect(screen.getByTestId('suggestion-chip')).toBeTruthy();
  });
});

describe('ChatPanel composer focus', () => {
  // The composer's own mount autofocus has always been guarded (touch devices
  // pop the software keyboard and scroll the view). ChatPanel then focused it
  // through the handle on mount, on every session switch, and again on
  // `?prompt=` seeding — with no mobile check — so the guard only ever
  // protected the dashboard and onboarding composers.
  it('reaches for the guarded focus, never the unguarded one, on mount', () => {
    render(<ChatPanel sessionId="test" />);
    expect(chatInputFocusIfDesktop).toHaveBeenCalled();
    expect(chatInputFocus).not.toHaveBeenCalled();
  });

  it('reaches for the guarded focus on a session switch', () => {
    const { rerender } = render(<ChatPanel sessionId="test" />);
    chatInputFocusIfDesktop.mockClear();
    chatInputFocus.mockClear();

    rerender(<ChatPanel sessionId="other" />);

    expect(chatInputFocusIfDesktop).toHaveBeenCalled();
    expect(chatInputFocus).not.toHaveBeenCalled();
  });

  it('reaches for the guarded focus when a launch prompt seeds the composer', () => {
    render(<ChatPanel sessionId="test" launchPrompt="re-run this" />);
    expect(chatInputFocusIfDesktop).toHaveBeenCalled();
    expect(chatInputFocus).not.toHaveBeenCalled();
  });

  it('focuses the composer an Ask DorkBot seed opens, which it never types into', () => {
    // BC-48 says "empty AND focused", and the two halves have different owners:
    // the seed hook is what leaves the box empty, and this effect is the whole
    // of what puts the caret in it. Nothing else focuses on a seeded launch —
    // `useDorkBotSeed` has no `onSeeded` — so if this stopped firing, Ask
    // DorkBot would land somebody in a conversation they have to click into.
    render(<ChatPanel sessionId="test" launchSeed="dorkbot-help" />);
    expect(chatInputFocusIfDesktop).toHaveBeenCalled();
    expect(chatInputFocus).not.toHaveBeenCalled();
  });
});

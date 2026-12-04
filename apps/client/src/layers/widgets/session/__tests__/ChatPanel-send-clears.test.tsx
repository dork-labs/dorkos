// @vitest-environment jsdom
/** The composer empties when the words are genuinely on their way, and not one moment sooner. */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, act, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockSession, createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { Transport } from '@dorkos/shared/transport';
import type { useInputAutocomplete } from '@/layers/features/chat';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';

const routerSearch = vi.hoisted(() => ({ current: {} as Record<string, string> }));

// The durable stream: attach/connect must never open a real fetch in jsdom.
// Exercise the supported upload seam instead of the retired host content callback.
const uploadOverride = vi.hoisted(() => ({
  run: undefined as undefined | (() => Promise<string[]>),
}));
// The out-of-usage banner and its composer pause read the session's account (spec
// claude-account-ui §6.7); they have their own tests, and this file's narrow mocks do not carry
// what they read.
vi.mock('@/layers/features/continue-on-account', () => ({
  AccountLimitBanner: () => null,
  AccountLimitMarker: () => null,
  useLimitComposer: () => ({ canSubmit: true, placeholder: null }),
  useSessionHasLimit: () => false,
}));

vi.mock('@/layers/features/chat/model/use-file-upload', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/layers/features/chat/model/use-file-upload')>();
  return {
    ...actual,
    useFileUpload: () => {
      const upload = actual.useFileUpload();
      return uploadOverride.run
        ? { ...upload, hasPendingFiles: true, uploadAndGetPaths: uploadOverride.run }
        : upload;
    },
  };
});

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
  useSearch: () => routerSearch.current,
  useLocation: () => ({ pathname: '/session' }),
}));

vi.mock('@/layers/entities/config/model/use-config', () => ({
  useConfig: () => ({ data: { version: '0.58.0', latestVersion: null } }),
}));

// The panel's neighbours. None of them is the subject; each would otherwise
// drag in a provider stack of its own.
const runtimeChip = vi.hoisted(() => ({ runtime: null as string | null }));
vi.mock('../ui/SessionTranscript', () => ({
  SessionTranscript: () => <div data-testid="chat-message-area" />,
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
  useRuntimeChip: () => runtimeChip,
  TurnFailedNotice: () => null,
  TerminalReasonChip: () => null,
}));
vi.mock('@/layers/features/chat/ui/status', () => ({
  TurnFailedNotice: () => null,
  TerminalReasonChip: () => null,
  ChatStatusSection: () => null,
}));

// The composer, reduced to a box and a send that goes through the port.
vi.mock('../ui/SessionComposer', async () => {
  const { useConversation } = await import('@/layers/features/conversation');
  return {
    SessionComposer: ({
      input,
      autocomplete,
      agentLookupError,
      onRetryAgentLookup,
    }: {
      input: string;
      autocomplete: ReturnType<typeof useInputAutocomplete>;
      agentLookupError?: boolean;
      onRetryAgentLookup?: () => void;
    }) => {
      const { target } = useConversation();
      return (
        <div>
          {agentLookupError && (
            <>
              <span>Couldn’t check this folder.</span>
              <button onClick={onRetryAgentLookup}>Check again</button>
            </>
          )}
          <textarea
            data-testid="composer"
            value={input}
            onChange={(e) => {
              autocomplete.handleInputChange(e.target.value);
              autocomplete.handleCursorChange(e.target.selectionStart);
            }}
          />
          {autocomplete.commands.show &&
            autocomplete.commands.filtered
              .filter((row) => row.packageCommandReference)
              .map((row) => (
                <button key={row.fullCommand} onClick={() => autocomplete.handleCommandSelect(row)}>
                  {row.fullCommand}
                </button>
              ))}
          <button data-testid="send" onClick={() => void target?.send({ text: input })}>
            send
          </button>
          <input
            type="file"
            aria-label="Attach a file"
            onChange={(event) => target?.attachments?.add(Array.from(event.target.files ?? []))}
          />
          {target?.attachments?.staged.map(({ id, file }) => (
            <span key={id}>{file.name}</span>
          ))}
        </div>
      );
    },
  };
});

import { ChatPanel } from '../ui/ChatPanel';
import { TransportProvider, useAgentBirthStore, useAppStore } from '@/layers/shared/model';
import {
  useSessionChatStore,
  useSessionListStore,
  useSessionStreamStore,
  resetSessionStreamBinding,
  clearSessionRouteContext,
  setSessionRouteContext,
  useSessionStatus,
} from '@/layers/entities/session';

const SESSION_ID = 's1';

/** The draft this session is holding right now, straight out of the store. */
function draft(): string {
  return useSessionChatStore.getState().getSession(SESSION_ID).input;
}

function renderPanel(
  transport: Transport,
  uploadAndGetPaths?: () => Promise<string[]>,
  seedQuery?: (queryClient: QueryClient) => void,
  panelProps?: Partial<React.ComponentProps<typeof ChatPanel>>,
  controls?: React.ReactNode
) {
  uploadOverride.run = uploadAndGetPaths;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  seedQuery?.(queryClient);
  return render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        {controls}
        <ChatPanel sessionId={SESSION_ID} {...panelProps} />
      </TransportProvider>
    </QueryClientProvider>
  );
}

/** Type something and press the panel's own submit. */
async function send(text: string) {
  const composer = screen.getByTestId('composer') as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    'value'
  )!.set!;
  act(() => {
    setter.call(composer, text);
    composer.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await waitFor(() => expect(draft()).toBe(text));
  await act(async () => {
    screen.getByTestId('send').click();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  routerSearch.current = {};
  runtimeChip.runtime = null;
  useAppStore.setState({ selectedCwd: null });
  useAgentBirthStore.setState({ records: {} });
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

afterEach(() => {
  cleanup();
  clearSessionRouteContext(SESSION_ID);
});

describe('ChatPanel — the send owns the clear (DOR-1354)', () => {
  it('waits for newborn-agent provenance, then starts Codex with the registered path', async () => {
    let resolveAgent!: (agent: AgentManifest | null) => void;
    const getAgentByPath = vi.fn(
      () =>
        new Promise<AgentManifest | null>((resolve) => {
          resolveAgent = resolve;
        })
    );
    const postMessage = vi
      .fn()
      .mockImplementation((sessionId: string) => Promise.resolve({ sessionId }));
    useAppStore.setState({ selectedCwd: '/test/dir' });
    useAgentBirthStore.getState().register(SESSION_ID, {
      name: 'scout',
      displayName: 'Scout',
      agentId: 'agent-scout',
      bornAt: '2026-09-08T00:00:00.000Z',
      path: '/test/dir',
      runtime: 'codex',
      kickoffMessage: '<dork-kickoff>Say hello</dork-kickoff>',
    });

    renderPanel(createMockTransport({ getAgentByPath, postMessage }), undefined, undefined, {
      launchRuntime: 'codex',
    });
    await waitFor(() => expect(getAgentByPath).toHaveBeenCalledWith('/test/dir'));

    expect(postMessage).not.toHaveBeenCalled();
    expect(useAgentBirthStore.getState().records[SESSION_ID].fired).toBe(false);

    act(() => {
      resolveAgent({
        workspace: { mode: 'home' },
        id: 'agent-scout',
        name: 'scout',
        description: '',
        runtime: 'codex',
        capabilities: [],
        behavior: { responseMode: 'always' },
        registeredAt: '2026-09-08T00:00:00.000Z',
        registeredBy: 'test',
        personaEnabled: true,
        mcpServers: [],
      });
    });

    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
    expect(postMessage).toHaveBeenCalledWith(
      SESSION_ID,
      '<dork-kickoff>Say hello</dork-kickoff>',
      '/test/dir',
      expect.objectContaining({ runtime: 'codex', agentPath: '/test/dir' })
    );
  });

  it('keeps a manual first send closed while agent provenance is pending', async () => {
    const getAgentByPath = vi.fn(() => new Promise<never>(() => {}));
    const postMessage = vi
      .fn()
      .mockImplementation((sessionId: string) => Promise.resolve({ sessionId }));

    useAppStore.setState({ selectedCwd: '/test/dir' });
    renderPanel(createMockTransport({ getAgentByPath, postMessage }));
    await waitFor(() => expect(getAgentByPath).toHaveBeenCalledWith('/test/dir'));
    await send('wait for provenance');

    expect(postMessage).not.toHaveBeenCalled();
    expect(draft()).toBe('wait for provenance');
  });

  it('keeps an auto-send launch armed until agent provenance resolves', async () => {
    let resolveAgent!: (agent: AgentManifest | null) => void;
    const getAgentByPath = vi.fn(
      () =>
        new Promise<AgentManifest | null>((resolve) => {
          resolveAgent = resolve;
        })
    );
    const postMessage = vi
      .fn()
      .mockImplementation((sessionId: string) => Promise.resolve({ sessionId }));
    const onLaunchConsumed = vi.fn();
    const streamState = useSessionStreamStore.getState().getSession(SESSION_ID);
    useSessionStreamStore.setState({
      sessions: { [SESSION_ID]: { ...streamState, streamReadyCursor: 0 } },
      sessionAccessOrder: [SESSION_ID],
    });
    useAppStore.setState({ selectedCwd: '/test/dir' });

    renderPanel(createMockTransport({ getAgentByPath, postMessage }), undefined, undefined, {
      launchPrompt: 'run after provenance resolves',
      launchSend: true,
      onLaunchConsumed,
    });
    await waitFor(() => expect(getAgentByPath).toHaveBeenCalledWith('/test/dir'));
    await waitFor(() => expect(draft()).toBe('run after provenance resolves'));

    expect(postMessage).not.toHaveBeenCalled();
    expect(onLaunchConsumed).not.toHaveBeenCalled();

    act(() => {
      resolveAgent({
        workspace: { mode: 'home' },
        id: 'agent-a',
        name: 'agent-a',
        description: '',
        runtime: 'claude-code',
        capabilities: [],
        behavior: { responseMode: 'always' },
        registeredAt: '2026-09-06T00:00:00.000Z',
        registeredBy: 'test',
        personaEnabled: true,
        mcpServers: [],
      });
    });

    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
    expect(postMessage.mock.calls[0]?.[3]).toMatchObject({ agentPath: '/test/dir' });
    expect(onLaunchConsumed).toHaveBeenCalledTimes(1);
  });

  it('keeps a first send closed until a failed agent lookup is retried', async () => {
    const getAgentByPath = vi
      .fn()
      .mockRejectedValueOnce(new Error('temporary lookup failure'))
      .mockResolvedValue(null);
    const postMessage = vi
      .fn()
      .mockImplementation((sessionId: string) => Promise.resolve({ sessionId }));

    useAppStore.setState({ selectedCwd: '/test/dir' });
    renderPanel(createMockTransport({ getAgentByPath, postMessage }));
    await waitFor(() => expect(getAgentByPath).toHaveBeenCalledWith('/test/dir'));
    await send('do not lose my owner');

    expect(postMessage).not.toHaveBeenCalled();
    expect(draft()).toBe('do not lose my owner');
    expect(screen.getByText('Couldn’t check this folder.')).toBeInTheDocument();
    screen.getByRole('button', { name: 'Check again' }).click();
    await waitFor(() => expect(getAgentByPath).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByText('Couldn’t check this folder.')).not.toBeInTheDocument()
    );
    expect(draft()).toBe('do not lose my owner');

    await send('ordinary directories stay unowned');
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
    expect(postMessage.mock.calls[0]?.[3]).not.toHaveProperty('agentPath');
  });

  it('empties the composer once the trigger has been accepted', async () => {
    // **Seeded defect:** drop `{ clearInput: true }` from `sendMessage` in `ChatPanel` and this
    // is the only assertion in the client suite that goes red.
    const postMessage = vi
      .fn()
      .mockImplementation((sessionId: string) => Promise.resolve({ sessionId }));

    renderPanel(createMockTransport({ postMessage }));
    await send('ship it');

    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
    expect(postMessage.mock.calls[0][1]).toBe('ship it');
    await waitFor(() => expect(draft()).toBe(''));
  });

  it.each([true, false])(
    'keeps the installed picker choice and attached files through first Send (accepted=%s)',
    async (accepted) => {
      const cwd = '/test/dir';
      const row = {
        fullCommand: '/greet',
        command: 'greet',
        description: 'Greet a teammate',
        packageCommandReference: 'a'.repeat(64),
      };
      const getCommands = vi
        .fn<Transport['getCommands']>()
        .mockResolvedValue({ commands: [row], lastScanned: 'now' });
      let settle!: () => void;
      const postMessage = vi.fn<Transport['postMessage']>().mockImplementation(
        () =>
          new Promise((resolve, reject) => {
            settle = () =>
              accepted
                ? resolve({ sessionId: SESSION_ID })
                : reject(
                    Object.assign(new Error('This command has changed.'), {
                      code: 'package_command_unavailable',
                    })
                  );
          })
      );
      useAppStore.setState({ selectedCwd: cwd });
      routerSearch.current = { dir: cwd };
      runtimeChip.runtime = 'claude-code';
      setSessionRouteContext(SESSION_ID, { draft: true, cwd });
      renderPanel(createMockTransport({ getCommands, postMessage }), async () => [
        cwd + '/f341d9d1-greeting.txt',
      ]);
      await waitFor(() =>
        expect(getCommands).toHaveBeenCalledWith(false, cwd, {
          sessionId: SESSION_ID,
          runtime: undefined,
        })
      );
      fireEvent.input(screen.getByTestId('composer'), { target: { value: '/gr' } });
      fireEvent.click(await screen.findByRole('button', { name: '/greet' }));
      fireEvent.input(screen.getByTestId('composer'), { target: { value: '/greet Alice' } });
      fireEvent.change(screen.getByLabelText('Attach a file'), {
        target: { files: [new File(['hello'], 'greeting.txt', { type: 'text/plain' })] },
      });
      fireEvent.click(screen.getByTestId('send'));
      await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
      const params = postMessage.mock.calls[0]!;
      expect(params.slice(0, 3)).toEqual([SESSION_ID, '/greet Alice', cwd]);
      expect(params[3]).toMatchObject({
        packageCommand: {
          kind: 'selected',
          reference: row.packageCommandReference,
          attachments: [{ filename: 'f341d9d1-greeting.txt' }],
        },
      });
      expect(params[3]).not.toHaveProperty('runtime');
      expect(draft()).toBe('/greet Alice');
      expect(screen.getByText('greeting.txt')).toBeTruthy();
      await act(async () => settle());
      await waitFor(() => expect(draft()).toBe(accepted ? '' : '/greet Alice'));
      expect(Boolean(screen.queryByText('greeting.txt'))).toBe(!accepted);
      expect(postMessage).toHaveBeenCalledTimes(1);
    }
  );

  it('leaves the words in the box when the attachment transform throws', async () => {
    // DOR-480, restated at the new seam: the clear runs INSIDE the submit, after the transform
    // succeeds.
    const postMessage = vi
      .fn()
      .mockImplementation((sessionId: string) => Promise.resolve({ sessionId }));
    const uploadAndGetPaths = vi
      .fn()
      .mockRejectedValue(new Error('The attachment did not upload.'));

    renderPanel(createMockTransport({ postMessage }), uploadAndGetPaths);
    await send('look at this file');

    await waitFor(() => expect(uploadAndGetPaths).toHaveBeenCalledTimes(1));
    // Nothing was sent, and the sentence is still exactly where it was typed.
    expect(postMessage).not.toHaveBeenCalled();
    expect(draft()).toBe('look at this file');
  });

  it('sends the original files and keeps later text and files while first-turn settings save', async () => {
    let confirm!: () => void;
    const saved = new Promise<void>((resolve) => {
      confirm = resolve;
    });
    const transport = createMockTransport({
      updateSession: vi.fn(async () => {
        await saved;
        return createMockSession({ id: SESSION_ID, model: 'chosen-model' });
      }),
      postMessage: vi.fn(async (sessionId: string) => ({ sessionId })),
      uploadFiles: vi.fn<Transport['uploadFiles']>(async (files) =>
        files.map((file) => ({
          originalName: file.name,
          filename: file.name,
          savedPath: '/test/dir/' + file.name,
          size: 1,
          mimeType: 'text/plain',
        }))
      ),
    });
    function SettingsControl() {
      const { updateSession } = useSessionStatus(SESSION_ID, null, false, 'codex');
      return (
        <button onClick={() => void updateSession({ model: 'chosen-model' })}>Save model</button>
      );
    }
    useAppStore.setState({ selectedCwd: '/test/dir' });
    routerSearch.current = { dir: '/test/dir' };
    setSessionRouteContext(SESSION_ID, { cwd: '/test/dir', draft: true, runtime: 'codex' });
    renderPanel(transport, undefined, undefined, { launchRuntime: 'codex' }, <SettingsControl />);
    await waitFor(() => expect(transport.getAgentByPath).toHaveBeenCalledWith('/test/dir'));
    const attach = (name: string) =>
      fireEvent.change(screen.getByLabelText('Attach a file'), {
        target: { files: [new File(['x'], name, { type: 'text/plain' })] },
      });
    attach('first.txt');
    fireEvent.click(screen.getByRole('button', { name: 'Save model' }));
    await send('first message');
    expect(transport.uploadFiles).not.toHaveBeenCalled();
    fireEvent.input(screen.getByTestId('composer'), { target: { value: 'next message' } });
    attach('next.txt');
    await act(async () => confirm());
    await waitFor(() => expect(transport.postMessage).toHaveBeenCalledTimes(1));
    expect(vi.mocked(transport.uploadFiles).mock.calls[0][0].map((file) => file.name)).toEqual([
      'first.txt',
    ]);
    expect(vi.mocked(transport.postMessage).mock.calls[0][1]).toBe(
      'Please read the following uploaded file(s):\n- first.txt\n\nfirst message'
    );
    expect(screen.queryByText('first.txt')).not.toBeInTheDocument();
    expect(screen.getByText('next.txt')).toBeInTheDocument();
    expect(draft()).toBe('next message');
  });
});

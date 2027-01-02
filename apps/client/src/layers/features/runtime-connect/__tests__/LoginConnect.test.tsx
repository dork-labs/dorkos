// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { act, render, screen, cleanup, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { SystemRequirements } from '@dorkos/shared/agent-runtime';
import type { DelegatedLoginResult } from '@dorkos/shared/runtime-connect';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import { RuntimeSetupDialog } from '@/layers/entities/runtime';
import { renderRuntimeConnect } from '../ui/RuntimeConnectFlow';
import { LoginConnect } from '../ui/LoginConnect';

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
  vi.clearAllMocks();
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Render a bare connect flow with the providers its mutations need. */
function renderFlow(
  ui: ReactNode,
  overrides: Partial<Parameters<typeof createMockTransport>[0]> = {}
) {
  const transport = createMockTransport(overrides);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>{ui}</TransportProvider>
    </QueryClientProvider>
  );
  return transport;
}

// A connect-then-ready pair so the integration tests can prove the runtime
// flips to Ready via ['requirements'] invalidation (no manual "Check again").
function connectThenReady(type: string, connectLabel: string) {
  const connect: SystemRequirements = {
    runtimes: {
      [type]: {
        state: 'connect',
        connect: { kind: 'login', label: connectLabel },
        dependencies: [
          { name: `${type} CLI`, description: 'binary', status: 'satisfied' },
          { name: `${type} auth`, description: 'auth', status: 'missing' },
        ],
      },
    },
  };
  const ready: SystemRequirements = {
    runtimes: {
      [type]: {
        state: 'ready',
        dependencies: [{ name: `${type} CLI`, description: 'binary', status: 'satisfied' }],
      },
    },
  };
  return { connect, ready };
}

/** Render the live dialog so the requirements query genuinely refetches after invalidation. */
function renderDialog(
  type: string,
  overrides: Partial<Parameters<typeof createMockTransport>[0]> = {}
) {
  const transport = createMockTransport({
    getCapabilities: vi.fn().mockResolvedValue({
      capabilities: { [type]: { type } },
      defaultRuntime: type,
    }),
    ...overrides,
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  render(
    <RuntimeSetupDialog
      runtime={type}
      open
      onOpenChange={vi.fn()}
      renderConnect={renderRuntimeConnect}
    />,
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          <TransportProvider transport={transport}>{children}</TransportProvider>
        </QueryClientProvider>
      ),
    }
  );
  return transport;
}

describe('LoginConnect — Codex (task 2.4)', () => {
  it('stores a pasted key, flips Codex to Ready, and never renders the key', async () => {
    // Purpose: the sanctioned paste-key path posts the credential and (via
    // ['requirements'] invalidation) refetches Codex to Ready — while the secret
    // never appears as visible text or a readable field afterwards.
    const user = userEvent.setup();
    const SECRET = 'sk-codex-supersecret-999';
    const { connect, ready } = connectThenReady('codex', 'Connect Codex');
    let call = 0;
    const transport = renderDialog('codex', {
      checkRequirements: vi.fn(() => {
        call += 1;
        return Promise.resolve(call === 1 ? connect : ready);
      }),
      storeRuntimeCredential: vi.fn().mockResolvedValue({ ref: 'file:codex' }),
    });

    // The key form is progressive disclosure — reveal it first.
    await user.click(await screen.findByRole('button', { name: 'Use an API key instead' }));
    const input = await screen.findByLabelText('OpenAI API key');
    expect(input).toHaveAttribute('type', 'password');
    await user.type(input, SECRET);
    await user.click(screen.getByRole('button', { name: 'Save key' }));

    expect(transport.storeRuntimeCredential).toHaveBeenCalledWith('codex', SECRET);

    await waitFor(() => {
      expect(screen.getByTestId('runtime-ready-codex')).toBeInTheDocument();
    });
    // The secret is gone: not visible text, not a readable field value.
    expect(screen.queryByText(SECRET)).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue(SECRET)).not.toBeInTheDocument();
  });

  it('signs in with ChatGPT, shows progress, and flips to Ready on completion', async () => {
    // Purpose: the delegated `codex login` path shows honest progress while the
    // CLI login runs and flips Codex to Ready once completion is detected.
    const user = userEvent.setup();
    const { connect, ready } = connectThenReady('codex', 'Connect Codex');
    const login = deferred<DelegatedLoginResult>();
    let call = 0;
    renderDialog('codex', {
      checkRequirements: vi.fn(() => {
        call += 1;
        return Promise.resolve(call === 1 ? connect : ready);
      }),
      delegateRuntimeLogin: vi.fn(() => login.promise),
    });

    await user.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }));
    expect(await screen.findByTestId('connect-progress')).toBeInTheDocument();

    await act(async () => {
      login.resolve({ ok: true });
    });
    await waitFor(() => {
      expect(screen.getByTestId('runtime-ready-codex')).toBeInTheDocument();
    });
  });

  it('shows an honest, retryable error when the delegated login times out', async () => {
    // Purpose: a hung/denied login must not fake success — it surfaces the
    // server's honest message and a retry, and never flips to Ready.
    const user = userEvent.setup();
    const { connect } = connectThenReady('codex', 'Connect Codex');
    renderDialog('codex', {
      checkRequirements: vi.fn().mockResolvedValue(connect),
      delegateRuntimeLogin: vi
        .fn()
        .mockResolvedValue({ ok: false, error: 'Sign-in timed out. Please try again.' }),
    });

    await user.click(await screen.findByRole('button', { name: 'Sign in with ChatGPT' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Sign-in timed out. Please try again.'
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByTestId('runtime-ready-codex')).not.toBeInTheDocument();
  });

  it('renders no install affordance for Codex (binary already resolved)', () => {
    // Purpose: Codex's flow is auth-only — the vendored binary is resolved in
    // T0, so no "Install" CTA should appear alongside the connect flow.
    renderFlow(<LoginConnect type="codex" />);
    expect(screen.queryByRole('button', { name: /install/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in with ChatGPT' })).toBeInTheDocument();
  });
});

describe('LoginConnect — Sign in again from Ready (DOR-438)', () => {
  const CLAUDE_READY: SystemRequirements = {
    runtimes: {
      'claude-code': {
        state: 'ready',
        dependencies: [{ name: 'Claude Code CLI', description: 'binary', status: 'satisfied' }],
      },
    },
  };

  it('replaces a stale key from a ready runtime and refetches requirements', async () => {
    // Purpose: "Ready" only fingerprints the credential, so a stale key still
    // reads Ready. The Sign in again affordance reopens the SAME login flow, and
    // the key path OVERWRITES the stored credential, then invalidates
    // ['requirements'] so readiness is re-checked (no manual "Check again").
    const user = userEvent.setup();
    const NEW_KEY = 'sk-ant-fresh-replacement-123';
    const transport = renderDialog('claude-code', {
      checkRequirements: vi.fn().mockResolvedValue(CLAUDE_READY),
      storeRuntimeCredential: vi.fn().mockResolvedValue({ ref: 'file:anthropic' }),
    });

    // Ready — the calm state — but a quiet Sign in again is offered.
    await screen.findByTestId('runtime-ready-claude-code');
    await user.click(screen.getByTestId('runtime-reconnect-claude-code'));

    // Replace the stored key via the same paste-key path.
    await user.click(await screen.findByRole('button', { name: 'Use an API key instead' }));
    await user.type(await screen.findByLabelText('Anthropic API key'), NEW_KEY);
    await user.click(screen.getByRole('button', { name: 'Save key' }));

    expect(transport.storeRuntimeCredential).toHaveBeenCalledWith('claude-code', NEW_KEY);
    // The successful save invalidates ['requirements'] → a second check fires.
    await waitFor(() => {
      expect(transport.checkRequirements).toHaveBeenCalledTimes(2);
    });
  });

  it('reopens the delegated sign-in for a ready runtime too', async () => {
    // Purpose: the sign-in half of the flow is reachable from Ready as well —
    // an expired host login is fixed by signing in again, not only by a key.
    const user = userEvent.setup();
    const transport = renderDialog('claude-code', {
      checkRequirements: vi.fn().mockResolvedValue(CLAUDE_READY),
      delegateRuntimeLogin: vi.fn().mockResolvedValue({ ok: true }),
    });

    await screen.findByTestId('runtime-ready-claude-code');
    await user.click(screen.getByTestId('runtime-reconnect-claude-code'));
    await user.click(await screen.findByRole('button', { name: 'Sign in' }));

    // No account pin from the settings surface: it reconnects the runtime, not
    // one session's account, so it signs into whichever account DorkOS runs new
    // sessions on. The session-scoped pin belongs to the chat card (DOR-1651).
    expect(transport.delegateRuntimeLogin).toHaveBeenCalledWith('claude-code', {
      accountId: 'default',
      sessionId: undefined,
    });
  });
});

describe('LoginConnect — Claude (task 2.5)', () => {
  it('delegate-login flips Claude to Ready on completion', async () => {
    // Purpose: Claude stays delegate-first — the Sign in button runs the
    // delegated login and flips to Ready, no reimplemented claude.ai OAuth.
    const user = userEvent.setup();
    const { connect, ready } = connectThenReady('claude-code', 'Connect Claude Code');
    let call = 0;
    renderDialog('claude-code', {
      checkRequirements: vi.fn(() => {
        call += 1;
        return Promise.resolve(call === 1 ? connect : ready);
      }),
      delegateRuntimeLogin: vi.fn().mockResolvedValue({ ok: true }),
    });

    await user.click(await screen.findByRole('button', { name: 'Sign in' }));
    await waitFor(() => {
      expect(screen.getByTestId('runtime-ready-claude-code')).toBeInTheDocument();
    });
  });

  it('stores a pasted Anthropic key without echoing the secret', async () => {
    // Purpose: the paste-key path stores an ANTHROPIC key by reference; the
    // secret never becomes a readable field after submit.
    const user = userEvent.setup();
    const SECRET = 'sk-ant-secret-777';
    const transport = renderFlow(<LoginConnect type="claude-code" />, {
      storeRuntimeCredential: vi.fn().mockResolvedValue({ ref: 'file:anthropic' }),
    });

    await user.click(screen.getByRole('button', { name: 'Use an API key instead' }));
    const input = screen.getByLabelText('Anthropic API key');
    await user.type(input, SECRET);
    await user.click(screen.getByRole('button', { name: 'Save key' }));

    expect(transport.storeRuntimeCredential).toHaveBeenCalledWith('claude-code', SECRET);
    await waitFor(() => {
      expect(screen.getByTestId('connect-connected')).toBeInTheDocument();
    });
    expect(screen.queryByDisplayValue(SECRET)).not.toBeInTheDocument();
  });

  it('exposes only delegate + paste-key affordances (no claude.ai OAuth UI)', async () => {
    // Purpose: the Non-Goal — Claude connect never renders a reimplemented
    // claude.ai browser OAuth. Only the delegate sign-in + paste-key exist.
    const user = userEvent.setup();
    renderFlow(<LoginConnect type="claude-code" />);
    const surface = screen.getByTestId('login-connect-claude-code');
    expect(within(surface).getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    // The key path is one quiet tap away, not gone — reveal it.
    await user.click(within(surface).getByRole('button', { name: 'Use an API key instead' }));
    expect(within(surface).getByLabelText('Anthropic API key')).toBeInTheDocument();
    expect(within(surface).queryByText(/claude\.ai/i)).not.toBeInTheDocument();
    expect(within(surface).queryByRole('button', { name: /authorize/i })).not.toBeInTheDocument();
  });

  it('keeps sign in primary and the key form behind a toggle, with a way back', async () => {
    // Purpose: when a runtime offers both a delegated login and a key, sign in is
    // the only thing shown at first; the key form is one tap away and reversible.
    const user = userEvent.setup();
    renderFlow(<LoginConnect type="claude-code" />);
    const surface = within(screen.getByTestId('login-connect-claude-code'));

    // Sign in is visible; the key field is not, until asked for.
    expect(surface.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(surface.queryByLabelText('Anthropic API key')).not.toBeInTheDocument();

    await user.click(surface.getByRole('button', { name: 'Use an API key instead' }));
    expect(surface.getByLabelText('Anthropic API key')).toBeInTheDocument();

    // And there is a way back that hides the key form again.
    await user.click(surface.getByRole('button', { name: 'Back to sign in' }));
    expect(surface.queryByLabelText('Anthropic API key')).not.toBeInTheDocument();
  });
});

// DOR-2123 (report FB-48): check the key before saving it, give me a Test
// button, and tell me whether a key is already saved.
describe('LoginConnect — the key form checks, tests, and remembers', () => {
  it('says a key is already saved by its last four characters, for Claude', async () => {
    const user = userEvent.setup();
    renderFlow(<LoginConnect type="claude-code" />, {
      getRuntimeKeyStatus: vi.fn().mockResolvedValue({ key: { saved: true, last4: 'cho1' } }),
    });

    await user.click(screen.getByRole('button', { name: 'Use an API key instead' }));

    expect(await screen.findByLabelText('Anthropic API key')).toHaveAttribute(
      'placeholder',
      'Saved key ends in cho1. Paste to replace.'
    );
  });

  it('shows no saved hint for Codex, whose key DorkOS never holds a copy of', async () => {
    const user = userEvent.setup();
    renderFlow(<LoginConnect type="codex" />, {
      getRuntimeKeyStatus: vi.fn().mockResolvedValue({ key: { saved: false } }),
    });

    await user.click(screen.getByRole('button', { name: 'Use an API key instead' }));

    expect(await screen.findByLabelText('OpenAI API key')).toHaveAttribute('placeholder', 'sk-…');
    // With nothing saved and nothing typed there is nothing to test yet.
    expect(screen.getByRole('button', { name: 'Test key' })).toBeDisabled();
  });

  it('tests a pasted key without saving it', async () => {
    const user = userEvent.setup();
    const transport = renderFlow(<LoginConnect type="claude-code" />, {
      checkRuntimeCredential: vi.fn().mockResolvedValue({ ok: true }),
    });

    await user.click(screen.getByRole('button', { name: 'Use an API key instead' }));
    await user.type(await screen.findByLabelText('Anthropic API key'), 'sk-ant-good');
    await user.click(screen.getByRole('button', { name: 'Test key' }));

    expect(await screen.findByText('Key works')).toBeInTheDocument();
    expect(transport.checkRuntimeCredential).toHaveBeenCalledWith('claude-code', 'sk-ant-good');
    expect(transport.storeRuntimeCredential).not.toHaveBeenCalled();
  });

  it('reports a refused key in the service’s own words, as a plain line', async () => {
    const user = userEvent.setup();
    renderFlow(<LoginConnect type="claude-code" />, {
      checkRuntimeCredential: vi.fn().mockResolvedValue({
        ok: false,
        reason: 'rejected',
        message: 'That key was not accepted. Check it and try again.',
      }),
    });

    await user.click(screen.getByRole('button', { name: 'Use an API key instead' }));
    await user.type(await screen.findByLabelText('Anthropic API key'), 'sk-ant-bad');
    await user.click(screen.getByRole('button', { name: 'Test key' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That key was not accepted. Check it and try again.'
    );
    // No Retry: the key is fixed in the field above, then Test again.
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('saves nothing when the key is refused, and keeps it on screen to fix', async () => {
    const user = userEvent.setup();
    const SECRET = 'sk-ant-typo-123';
    const transport = renderFlow(<LoginConnect type="claude-code" />, {
      checkRuntimeCredential: vi.fn().mockResolvedValue({
        ok: false,
        reason: 'unreachable',
        message: 'Couldn’t reach api.anthropic.com. Check the base URL and whether you’re online.',
      }),
    });

    await user.click(screen.getByRole('button', { name: 'Use an API key instead' }));
    await user.type(await screen.findByLabelText('Anthropic API key'), SECRET);
    await user.click(screen.getByRole('button', { name: 'Save key' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t reach api.anthropic.com. Check the base URL and whether you’re online.'
    );
    expect(transport.storeRuntimeCredential).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Anthropic API key')).toHaveValue(SECRET);
  });
});

describe('LoginConnect — the Test result says WHICH key it is about', () => {
  it('says "Your saved key works" when the field is empty, "Key works" when typed', async () => {
    const user = userEvent.setup();
    const transport = renderFlow(<LoginConnect type="claude-code" />, {
      getRuntimeKeyStatus: vi.fn().mockResolvedValue({ key: { saved: true, last4: 'cho1' } }),
      checkRuntimeCredential: vi.fn().mockResolvedValue({ ok: true }),
    });

    await user.click(screen.getByRole('button', { name: 'Use an API key instead' }));
    await screen.findByLabelText('Anthropic API key');
    await user.click(await screen.findByRole('button', { name: 'Test key' }));

    expect(await screen.findByText('Your saved key works')).toBeInTheDocument();
    expect(transport.checkRuntimeCredential).toHaveBeenCalledWith('claude-code', null);

    await user.type(screen.getByLabelText('Anthropic API key'), 'sk-ant-typed');
    await user.click(screen.getByRole('button', { name: 'Test key' }));

    expect(await screen.findByText('Key works')).toBeInTheDocument();
    expect(screen.queryByText('Your saved key works')).not.toBeInTheDocument();
  });
});

describe('LoginConnect — the key form stays put while it works', () => {
  it('keeps the field mounted and read-only while the save is in flight', async () => {
    const user = userEvent.setup();
    const gate = deferred<{ ok: true }>();
    renderFlow(<LoginConnect type="claude-code" />, {
      checkRuntimeCredential: vi.fn(() => gate.promise),
    });

    await user.click(screen.getByRole('button', { name: 'Use an API key instead' }));
    await user.type(await screen.findByLabelText('Anthropic API key'), 'sk-ant-in-flight');
    await user.click(screen.getByRole('button', { name: 'Save key' }));

    // Still on the page, so the panel keeps its height and scroll position.
    expect(await screen.findByTestId('connect-progress')).toHaveTextContent('Checking your key…');
    expect(screen.getByLabelText('Anthropic API key')).toHaveValue('sk-ant-in-flight');
    expect(screen.getByLabelText('Anthropic API key')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save key' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Test key' })).toBeDisabled();

    await act(async () => {
      gate.resolve({ ok: true });
    });
  });

  it('is just as read-only while a Test is in flight', async () => {
    const user = userEvent.setup();
    const gate = deferred<{ ok: true }>();
    renderFlow(<LoginConnect type="claude-code" />, {
      checkRuntimeCredential: vi.fn(() => gate.promise),
    });

    await user.click(screen.getByRole('button', { name: 'Use an API key instead' }));
    await user.type(await screen.findByLabelText('Anthropic API key'), 'sk-ant-being-tested');
    await user.click(screen.getByRole('button', { name: 'Test key' }));

    expect(await screen.findByTestId('connect-progress')).toHaveTextContent('Checking your key…');
    expect(screen.getByLabelText('Anthropic API key')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Test key' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save key' })).toBeDisabled();

    await act(async () => {
      gate.resolve({ ok: true });
    });
    expect(await screen.findByText('Key works')).toBeInTheDocument();
    expect(screen.getByLabelText('Anthropic API key')).toBeEnabled();
  });

  it('shows one message at a time, and refocuses the key field after a refusal', async () => {
    const user = userEvent.setup();
    renderFlow(<LoginConnect type="claude-code" />, {
      checkRuntimeCredential: vi.fn().mockResolvedValue({
        ok: false,
        reason: 'rejected',
        message: 'That key was not accepted. Check it and try again.',
      }),
    });

    await user.click(screen.getByRole('button', { name: 'Use an API key instead' }));
    await user.type(await screen.findByLabelText('Anthropic API key'), 'sk-ant-typo');
    await user.click(screen.getByRole('button', { name: 'Test key' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save key' }));

    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(1));
    await waitFor(() => expect(screen.getByLabelText('Anthropic API key')).toHaveFocus());
  });
});

describe('LoginConnect — what a saved key changes', () => {
  const openKeyForm = async (type: string, overrides = {}) => {
    renderFlow(<LoginConnect type={type} />, overrides);
    await userEvent.click(screen.getByTestId(`login-connect-use-key-${type}`));
  };

  it('says a Claude key is used on every account, and ties it to the field', async () => {
    await openKeyForm('claude-code');
    expect(screen.getByLabelText('Anthropic API key')).toHaveAccessibleDescription(
      'Claude chats on every account will use this key, billed per use. Waiting work will use this key too.'
    );
  });

  it.each([
    ['the default', true, { 'claude-code': { runsOn: 'credits', chosenBy: 'user' } }],
    ['on, but not the default', true, {}],
    [
      'the default, but out of reach',
      false,
      { 'claude-code': { runsOn: 'credits', chosenBy: 'user' } },
    ],
  ])('leaves out chats on credits while credits are %s', async (_when, enabled, defaults) => {
    await openKeyForm('claude-code', {
      getCloudCredits: vi.fn().mockResolvedValue({
        enabled,
        killed: false,
        runtimes: { 'claude-code': 'wired' },
        defaults,
        notices: [],
      }),
    });
    expect(
      await screen.findByText(
        'Claude chats and waiting work will use this key, billed per use, except on credits.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText('Waiting work will use this key too.')).not.toBeInTheDocument();
  });

  it('says nothing for Codex', async () => {
    await openKeyForm('codex');
    expect(screen.getByLabelText('OpenAI API key')).not.toHaveAttribute('aria-describedby');
  });
});

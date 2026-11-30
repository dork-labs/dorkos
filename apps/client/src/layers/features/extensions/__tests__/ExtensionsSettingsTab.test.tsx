/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ExtensionRecordPublic } from '@dorkos/extension-api';

// Mock sonner so toast calls don't error
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    info: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
  }),
}));

// The approval queue's hook rides the global `/api/events` fan-out, which needs
// the app-level `EventStreamProvider`. Nothing here is about that stream.
vi.mock('@/layers/shared/model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/layers/shared/model')>();
  return { ...actual, useEventSubscription: () => {} };
});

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
  vi.resetAllMocks();
});

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

// Import the component after mocks are set up
import { ExtensionsSettingsTab } from '../ui/ExtensionsSettingsTab';
import { toast } from 'sonner';

// --- Fixtures ---

function makeExtension(overrides: Partial<ExtensionRecordPublic> = {}): ExtensionRecordPublic {
  return {
    id: 'test-ext',
    manifest: {
      clientApiVersion: 2,
      id: 'test-ext',
      name: 'Test Extension',
      version: '1.0.0',
      description: 'A test extension',
      author: 'Tester',
    },
    status: 'active',
    scope: 'global',
    origin: 'user',
    bundleReady: true,
    hasServerEntry: false,
    hasDataProxy: false,
    approvedToRun: true,
    shadowedBy: null,
    ...overrides,
  };
}

/** A named extension, for the order and search tests. */
function named(id: string, name: string, overrides: Partial<ExtensionRecordPublic> = {}) {
  return makeExtension({
    id,
    ...overrides,
    manifest: { clientApiVersion: 2, id, name, version: '1.0.0', ...overrides.manifest },
  });
}

function mockFetch(responses: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      // Match the most specific (longest) key so action URLs like
      // `/api/extensions/:id/enabled` win over the broader `/api/extensions` list.
      const key = Object.keys(responses)
        .filter((k) => url.includes(k))
        .sort((a, b) => b.length - a.length)[0];
      const body = key ? asPage(key, responses[key]) : { error: 'Not found' };
      return Promise.resolve({
        ok: !!key,
        status: key ? 200 : 404,
        json: async () => body,
      });
    })
  );
}

/** A list answered as its one page, the way the server pages it (DOR-4982). */
const listed = (...extensions: unknown[]) => ({ extensions, nextCursor: null });
const asPage = (key: string, body: unknown) =>
  key === '/api/extensions'
    ? listed(...(body as unknown[]))
    : Array.isArray(body)
      ? body
      : { nextCursor: null, ...(body as object) };

/** Open one extension's row, as a click on its name does. */
function openRow(id: string) {
  const row = screen.getByTestId(`extension-card-${id}`);
  const button = row.querySelector<HTMLButtonElement>('[data-row-button]');
  if (!button) throw new Error(`no row button for ${id}`);
  fireEvent.click(button);
  return row;
}

/** The names of the rows inside one section, top to bottom. */
function rowNames(section: HTMLElement): string[] {
  return Array.from(section.querySelectorAll('[data-row-button] > span:first-child')).map(
    (span) => span.textContent ?? ''
  );
}

// --- Tests ---

describe('ExtensionsSettingsTab', () => {
  // Purpose: a refused or failed list is never shown as "none installed", and
  // Try again reads it again (the sign-in bug, Nov 8).
  it('says it couldn’t load, never "none installed", and tries again', async () => {
    let attempts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.endsWith('/api/extensions?limit=200')) {
          attempts += 1;
          if (attempts === 1) {
            return Promise.resolve({ ok: false, status: 401, json: () => Promise.resolve({}) });
          }
          return Promise.resolve({ ok: true, json: async () => listed(makeExtension()) });
        }
        return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
      })
    );

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });

    const alert = await screen.findByRole('alert');
    // The two sentences, word for word: a bold title, then the line under it.
    expect(within(alert).getByText('Couldn’t load your extensions.')).toBeInTheDocument();
    expect(
      within(alert).getByText('They’re still installed, and nothing was turned off.')
    ).toBeInTheDocument();
    expect(screen.queryByTestId('no-extensions')).not.toBeInTheDocument();
    // One way out, not two: Reload waits until there is a list to reload.
    expect(screen.queryByTestId('reload-extensions-button')).not.toBeInTheDocument();

    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByTestId('extension-card-test-ext')).toBeInTheDocument();
  });

  it('counts what is installed and what needs you', async () => {
    mockFetch({
      '/api/extensions': [
        named('a', 'Alpha'),
        named('b', 'Beta', { approvedToRun: false }),
        named('c', 'Core', { origin: 'core' }),
      ],
    });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });

    expect(await screen.findByTestId('extensions-count')).toHaveTextContent(
      '2 installed · 1 needs you'
    );
  });

  describe('the row', () => {
    it('closes on Escape and gives focus back to the row', async () => {
      mockFetch({ '/api/extensions': [makeExtension()] });

      render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
      await screen.findByTestId('extension-card-test-ext');
      const row = openRow('test-ext');
      const region = within(row).getByRole('region');
      fireEvent.keyDown(region, { key: 'Escape' });

      const button = row.querySelector('[data-row-button]');
      expect(button).toHaveAttribute('aria-expanded', 'false');
      expect(button).toHaveFocus();
    });

    it('moves between rows with the arrow keys', async () => {
      mockFetch({ '/api/extensions': [named('a', 'Alpha'), named('b', 'Beta')] });

      render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
      const first = (await screen.findByTestId('extension-card-a')).querySelector<HTMLElement>(
        '[data-row-button]'
      )!;
      first.focus();
      fireEvent.keyDown(first, { key: 'ArrowDown' });

      expect(
        screen.getByTestId('extension-card-b').querySelector('[data-row-button]')
      ).toHaveFocus();
    });

    it('tells a person who approved a changed copy that any further change asks again', async () => {
      mockFetch({
        '/api/extensions': [makeExtension({ approvedToRun: true, originProblem: 'changed' })],
      });

      render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
      await screen.findByTestId('extension-card-test-ext');
      openRow('test-ext');

      expect(screen.getByTestId('extension-run-allowed-test-ext')).toHaveTextContent(
        'Any further change asks again'
      );
    });
  });

  describe('order', () => {
    // Purpose: what needs you sits on top by need then A–Z; the rest is A–Z
    // whatever the case; DorkOS's own is folded at the end.
    it('puts what needs you first, the rest A–Z, and DorkOS’s own folded last', async () => {
      mockFetch({
        '/api/extensions': [
          named('zed', 'zed'),
          named('broken', 'Broken', {
            status: 'compile_error',
            error: { code: 'COMPILE_ERROR', message: 'boom' },
          }),
          named('apple', 'Apple'),
          named('waiting', 'Waiting', { approvedToRun: false }),
          named('banana', 'banana', { status: 'disabled' }),
          named('core-a', 'Core A', { origin: 'core' }),
        ],
      });

      render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });

      const needsYou = await screen.findByTestId('needs-you-section');
      expect(rowNames(needsYou)).toEqual(['Waiting', 'Broken']);
      expect(rowNames(screen.getByTestId('installed-extensions-section'))).toEqual([
        'Apple',
        'banana',
        'zed',
      ]);
      const core = screen.getByTestId('core-extensions-section');
      expect(within(core).getByRole('button', { name: 'Comes with DorkOS · 1' })).toHaveAttribute(
        'aria-expanded',
        'false'
      );
      expect(within(core).queryByTestId('extension-card-core-a')).not.toBeInTheDocument();
      fireEvent.click(within(core).getByRole('button', { name: 'Comes with DorkOS · 1' }));
      expect(within(core).getByTestId('extension-card-core-a')).toBeInTheDocument();
    });
  });

  describe('search and filters', () => {
    it('finds by name, purpose, author and tool name', async () => {
      mockFetch({
        '/api/extensions': [
          named('ledger', 'Ledger', {
            manifest: {
              clientApiVersion: 2,
              id: 'ledger',
              name: 'Ledger',
              version: '1.0.0',
              summary: 'Tracks spending.',
            },
          }),
          named('mail', 'Mail', {
            tools: [
              { name: 'send_message', title: 'Send an email', tier: 'act', status: 'active' },
            ],
          }),
        ],
      });

      render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
      const search = await screen.findByRole('searchbox', { name: 'Search extensions' });

      fireEvent.change(search, { target: { value: 'spending' } });
      expect(screen.getByTestId('extension-card-ledger')).toBeInTheDocument();
      expect(screen.queryByTestId('extension-card-mail')).not.toBeInTheDocument();

      fireEvent.change(search, { target: { value: 'send_message' } });
      expect(screen.getByTestId('extension-card-mail')).toBeInTheDocument();
      expect(screen.queryByTestId('extension-card-ledger')).not.toBeInTheDocument();
    });
  });

  it('calls PUT /api/extensions/:id/enabled when toggling a disabled extension on', async () => {
    const ext = makeExtension({ id: 'my-ext', status: 'disabled' });
    mockFetch({
      '/api/extensions': [ext],
      '/api/extensions/my-ext/enabled': {
        extension: { ...ext, status: 'active' },
        reloadRequired: true,
      },
    });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });

    fireEvent.click(await screen.findByRole('switch', { name: 'Test Extension: off' }));

    await waitFor(() => {
      expect(vi.mocked(fetch)).toHaveBeenCalledWith(
        expect.stringContaining('/api/extensions/my-ext/enabled'),
        expect.objectContaining({ method: 'PUT' })
      );
    });
  });

  it('calls DELETE /api/extensions/:id/enabled when toggling an active extension off', async () => {
    const ext = makeExtension({ id: 'my-ext', status: 'active' });
    mockFetch({
      '/api/extensions': [ext],
      '/api/extensions/my-ext/enabled': {
        extension: { ...ext, status: 'disabled' },
        reloadRequired: true,
      },
    });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });

    fireEvent.click(await screen.findByRole('switch', { name: 'Test Extension: on' }));

    await waitFor(() => {
      expect(vi.mocked(fetch)).toHaveBeenCalledWith(
        expect.stringContaining('/api/extensions/my-ext/enabled'),
        expect.objectContaining({ method: 'DELETE' })
      );
    });
  });

  /**
   * The server's person bar (DOR-1507) answers a refused toggle with a 403 whose
   * `message` says what DorkOS did not do and who can do it. Two things have to
   * hold for the person to actually read that sentence, and each fails silently
   * on its own: the hook must PARSE it off the body instead of throwing the
   * status code, and the toast must show it BARE instead of prefixing its own
   * "Failed to enable extension:" in front of "DorkOS changed nothing".
   */
  describe('a refusal from the server', () => {
    /** Answer the toggle with a refusal body, and the list normally. */
    function mockRefusedToggle(body: unknown, status = 403) {
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string) => {
          if (url.includes('/enabled')) {
            return Promise.resolve({ ok: false, status, json: () => Promise.resolve(body) });
          }
          return Promise.resolve({
            ok: true,
            json: async () => listed(makeExtension({ id: 'my-ext', status: 'disabled' })),
          });
        })
      );
    }

    async function toggleAndCatchToast() {
      render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
      fireEvent.click(await screen.findByRole('switch', { name: 'Test Extension: off' }));
      await waitFor(() => {
        expect(vi.mocked(toast.error)).toHaveBeenCalled();
      });
      // The refusal rides in `description`; the first argument is the short
      // headline. Reading the description is what pins "the server's sentence
      // reaches the person INTACT".
      const [headline, options] = vi.mocked(toast.error).mock.calls[0] ?? [];
      return { headline, description: (options as { description?: string })?.description };
    }

    it("shows the server's own sentence, with nothing prefixed to it", async () => {
      const refusal = 'Nothing changed. Only a person turns extensions on or off, in Settings.';
      mockRefusedToggle({
        type: 'urn:dorkos:problem:person_only',
        title: 'Only a person can do that, not an agent.',
        status: 403,
        code: 'person_only',
        detail: refusal,
      });

      const { headline, description } = await toggleAndCatchToast();
      expect(description).toBe(refusal);
      expect(headline).toBe('Couldn’t turn that on.');
    });
  });

  it('calls POST /api/extensions/rescans and shows success toast on reload', async () => {
    const ext = makeExtension();
    mockFetch({
      '/api/extensions': [ext],
      '/api/extensions/rescans': [ext],
    });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });

    fireEvent.click(await screen.findByTestId('reload-extensions-button'));

    await waitFor(() => {
      expect(vi.mocked(fetch)).toHaveBeenCalledWith(
        expect.stringContaining('/api/extensions/rescans'),
        expect.objectContaining({ method: 'POST' })
      );
    });

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('1 extension'));
    });
  });

  it('disables the switch and says why for an extension that needs a newer DorkOS', async () => {
    const ext = makeExtension({
      id: 'incompat-ext',
      status: 'incompatible',
      manifest: {
        clientApiVersion: 2,
        id: 'incompat-ext',
        name: 'Incompat Extension',
        version: '1.0.0',
        minHostVersion: '99.0.0',
      },
    });
    mockFetch({ '/api/extensions': [ext] });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });

    expect(await screen.findByRole('switch')).toBeDisabled();
    expect(screen.getByTestId('extension-health-incompat-ext')).toHaveTextContent(
      'Needs newer DorkOS'
    );
    // A neutral chip: it is not counted as needing you.
    expect(screen.queryByTestId('needs-you-section')).not.toBeInTheDocument();
    openRow('incompat-ext');
    expect(screen.getByText(/needs dorkos 99\.0\.0 or newer/i)).toBeInTheDocument();
  });

  it('says it is not working, and why, for a compile error', async () => {
    const ext = makeExtension({
      id: 'broken-ext',
      status: 'compile_error',
      error: { code: 'COMPILE_ERROR', message: 'Unexpected token' },
    });
    mockFetch({ '/api/extensions': [ext] });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });

    expect(await screen.findByTestId('extension-health-broken-ext')).toHaveTextContent(
      'Not working'
    );
    // Health chip AND switch are both present (not conflated).
    expect(screen.getByRole('switch')).toBeInTheDocument();
    openRow('broken-ext');
    expect(screen.getByText('Couldn’t build: Unexpected token')).toBeInTheDocument();
  });

  /**
   * A server-side rebuild that failed while the previous version keeps running
   * is said beside an otherwise healthy extension — never through `status`,
   * which is what the loader and `readBundle` gate the client bundle on
   * (DOR-1336 review round 2).
   */
  it('warns that the server half is stale without calling the extension broken', async () => {
    const ext = makeExtension({
      id: 'stale-srv',
      status: 'compiled',
      hasServerEntry: true,
      serverError: {
        code: 'compilation_failed',
        message: 'Server Compilation failed for stale-srv',
      },
    });
    mockFetch({ '/api/extensions': [ext] });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
    await screen.findByTestId('extension-card-stale-srv');
    expect(screen.queryByTestId('extension-health-stale-srv')).not.toBeInTheDocument();
    openRow('stale-srv');

    expect(screen.getByText(/couldn’t rebuild its server part/i)).toBeInTheDocument();
    expect(screen.getByText(/last version still runs/i)).toBeInTheDocument();
    expect(screen.queryByText(/couldn’t build:/i)).not.toBeInTheDocument();
  });
});

describe('ExtensionsSettingsTab — what comes with DorkOS', () => {
  it('locks the switch with "Always on" for canDisable:false extensions', async () => {
    mockFetch({
      '/api/extensions': [
        makeExtension({
          id: 'locked',
          origin: 'core',
          status: 'active',
          manifest: {
            clientApiVersion: 2,
            id: 'locked',
            name: 'Locked Core',
            version: '1.0.0',
            canDisable: false,
          },
        }),
      ],
    });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
    fireEvent.click(await screen.findByRole('button', { name: 'Comes with DorkOS · 1' }));

    expect(screen.getByTestId('extension-required-locked')).toHaveTextContent('Always on');
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('ignores canDisable:false on a user extension (lock applies to core only)', async () => {
    // The lock is origin-gated to match the server guard (ADR-0271).
    mockFetch({
      '/api/extensions': [
        makeExtension({
          id: 'user-locked',
          origin: 'user',
          status: 'active',
          manifest: {
            clientApiVersion: 2,
            id: 'user-locked',
            name: 'User Locked',
            version: '1.0.0',
            canDisable: false,
          },
        }),
      ],
    });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });

    expect(await screen.findByRole('switch')).toBeInTheDocument();
    expect(screen.queryByTestId('extension-required-user-locked')).not.toBeInTheDocument();
  });

  it('never asks about a core extension, which ships inside DorkOS', async () => {
    mockFetch({
      '/api/extensions': [
        makeExtension({
          id: 'linear-issues',
          origin: 'core',
          hasServerEntry: true,
          // Even if the server said false, origin decides — DorkOS must not ask a
          // person for permission to run itself.
          approvedToRun: false,
        }),
      ],
    });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
    fireEvent.click(await screen.findByRole('button', { name: 'Comes with DorkOS · 1' }));
    openRow('linear-issues');

    expect(screen.queryByTestId('extension-needs-approval-linear-issues')).not.toBeInTheDocument();
    expect(screen.queryByText('Review')).not.toBeInTheDocument();
    expect(screen.getByRole('switch')).toBeInTheDocument();
  });
});

describe('permission to run code inside DorkOS (DOR-516)', () => {
  // Purpose: the switch never approves. A row waiting for an OK shows Review in
  // its place, so no click on the list can turn it on without the panel.
  it('replaces the switch with Review, which opens the panel and focuses Allow', async () => {
    mockFetch({
      '/api/extensions': [
        makeExtension({ id: 'full-stack', hasServerEntry: true, approvedToRun: false }),
      ],
    });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });

    const row = await screen.findByTestId('extension-card-full-stack');
    expect(within(row).queryByRole('switch')).not.toBeInTheDocument();
    expect(screen.getByTestId('extension-health-full-stack')).toHaveTextContent('Needs your OK');
    fireEvent.click(within(row).getByRole('button', { name: 'Review Test Extension' }));

    const allow = await screen.findByTestId('extension-approve-run-full-stack');
    await waitFor(() => expect(allow).toHaveFocus());
    // Review hides while the row is open.
    expect(
      within(row).queryByRole('button', { name: 'Review Test Extension' })
    ).not.toBeInTheDocument();
    // Nothing was approved by opening it.
    expect(vi.mocked(fetch)).not.toHaveBeenCalledWith(
      expect.stringContaining('/run-approval'),
      expect.anything()
    );
  });

  // Purpose: one a person turned off still never offers a switch that would
  // run it unseen.
  it('offers Review, not a switch, for an unapproved extension that is off', async () => {
    mockFetch({
      '/api/extensions': [makeExtension({ id: 'off', status: 'disabled', approvedToRun: false })],
    });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });

    const row = await screen.findByTestId('extension-card-off');
    expect(within(row).queryByRole('switch')).not.toBeInTheDocument();
    fireEvent.click(within(row).getByRole('button', { name: 'Review Test Extension' }));
    expect(await screen.findByTestId('extension-approve-run-off')).toBeInTheDocument();
  });

  it('asks in Security’s words, with one line each for access, runs as and network', async () => {
    mockFetch({
      '/api/extensions': [
        makeExtension({
          id: 'full-stack',
          hasServerEntry: true,
          approvedToRun: false,
          isolation: null,
        }),
      ],
    });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
    await screen.findByTestId('extension-card-full-stack');
    openRow('full-stack');

    const box = screen.getByTestId('extension-needs-approval-full-stack');
    expect(box).toHaveTextContent('Test Extension wants to run on this computer.');
    expect(screen.getByTestId('extension-waiting-state-full-stack')).toHaveTextContent(
      'Off until you allow it.'
    );
    const facts = within(box).getByTestId('extension-permissions-full-stack');
    expect(facts).toHaveTextContent('AccessRuns inside DorkOS, with full access to this computer');
    expect(facts).toHaveTextContent('Runs asYou');
    expect(within(box).getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(within(box).getByRole('button', { name: 'Not now' })).toBeInTheDocument();
  });

  // Purpose: Review is a place a person approves (DOR-3293), so it shows what
  // the screens can change, from the one table the bridge enforces, and never
  // says they run with your access.
  it('shows what an app’s screens can change, and nothing about your access', async () => {
    mockFetch({
      '/api/extensions': [
        makeExtension({
          id: 'report',
          approvedToRun: false,
          isolation: null,
          manifest: {
            clientApiVersion: 2,
            id: 'report',
            name: 'Quarterly report',
            version: '1.0.0',
            capabilities: { rooms: true },
          },
        }),
      ],
    });
    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
    await screen.findByTestId('extension-card-report');
    openRow('report');

    const box = screen.getByTestId('extension-needs-approval-report');
    expect(box).not.toHaveTextContent(/with your access/);
    expect(box).not.toHaveTextContent(/Screens run/);
    expect(within(box).getByTestId('extension-permissions-report')).toHaveTextContent('Runs asYou');
    const extras = within(box).getByTestId('extension-permission-extras-report');
    expect(extras).toHaveTextContent(
      'It can change:Its own saved data and project settingsDocuments it opens on your canvas'
    );
    expect(extras).toHaveTextContent('Replies in the room threads you pick');
    expect(extras).not.toHaveTextContent('Messages to an agent you pick');
  });

  it('changes nothing on Not now, and leaves the chip in place', async () => {
    mockFetch({
      '/api/extensions': [makeExtension({ id: 'w', approvedToRun: false })],
    });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
    await screen.findByTestId('extension-card-w');
    const row = openRow('w');
    fireEvent.click(within(row).getByRole('button', { name: 'Not now' }));

    expect(row.querySelector('[data-row-button]')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('extension-health-w')).toHaveTextContent('Needs your OK');
    expect(vi.mocked(fetch)).not.toHaveBeenCalledWith(
      expect.stringContaining('/w/'),
      expect.objectContaining({ method: 'POST' })
    );
  });

  it('says plainly when a project copy changed after DorkOS installed it', async () => {
    mockFetch({
      '/api/extensions': [
        makeExtension({ scope: 'local', approvedToRun: false, originProblem: 'changed' }),
      ],
    });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
    await screen.findByTestId('extension-card-test-ext');
    openRow('test-ext');

    expect(screen.getByTestId('extension-origin-problem-test-ext')).toHaveTextContent(
      'Its files changed after install'
    );
  });

  it('says a waiting dev-linked extension runs from your folder, not from a shortcut', async () => {
    mockFetch({
      '/api/extensions': [
        makeExtension({ approvedToRun: false, originProblem: 'dev-link', devLink: { path: '/w' } }),
      ],
    });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
    await screen.findByTestId('extension-card-test-ext');
    openRow('test-ext');

    expect(screen.getByTestId('extension-origin-problem-test-ext')).toHaveTextContent(
      'It runs from your folder'
    );
  });

  it('says plainly when a plugin holds a shortcut to files elsewhere', async () => {
    mockFetch({
      '/api/extensions': [makeExtension({ approvedToRun: false, originProblem: 'linked' })],
    });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
    await screen.findByTestId('extension-card-test-ext');
    openRow('test-ext');

    expect(screen.getByTestId('extension-origin-problem-test-ext')).toHaveTextContent(
      'links to files elsewhere'
    );
  });

  it('sends the approval and confirms it, so one click is the whole job', async () => {
    const digest = `sha256:${'b'.repeat(64)}`;
    mockFetch({
      '/api/extensions': [
        makeExtension({
          id: 'full-stack',
          origin: 'user',
          hasServerEntry: true,
          approvedToRun: false,
          digest,
        }),
      ],
      '/api/extensions/full-stack/run-approval': {
        extension: makeExtension({ id: 'full-stack', hasServerEntry: true, approvedToRun: true }),
      },
    });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
    await screen.findByTestId('extension-card-full-stack');
    openRow('full-stack');
    fireEvent.click(screen.getByTestId('extension-approve-run-full-stack'));

    await waitFor(() => {
      expect(vi.mocked(toast.success)).toHaveBeenCalledWith(
        expect.stringContaining('can now run inside DorkOS')
      );
    });
    // It binds the copy the panel shows, and the files it was drawn for (DOR-3068).
    const approveCall = vi
      .mocked(fetch)
      .mock.calls.find(([url]) => String(url).endsWith('/api/extensions/full-stack/run-approval'));
    expect(JSON.parse(String((approveCall?.[1] as RequestInit | undefined)?.body))).toEqual({
      version: '1.0.0',
      plugin: null,
      expectedDigest: digest,
    });
  });

  it('shows an approved extension with a way to stop it running', async () => {
    mockFetch({
      '/api/extensions': [
        makeExtension({ id: 'full-stack', hasServerEntry: true, approvedToRun: true }),
      ],
    });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
    await screen.findByTestId('extension-card-full-stack');
    openRow('full-stack');

    expect(screen.queryByTestId('extension-needs-approval-full-stack')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop it running' })).toBeInTheDocument();
  });

  it('surfaces the server refusal verbatim when the caller is not allowed to approve', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.includes('/run-approval')) {
          return Promise.resolve({
            ok: false,
            status: 403,
            json: () =>
              Promise.resolve({
                title: 'Only a person can do that, not an agent.',
                status: 403,
                code: 'person_only',
                detail: 'Only a person can approve an extension to run inside DorkOS',
              }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: async () =>
            listed(makeExtension({ id: 'full-stack', hasServerEntry: true, approvedToRun: false })),
        });
      })
    );

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
    await screen.findByTestId('extension-card-full-stack');
    openRow('full-stack');
    fireEvent.click(screen.getByTestId('extension-approve-run-full-stack'));

    await waitFor(() => {
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
        'Couldn’t let it run.',
        expect.objectContaining({
          description: 'Only a person can approve an extension to run inside DorkOS',
        })
      );
    });
  });

  // Purpose: a cancelled "Confirm it’s you" here showed two toasts, a failure
  // and the generic one, about a choice the person made (DOR-4909).
  it('says once, calmly, that nothing was allowed when Confirm it’s you is cancelled', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.includes('/run-approval')) {
          return Promise.resolve({
            ok: false,
            status: 428,
            json: () =>
              Promise.resolve({
                error: 'Not confirmed. Nothing changed.',
                code: 'step_up_required',
              }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: async () =>
            listed(makeExtension({ id: 'full-stack', hasServerEntry: true, approvedToRun: false })),
        });
      })
    );

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
    await screen.findByTestId('extension-card-full-stack');
    openRow('full-stack');
    fireEvent.click(screen.getByTestId('extension-approve-run-full-stack'));

    await waitFor(() =>
      expect(vi.mocked(toast)).toHaveBeenCalledExactlyOnceWith(
        'Not confirmed. Nothing was allowed.'
      )
    );
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
  });
});

describe('screens paused (DOR-3068)', () => {
  // Purpose: an extension allowed to run whose screen code changed is never a
  // silent "allowed": it says so, in Security's words, with what changed.
  it('asks again in Security’s words, says what changed, and allows the new version', async () => {
    const digest = `sha256:${'c'.repeat(64)}`;
    const paused = makeExtension({
      id: 'ledger',
      manifest: { clientApiVersion: 2, id: 'ledger', name: 'Ledger', version: '2.3.0' },
      approvedToRun: true,
      screensPaused: true,
      bundleReady: false,
      digest,
    });
    mockFetch({
      '/api/extensions': [paused],
      '/api/extensions/pending-approvals': {
        approvals: [
          {
            id: 'ledger',
            name: 'Ledger',
            version: '2.3.0',
            plugin: null,
            sourceLabel: '',
            runsInServer: false,
            adds: null,
            since: new Date().toISOString(),
            why: '',
            changedFiles: ['client.js'],
            updatedFrom: '2.2.1',
          },
        ],
      },
      '/api/extensions/ledger/run-approval': { extension: { ...paused, screensPaused: false } },
    });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });

    const row = await screen.findByTestId('extension-card-ledger');
    expect(within(row).getByTestId('extension-health-ledger')).toHaveTextContent('Needs your OK');
    expect(within(row).queryByRole('switch')).not.toBeInTheDocument();
    openRow('ledger');

    const panel = screen.getByTestId('extension-screens-paused-ledger');
    expect(panel).toHaveTextContent(
      'Ledger’s files changed since you allowed it. Its screens are paused until you look.'
    );
    await waitFor(() =>
      expect(screen.getByTestId('extension-changed-ledger')).toHaveTextContent(
        'Version 2.2.1 → 2.3.0 · client.js · Noticed'
      )
    );
    expect(within(panel).getByRole('button', { name: 'Keep paused' })).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('button', { name: 'Allow the new version' }));

    await waitFor(() => {
      const call = vi
        .mocked(fetch)
        .mock.calls.find(([url]) => String(url).endsWith('/api/extensions/ledger/run-approval'));
      expect(JSON.parse(String((call?.[1] as RequestInit).body))).toMatchObject({
        expectedDigest: digest,
      });
    });
  });
});

describe('what an extension can reach (DOR-2686)', () => {
  const ISOLATION: NonNullable<ExtensionRecordPublic['isolation']> = {
    runtime: 'subprocess',
    net: ['imap.fastmail.com'],
    run: ['git', 'bash'],
    resolvedRun: [
      { name: 'git', path: '/usr/bin/git' },
      { name: 'bash', path: '/bin/bash' },
    ],
    agents: false,
    memoryMb: 256,
  };

  // Purpose: "Allow" echoes the set the panel listed.
  it('sends the listed set with the yes', async () => {
    mockFetch({
      '/api/extensions': [
        makeExtension({
          id: 'mail',
          hasServerEntry: true,
          approvedToRun: false,
          isolation: ISOLATION,
        }),
      ],
      '/api/extensions/mail/run-approval': {
        extension: makeExtension({ id: 'mail', approvedToRun: true, isolation: ISOLATION }),
      },
    });
    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
    await screen.findByTestId('extension-card-mail');
    openRow('mail');
    fireEvent.click(screen.getByTestId('extension-approve-run-mail'));
    await waitFor(() =>
      expect(vi.mocked(toast.success)).toHaveBeenCalledWith('Test Extension can now run')
    );
    const call = vi
      .mocked(fetch)
      .mock.calls.find(([url]) => String(url).endsWith('/api/extensions/mail/run-approval'));
    expect(JSON.parse(String((call?.[1] as RequestInit).body))).toEqual({
      version: '1.0.0',
      plugin: null,
      permissions: {
        runtime: 'subprocess',
        net: ['imap.fastmail.com'],
        run: ['git', 'bash'],
        agents: false,
        // The places the card listed; this app declares none (DOR-4282).
        slots: [],
      },
    });
  });

  // Purpose: a stale yes says so in plain words, and the redrawn panel leads
  // with what the refused one did not list.
  it('says plainly when the extension changed since the panel was drawn', async () => {
    let current = ISOLATION;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.includes('/run-approval')) {
          // It widened while the panel was on screen.
          current = { ...ISOLATION, net: [...ISOLATION.net, 'api.example.com'] };
          return Promise.resolve({
            ok: false,
            status: 412,
            json: () =>
              Promise.resolve({
                title: 'Something changed since you last looked.',
                status: 412,
                code: 'precondition_failed',
                detail: 'This extension changed.',
              }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: async () =>
            listed(makeExtension({ id: 'mail', approvedToRun: false, isolation: current })),
        });
      })
    );
    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
    await screen.findByTestId('extension-card-mail');
    openRow('mail');
    fireEvent.click(screen.getByTestId('extension-approve-run-mail'));
    await waitFor(() =>
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
        'Test Extension changed since you saw it. Check it again.'
      )
    );
    await waitFor(() =>
      expect(
        screen.getByTestId('extension-permission-extras-mail').querySelector('li')
      ).toHaveTextContent('Now also wants to connect to: api.example.com')
    );
  });
});

describe('Remove (DOR-3541)', () => {
  // Purpose: Remove asks once, in place, then removes the folder and what it
  // was allowed, through the person-only route.
  it('asks once, then removes it', async () => {
    mockFetch({
      '/api/extensions': [makeExtension({ id: 'ledger' })],
      '/api/extensions/ledger/installation': { removed: 'ledger' },
    });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
    await screen.findByTestId('extension-card-ledger');
    const row = openRow('ledger');
    fireEvent.click(within(row).getByRole('button', { name: 'Remove' }));

    const ask = within(row).getByRole('group', { name: 'Remove Test Extension?' });
    expect(ask).toHaveTextContent('Its folder and everything it was allowed are deleted.');
    // The safe answer has focus first, so Enter never deletes by accident.
    await waitFor(() => expect(within(ask).getByRole('button', { name: 'Cancel' })).toHaveFocus());
    expect(vi.mocked(fetch)).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ method: 'DELETE' })
    );
    fireEvent.click(within(ask).getByRole('button', { name: 'Remove' }));

    await waitFor(() =>
      expect(vi.mocked(fetch)).toHaveBeenCalledWith(
        expect.stringContaining('/api/extensions/ledger/installation'),
        expect.objectContaining({ method: 'DELETE' })
      )
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Test Extension was removed'));
  });

  // Purpose: Esc answers "no": the question goes, the row stays open, and focus
  // goes back to Remove.
  it('cancels on Esc without closing the row', async () => {
    mockFetch({ '/api/extensions': [makeExtension({ id: 'ledger' })] });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
    await screen.findByTestId('extension-card-ledger');
    const row = openRow('ledger');
    fireEvent.click(within(row).getByRole('button', { name: 'Remove' }));
    const cancel = within(row).getByRole('button', { name: 'Cancel' });
    await waitFor(() => expect(cancel).toHaveFocus());

    fireEvent.keyDown(cancel, { key: 'Escape' });

    expect(within(row).queryByRole('group', { name: 'Remove Test Extension?' })).toBeNull();
    const remove = within(row).getByRole('button', { name: 'Remove' });
    await waitFor(() => expect(remove).toHaveFocus());
    expect(vi.mocked(fetch)).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ method: 'DELETE' })
    );
  });

  it('is not offered for one that came with a plugin, a dev link, or DorkOS itself', async () => {
    mockFetch({
      '/api/extensions': [
        makeExtension({ id: 'plugged', sourcePlugin: 'marketing' }),
        makeExtension({ id: 'linked', devLink: { path: '/work/linked' } }),
      ],
    });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });
    await screen.findByTestId('extension-card-plugged');
    openRow('plugged');
    openRow('linked');

    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
  });
});

describe('Folder missing (DOR-3372)', () => {
  // Purpose: an approval whose extension is gone sits under "Needs you" until
  // a person forgets it, so nothing put back at that folder inherits it.
  it('lists it under Needs you, and Forget it clears it', async () => {
    mockFetch({
      '/api/extensions': [makeExtension({ id: 'here' })],
      '/api/extensions/stale-approvals': {
        approvals: [
          { id: 'social-queue', path: '/Users/sam/.dork/extensions/social-queue', plugin: null },
        ],
      },
      '/api/extensions/social-queue/forget': {},
    });

    render(<ExtensionsSettingsTab />, { wrapper: createWrapper() });

    const row = await screen.findByTestId('stale-approval-social-queue');
    expect(within(screen.getByTestId('needs-you-section')).getByText('Folder missing')).toBe(
      within(row).getByText('Folder missing')
    );
    expect(screen.getByTestId('extensions-count')).toHaveTextContent('1 installed · 1 needs you');
    // The home folder reads as ~, the full path stays on hover.
    const path = within(row).getByText('~/.dork/extensions/social-queue');
    expect(path).toHaveAttribute('title', '/Users/sam/.dork/extensions/social-queue');
    // Keyboard and screen-reader users get the full path, not the ~ one.
    const rowButton = row.querySelector('[data-row-button]') as HTMLElement;
    expect(rowButton).toHaveAccessibleName(
      expect.stringContaining('/Users/sam/.dork/extensions/social-queue')
    );
    expect(rowButton).not.toHaveAccessibleName(expect.stringContaining('~/'));
    fireEvent.click(within(row).getByRole('button', { name: 'Review social-queue' }));

    const forget = within(row).getByRole('button', { name: 'Forget it' });
    await waitFor(() => expect(forget).toHaveFocus());
    expect(row).toHaveTextContent('Its folder is gone.');
    expect(within(row).getByText('What you allowed it is still saved.')).toBeInTheDocument();
    expect(within(row).getByText('Forget it so a new copy has to ask again.')).toBeInTheDocument();
    fireEvent.click(forget);

    await waitFor(() =>
      expect(vi.mocked(fetch)).toHaveBeenCalledWith(
        expect.stringContaining('/api/extensions/social-queue/forget'),
        expect.objectContaining({ method: 'POST' })
      )
    );
  });
});

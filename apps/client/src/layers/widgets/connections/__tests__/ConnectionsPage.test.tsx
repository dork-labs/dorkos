/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ConnectorConnectionSummary } from '@dorkos/shared/connector-resource-schemas';
import type { Transport } from '@dorkos/shared/transport';
import {
  createMockTransport,
  createMockConnectionReadiness,
} from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import { connectorKeys, readWaitingSignIn } from '@/layers/entities/connectors';
import { ConnectionsPage } from '../ui/ConnectionsPage';

/** The page's URL state, as the router would hand it over. */
const route = vi.hoisted(() => ({ search: {} as Record<string, string | undefined> }));
const navigate = vi.hoisted(() => vi.fn());

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useSearch: () => route.search,
  useNavigate: () => navigate,
}));
vi.mock('@/layers/shared/model', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/layers/shared/model')>()),
  useEventSubscription: () => {},
  useEventStream: () => ({ connectionState: 'connected', failedAttempts: 0 }),
  useSettingsDeepLink: () => ({ open: vi.fn() }),
  useSafeNavigate: () => navigate,
}));

Element.prototype.hasPointerCapture = () => false;
Element.prototype.setPointerCapture = () => {};
Element.prototype.releasePointerCapture = () => {};

/** The search the last navigation would leave in the address. */
function nextSearch(): Record<string, unknown> {
  const call = navigate.mock.calls.at(-1)?.[0] as {
    search: (previous: Record<string, unknown>) => Record<string, unknown>;
  };
  return call.search(route.search);
}

function summary(over: Partial<ConnectorConnectionSummary> = {}): ConnectorConnectionSummary {
  return {
    connectionId: 'c-notion' as never,
    providerInstanceId: 'provider-1' as never,
    toolkit: 'notion',
    label: 'Acme',
    identityHint: null,
    lifecycle: 'connected',
    authenticationStatus: 'expired',
    reconciliationStatus: 'ready',
    authoritySync: { status: 'ready' },
    mode: 'byo',
    custody: 'external',
    payer: 'operator_byo',
    agentCount: 1,
    everyAgent: null,
    subscriptionCount: 0,
    usage: { status: 'available', logicalOperationCount: 0, attemptCount: 0 },
    readiness: createMockConnectionReadiness({
      state: 'needs_you',
      reason: 'signed_out',
      fix: { action: 'sign_in_again', fixableBy: 'person' },
      copy: {
        owner: 'Signed out. Agents can’t use it until you sign in again.',
        agent: 'Ask the person to sign in again.',
      },
    }),
    ...over,
  };
}

function transportWith(connections: ConnectorConnectionSummary[]): Transport {
  return createMockTransport({
    getConnectorConnections: vi.fn().mockResolvedValue({ connections }),
    getConfig: vi.fn().mockResolvedValue({ relay: { enabled: false } }),
    // The access card's read is covered by its own tests; here it just fails quietly.
    previewConnectorReconciliation: vi.fn().mockRejectedValue(new Error('not in this test')),
  });
}

function renderPage(transport: Transport, seed?: (client: QueryClient) => void) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  seed?.(client);
  render(
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>
        <ConnectionsPage />
      </TransportProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  navigate.mockReset();
  route.search = {};
  localStorage.clear();
});
afterEach(cleanup);

describe('the Apps and MCP servers tabs', () => {
  it('offers exactly those two, starting on Apps, and puts the choice in the address', async () => {
    const user = userEvent.setup();
    renderPage(transportWith([]));
    const tabs = screen.getByRole('radiogroup', { name: 'What to show' });
    expect(
      within(tabs)
        .getAllByRole('radio')
        .map((tab) => tab.textContent)
    ).toEqual(['Apps', 'MCP servers']);
    expect(within(tabs).getByRole('radio', { name: 'Apps' })).toBeChecked();
    await user.click(within(tabs).getByRole('radio', { name: 'MCP servers' }));
    expect(nextSearch().tab).toBe('mcp');
  });

  it('shows the servers and hides the apps on ?tab=mcp', async () => {
    route.search = { tab: 'mcp' };
    renderPage(transportWith([]));
    expect(await screen.findByText(/^No servers yet/)).toBeInTheDocument();
    expect(screen.queryByText(/Prefer your own Composio/)).not.toBeVisible();
  });
});

describe('ConnectionsPage', () => {
  it.each([undefined, { enabled: false }])(
    'hides browser discovery when its flag is %j',
    async (yourBrowser) => {
      const transport = transportWith([]);
      vi.mocked(transport.getConfig).mockResolvedValue({ yourBrowser } as Awaited<
        ReturnType<Transport['getConfig']>
      >);
      renderPage(transport);
      await waitFor(() => expect(transport.getConfig).toHaveBeenCalled());
      expect(screen.queryByRole('tab', { name: 'Browsers' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Find my browsers' })).not.toBeInTheDocument();
      expect(transport.scanYourBrowsers).not.toHaveBeenCalled();
    }
  );

  it('shows the browser tab only when the server enables discovery', async () => {
    const transport = transportWith([]);
    vi.mocked(transport.getConfig).mockResolvedValue({ yourBrowser: { enabled: true } } as Awaited<
      ReturnType<Transport['getConfig']>
    >);
    renderPage(transport);
    await userEvent.click(await screen.findByRole('tab', { name: 'Browsers' }));
    expect(await screen.findByRole('button', { name: 'Find my browsers' })).toBeVisible();
    expect(transport.scanYourBrowsers).not.toHaveBeenCalled();
  });

  it('floats a signed-out app to the top and starts its sign-in from the row', async () => {
    const user = userEvent.setup();
    const transport = transportWith([
      summary({
        connectionId: 'c-gmail' as never,
        toolkit: 'gmail',
        authenticationStatus: 'active',
        readiness: createMockConnectionReadiness(),
      }),
      summary(),
    ]);
    vi.mocked(transport.reconnectConnectorConnection).mockResolvedValue({
      flowId: 'flow-1',
    } as never);
    renderPage(transport);

    const rows = await screen.findAllByTestId(/^app-row-/);
    expect(rows[0]).toHaveAttribute('data-testid', 'app-row-c-notion');
    await user.click(within(rows[0]).getByRole('button', { name: 'Sign in again: Notion' }));

    await waitFor(() =>
      expect(transport.reconnectConnectorConnection).toHaveBeenCalledWith('c-notion', {
        idempotencyKey: expect.any(String),
        returnTo: `${window.location.origin}/connections`,
      })
    );
    await waitFor(() => expect(nextSearch()).toMatchObject({ flow: 'flow-1' }));
  });

  it('says so on the page when a row’s Sign in again can’t start, instead of failing silently', async () => {
    const user = userEvent.setup();
    const transport = transportWith([summary()]);
    vi.mocked(transport.reconnectConnectorConnection).mockRejectedValue(
      Object.assign(new Error('provider unavailable'), { code: 'app_not_set_up' })
    );
    renderPage(transport);

    const [row] = await screen.findAllByTestId(/^app-row-/);
    await user.click(within(row!).getByRole('button', { name: 'Sign in again: Notion' }));

    expect(await screen.findByTestId('row-action-error')).toHaveTextContent(
      'Sign-in isn’t available for this app.'
    );
    // The row keeps its one fix, so pressing it again is the way on.
    expect(within(row!).getByRole('button', { name: 'Sign in again: Notion' })).toBeEnabled();
  });

  it('opens the side panel a link names, as a dialog with the app’s name', async () => {
    route.search = { app: 'c-notion' };
    const transport = transportWith([summary()]);
    vi.mocked(transport.getConnectorConnection).mockResolvedValue({
      connection: summary(),
      provider: {
        providerInstanceId: 'provider-1' as never,
        displayName: 'Nango',
        mode: 'byo',
        custody: 'self-host',
        payer: 'operator_byo',
        capabilities: {
          catalog: { status: 'available' },
          authentication: { status: 'available' },
          accounts: { status: 'available' },
          operations: { status: 'available' },
          execution: { status: 'available' },
          triggers: { status: 'unsupported', reason: 'No.' },
        },
        disclosure: 'Your Nango server keeps this sign-in.',
      },
      agents: [],
      sessions: { affectedCount: 0 },
      subscriptions: {
        totalCount: 0,
        activeCount: 0,
        capability: { status: 'unsupported', reason: 'No.' },
      },
    });
    renderPage(transport);

    const panel = await screen.findByRole('dialog', { name: /Notion/ });
    expect(await within(panel).findByTestId('app-panel-fix')).toHaveTextContent(
      'Signed out. Agents can’t use it until you sign in again.'
    );
  });

  it('shows the logo of a connected app no loaded catalog page carries, in its row and panel', async () => {
    route.search = { app: 'c-zendesk' };
    const zendesk = summary({
      connectionId: 'c-zendesk' as never,
      toolkit: 'zendesk',
      authenticationStatus: 'active',
      readiness: createMockConnectionReadiness(),
    });
    const transport = transportWith([zendesk]);
    vi.mocked(transport.getConnectorConnection).mockRejectedValue(new Error('not in this test'));
    renderPage(transport);

    const row = await screen.findByTestId('app-row-c-zendesk');
    const panel = await screen.findByRole('dialog', { name: /Zendesk/ });
    for (const scope of [row, panel]) {
      expect(scope.querySelector('img')).toHaveAttribute(
        'src',
        '/api/connectors/catalog/logos/zendesk'
      );
    }
  });

  it('closes a link to an app that is gone instead of holding an empty panel', async () => {
    route.search = { app: 'c-removed' };
    renderPage(transportWith([summary()]));

    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(nextSearch()).not.toHaveProperty('app');
  });

  it('waits for a refresh before closing a panel whose app it has not seen yet', async () => {
    // Finishing a connect opens the new app's panel while the list is still
    // being re-read; the panel must survive that read rather than close.
    route.search = { app: 'c-new' };
    let finish!: (value: { connections: ConnectorConnectionSummary[] }) => void;
    const transport = transportWith([]);
    vi.mocked(transport.getConnectorConnections).mockImplementation(
      () => new Promise((resolve) => (finish = resolve))
    );
    vi.mocked(transport.getConnectorConnection).mockReturnValue(new Promise(() => {}));
    renderPage(transport, (client) =>
      client.setQueryData(connectorKeys.connections(), { connections: [] })
    );

    await waitFor(() => expect(transport.getConnectorConnections).toHaveBeenCalled());
    expect(navigate).not.toHaveBeenCalled();
    finish({ connections: [summary({ connectionId: 'c-new' as never })] });

    expect(await screen.findByRole('dialog', { name: /Notion/ })).toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('coming back through the way back from a sign-in finished in the browser (DOR-5708)', () => {
  const inFiveMinutes = () => new Date(Date.now() + 5 * 60_000).toISOString();

  it('puts the sign-in it started back in the address, and records its account once connected', async () => {
    const user = userEvent.setup();
    const transport = transportWith([summary()]);
    vi.mocked(transport.reconnectConnectorConnection).mockResolvedValue({
      flowId: 'flow-away',
      state: 'pending',
      expiresAt: inFiveMinutes(),
    } as never);
    renderPage(transport);
    const [row] = await screen.findAllByTestId(/^app-row-/);
    await user.click(within(row!).getByRole('button', { name: 'Sign in again: Notion' }));
    await waitFor(() => expect(readWaitingSignIn()).toBe('flow-away'));
    cleanup();

    // The finishing page links back to plain Connections, with no sign-in id.
    navigate.mockReset();
    renderPage(transport);
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(navigate.mock.calls.at(-1)?.[0]).toMatchObject({ replace: true });
    expect(nextSearch()).toMatchObject({ flow: 'flow-away' });
    cleanup();

    route.search = { flow: 'flow-away' };
    vi.mocked(transport.pollConnectorAuthentication).mockResolvedValue({
      flowId: 'flow-away',
      state: 'connected',
      connectionId: 'c-new',
      expiresAt: inFiveMinutes(),
    } as never);
    vi.mocked(transport.getConnectorConnections).mockClear();
    renderPage(transport);
    await waitFor(() =>
      expect(transport.pollConnectorAuthentication).toHaveBeenCalledWith('flow-away')
    );
    // Connected: the account list is read again, and the sign-in is forgotten.
    await waitFor(() => expect(readWaitingSignIn()).toBeNull());
    await waitFor(() =>
      expect(vi.mocked(transport.getConnectorConnections).mock.calls.length).toBeGreaterThan(1)
    );
  });

  it('opens the app the person picks, not a sign-in still waiting in the address', async () => {
    const user = userEvent.setup();
    route.search = { flow: 'flow-away' };
    const transport = transportWith([]);
    vi.mocked(transport.getConnectorCatalog).mockResolvedValue({
      services: [
        {
          serviceSlug: 'gmail',
          displayName: 'Gmail',
          iconKey: 'gmail',
          description: 'Read, search and send email.',
          category: 'email',
          popular: true,
          intents: [{ kind: 'account', displayName: 'Use a Gmail account', routes: [] }],
        },
      ],
      warnings: [],
    } as never);
    vi.mocked(transport.pollConnectorAuthentication).mockReturnValue(new Promise(() => {}));
    renderPage(transport);
    // The waiting sign-in's dialog opens with the page; the person closes it.
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    navigate.mockReset();
    await user.click(await screen.findByRole('button', { name: /Connect.*Gmail/ }));
    await waitFor(() => expect(nextSearch()).not.toHaveProperty('flow'));
  });

  it('leaves the address alone while a review is open, and once the sign-in ran out', async () => {
    localStorage.setItem(
      'dorkos:connections:waiting-sign-in',
      JSON.stringify({ flowId: 'flow-away', expiresAt: inFiveMinutes() })
    );
    route.search = { review: 'review-1' };
    const reviewing = transportWith([]);
    renderPage(reviewing);
    await waitFor(() => expect(reviewing.getConnectorConnections).toHaveBeenCalled());
    const flows = navigate.mock.calls.map(([call]) => call.search?.(route.search)?.flow);
    expect(flows.filter(Boolean)).toEqual([]);
    expect(readWaitingSignIn()).toBe('flow-away');
    cleanup();

    route.search = {};
    localStorage.setItem(
      'dorkos:connections:waiting-sign-in',
      JSON.stringify({ flowId: 'flow-away', expiresAt: new Date(Date.now() - 1).toISOString() })
    );
    const transport = transportWith([]);
    renderPage(transport);
    await waitFor(() => expect(transport.getConnectorConnections).toHaveBeenCalled());
    expect(navigate).not.toHaveBeenCalled();
    expect(readWaitingSignIn()).toBeNull();
  });
});

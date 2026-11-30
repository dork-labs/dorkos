// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import { configKeys } from '@/layers/entities/config';
import { ExternalMcpCard } from '../ui/external-mcp/ExternalMcpCard';
import type { ServerConfig } from '@dorkos/shared/types';

// The card's outbound-direction cross-link uses useNavigate + useSettingsDeepLink's
// close(), both of which need TanStack Router context. Mock them to plain spies —
// everything else in the shared/model barrel (TransportProvider above) stays real.
const { navigateSpy, closeSpy, setTabSpy } = vi.hoisted(() => ({
  navigateSpy: vi.fn(),
  closeSpy: vi.fn(),
  setTabSpy: vi.fn(),
}));
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigateSpy,
}));
vi.mock('@/layers/shared/model', async () => {
  const actual =
    await vi.importActual<typeof import('@/layers/shared/model')>('@/layers/shared/model');
  return {
    ...actual,
    useSettingsDeepLink: () => ({ open: vi.fn(), close: closeSpy, setTab: setTabSpy }),
  };
});

type McpConfig = NonNullable<ServerConfig['mcp']>;

const DEFAULT_MCP: McpConfig = {
  enabled: true,
  authConfigured: false,
  authSource: 'none',
  endpoint: 'http://localhost:6242/mcp',
  rateLimit: { enabled: true, maxPerWindow: 60, windowSecs: 60 },
};

const LOCAL_TOKEN = 'dork_mcp_local_abc123def456';

const LOCAL_TOKEN_MCP: McpConfig = {
  ...DEFAULT_MCP,
  authConfigured: true,
  authSource: 'local-token',
};

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const transport = createMockTransport();
  return {
    transport,
    queryClient,
    Wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <TransportProvider transport={transport}>{children}</TransportProvider>
      </QueryClientProvider>
    ),
  };
}

/** Click the chevron to expand the card content. */
async function expandCard(user: ReturnType<typeof userEvent.setup>) {
  const btn = screen.getByRole('button', { name: /expand mcp server settings/i });
  await user.click(btn);
}

describe('ExternalMcpCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    navigateSpy.mockClear();
    closeSpy.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders the "Connect other apps to DorkOS" label (plan D7)', () => {
    const { Wrapper } = createWrapper();
    render(<ExternalMcpCard mcp={DEFAULT_MCP} authEnabled={false} />, { wrapper: Wrapper });
    expect(screen.getByText('Connect other apps to DorkOS')).toBeInTheDocument();
  });

  it('cross-links to the Team page for the outbound MCP direction, closing itself first', async () => {
    const user = userEvent.setup();
    const { Wrapper } = createWrapper();
    render(<ExternalMcpCard mcp={DEFAULT_MCP} authEnabled={false} />, { wrapper: Wrapper });
    await expandCard(user);
    expect(screen.getByText(/give an agent another server’s tools/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /open the team page/i }));
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(navigateSpy).toHaveBeenCalledWith({ to: '/team' });
  });

  it('shows Enabled badge when enabled and auth configured', () => {
    const { Wrapper } = createWrapper();
    const mcp: McpConfig = { ...DEFAULT_MCP, authConfigured: true, authSource: 'user-keys' };
    render(<ExternalMcpCard mcp={mcp} authEnabled={false} />, { wrapper: Wrapper });
    expect(screen.getByText('Enabled')).toBeInTheDocument();
  });

  it('shows a Not protected badge when enabled but no auth', () => {
    const { Wrapper } = createWrapper();
    render(<ExternalMcpCard mcp={DEFAULT_MCP} authEnabled={false} />, { wrapper: Wrapper });
    expect(screen.getByText('Not protected')).toBeInTheDocument();
  });

  it('shows Disabled badge when not enabled', () => {
    const { Wrapper } = createWrapper();
    const mcp: McpConfig = { ...DEFAULT_MCP, enabled: false };
    render(<ExternalMcpCard mcp={mcp} authEnabled={false} />, { wrapper: Wrapper });
    expect(screen.getByText('Disabled')).toBeInTheDocument();
  });

  it('points to Security programs for authentication in the user-keys (login-on) state', async () => {
    // Purpose: with login on, the local token is inactive and the card shows the
    // existing personal-API-key guidance instead of a token.
    const user = userEvent.setup();
    const { Wrapper } = createWrapper();
    const mcp: McpConfig = { ...DEFAULT_MCP, authConfigured: true, authSource: 'user-keys' };
    render(<ExternalMcpCard mcp={mcp} authEnabled={false} />, { wrapper: Wrapper });
    await expandCard(user);
    expect(screen.getByText(/personal API key/i)).toBeInTheDocument();
    expect(screen.queryByText('Local MCP token')).not.toBeInTheDocument();
  });

  it('shows Environment variable badge when auth source is env', async () => {
    const user = userEvent.setup();
    const { Wrapper } = createWrapper();
    const mcp: McpConfig = { ...DEFAULT_MCP, authConfigured: true, authSource: 'env' };
    render(<ExternalMcpCard mcp={mcp} authEnabled={false} />, { wrapper: Wrapper });
    await expandCard(user);
    expect(screen.getByText('Environment variable')).toBeInTheDocument();
  });

  it('renders Setup instructions as a collapsible section when expanded', async () => {
    const user = userEvent.setup();
    const { Wrapper } = createWrapper();
    render(<ExternalMcpCard mcp={DEFAULT_MCP} authEnabled={false} />, { wrapper: Wrapper });
    await expandCard(user);
    expect(screen.getByText('Setup instructions')).toBeInTheDocument();
  });

  it('renders duplicate tool warning when expanded', async () => {
    const user = userEvent.setup();
    const { Wrapper } = createWrapper();
    render(<ExternalMcpCard mcp={DEFAULT_MCP} authEnabled={false} />, { wrapper: Wrapper });
    await expandCard(user);
    expect(screen.getByText('Not for agents that run inside DorkOS')).toBeInTheDocument();
  });

  it('calls updateConfig when toggle is clicked', async () => {
    const user = userEvent.setup();
    const { Wrapper, transport } = createWrapper();
    render(<ExternalMcpCard mcp={DEFAULT_MCP} authEnabled={false} />, { wrapper: Wrapper });

    const toggle = screen.getByRole('switch', { name: /toggle access for other apps/i });
    await user.click(toggle);

    expect(transport.updateConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        mcp: expect.objectContaining({ enabled: false }),
      })
    );
  });

  it('shows endpoint URL when expanded', async () => {
    const user = userEvent.setup();
    const { Wrapper } = createWrapper();
    render(<ExternalMcpCard mcp={DEFAULT_MCP} authEnabled={false} />, { wrapper: Wrapper });
    await expandCard(user);
    expect(screen.getByText('http://localhost:6242/mcp')).toBeInTheDocument();
  });

  it('hides the token until Reveal is clicked, then shows it with a copy control', async () => {
    // Purpose: the token never rides the config GET, so the card renders with no
    // token value; a Reveal action fetches it on demand and shows it in a
    // read-only field with a Copy button.
    const user = userEvent.setup();
    const { Wrapper, transport } = createWrapper();
    vi.mocked(transport.revealMcpLocalToken).mockResolvedValue({ localToken: LOCAL_TOKEN });
    render(<ExternalMcpCard mcp={LOCAL_TOKEN_MCP} authEnabled={false} />, { wrapper: Wrapper });
    await expandCard(user);
    expect(screen.getByText('Local MCP token')).toBeInTheDocument();
    // Before reveal: no token on screen, just the Reveal action.
    expect(screen.queryByText(LOCAL_TOKEN)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reveal token' }));
    expect(transport.revealMcpLocalToken).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(LOCAL_TOKEN)).toBeInTheDocument();
    // A copy control sits next to the token, in addition to the endpoint's — so
    // the expanded card exposes at least two "Copy to clipboard" buttons.
    const copyButtons = screen.getAllByRole('button', { name: /copy to clipboard/i });
    expect(copyButtons.length).toBeGreaterThanOrEqual(2);
  });

  it('embeds the revealed token in the setup snippet (placeholder until revealed)', async () => {
    // Purpose: the paste-ready client config carries the actual token once
    // revealed, so the user does not have to hand-edit a placeholder; before the
    // reveal the snippet keeps the placeholder (the card holds no token value).
    const user = userEvent.setup();
    const { Wrapper, transport } = createWrapper();
    vi.mocked(transport.revealMcpLocalToken).mockResolvedValue({ localToken: LOCAL_TOKEN });
    render(<ExternalMcpCard mcp={LOCAL_TOKEN_MCP} authEnabled={false} />, { wrapper: Wrapper });
    await expandCard(user);
    await user.click(screen.getByText('Setup instructions'));
    const presBefore = Array.from(document.querySelectorAll('pre'));
    expect(presBefore.some((p) => p.textContent?.includes('dork_mcp_YOUR_API_KEY'))).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Reveal token' }));
    await screen.findByText(LOCAL_TOKEN);
    const pres = Array.from(document.querySelectorAll('pre'));
    expect(pres.some((p) => p.textContent?.includes(`Bearer ${LOCAL_TOKEN}`))).toBe(true);
    expect(pres.some((p) => p.textContent?.includes('dork_mcp_YOUR_API_KEY'))).toBe(false);
  });

  it('hides the token and shows the environment badge in env mode', async () => {
    // Purpose: an MCP_API_KEY override is the bearer, so the local token does not
    // apply and is never shown.
    const user = userEvent.setup();
    const { Wrapper } = createWrapper();
    const mcp: McpConfig = { ...DEFAULT_MCP, authConfigured: true, authSource: 'env' };
    render(<ExternalMcpCard mcp={mcp} authEnabled={false} />, { wrapper: Wrapper });
    await expandCard(user);
    expect(screen.getByText('Environment variable')).toBeInTheDocument();
    expect(screen.queryByText('Local MCP token')).not.toBeInTheDocument();
  });

  it('shows an honest fallback in the degenerate login-off none state', async () => {
    // Purpose: login OFF with no token means generation failed (should not
    // happen in a normal boot) — the card says so plainly rather than
    // pretending auth is set.
    const user = userEvent.setup();
    const { Wrapper } = createWrapper();
    render(<ExternalMcpCard mcp={DEFAULT_MCP} authEnabled={false} />, { wrapper: Wrapper });
    await expandCard(user);
    expect(screen.getByText(/Couldn’t make a token for other apps/i)).toBeInTheDocument();
    expect(screen.queryByText('Local MCP token')).not.toBeInTheDocument();
  });

  it('shows personal-API-key guidance for login-on none (no keys minted yet)', async () => {
    // Purpose: login ON with authSource 'none' just means no personal API key
    // exists yet — a reachable state. The "couldn't generate a local token"
    // alarm would be false there; the card points at Settings → Login & security instead.
    const user = userEvent.setup();
    const { Wrapper } = createWrapper();
    render(<ExternalMcpCard mcp={DEFAULT_MCP} authEnabled={true} />, { wrapper: Wrapper });
    await expandCard(user);
    expect(screen.getByText(/personal API key/i)).toBeInTheDocument();
    expect(screen.queryByText(/Couldn’t make a token for other apps/i)).not.toBeInTheDocument();
  });

  it('opens a confirm dialog that warns clients break before rotating', async () => {
    // Purpose: rotating is destructive to configured clients, so the user must
    // confirm and the copy must say so plainly.
    const user = userEvent.setup();
    const { Wrapper } = createWrapper();
    render(<ExternalMcpCard mcp={LOCAL_TOKEN_MCP} authEnabled={false} />, { wrapper: Wrapper });
    await expandCard(user);
    await user.click(screen.getByRole('button', { name: 'Rotate' }));
    expect(screen.getByText('Rotate the local MCP token?')).toBeInTheDocument();
    expect(screen.getByText(/apps need the new one\. this can’t be undone/i)).toBeInTheDocument();
  });

  it('rotates the token, reveals the fresh value, and invalidates the config query', async () => {
    // Purpose: confirming calls the transport rotate method, shows the returned
    // fresh token immediately (no second reveal step), and refreshes the config.
    const user = userEvent.setup();
    const { Wrapper, transport, queryClient } = createWrapper();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    render(<ExternalMcpCard mcp={LOCAL_TOKEN_MCP} authEnabled={false} />, { wrapper: Wrapper });
    await expandCard(user);
    await user.click(screen.getByRole('button', { name: 'Rotate' }));
    await user.click(screen.getByRole('button', { name: 'Rotate token' }));
    await waitFor(() => expect(transport.rotateMcpLocalToken).toHaveBeenCalledTimes(1));
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: configKeys.all });
    // The rotate response carries the new token; it renders without a reveal.
    expect(await screen.findByText('dork_mcp_local_test')).toBeInTheDocument();
  });

  it('sends other devices to programs when login is on (QA S2)', async () => {
    const user = userEvent.setup();
    const { Wrapper } = createWrapper();
    render(<ExternalMcpCard mcp={LOCAL_TOKEN_MCP} authEnabled={true} />, { wrapper: Wrapper });
    await expandCard(user);
    expect(screen.getByText(/Other devices need a personal API key\./)).toBeInTheDocument();
    expect(
      screen.queryByText('Turn on "Ask for a password" in Login & security, then make a program.')
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'Make one in Login & security → Programs.' })
    );
    expect(setTabSpy).toHaveBeenCalledWith('security');
  });

  it('sends other devices to programs with login off once there is an owner (DOR-5313)', async () => {
    const user = userEvent.setup();
    const { Wrapper } = createWrapper();
    render(<ExternalMcpCard mcp={LOCAL_TOKEN_MCP} authEnabled={false} ownerExists />, {
      wrapper: Wrapper,
    });
    await expandCard(user);
    await user.click(
      screen.getByRole('button', { name: 'Make one in Login & security → Programs.' })
    );
    expect(setTabSpy).toHaveBeenCalledWith('security');
  });

  it('says login comes first when it is off and there is no owner (QA S2)', async () => {
    const user = userEvent.setup();
    const { Wrapper } = createWrapper();
    render(<ExternalMcpCard mcp={LOCAL_TOKEN_MCP} authEnabled={false} />, { wrapper: Wrapper });
    await expandCard(user);
    expect(screen.getByText(/Other devices need a personal API key\./)).toBeInTheDocument();
    expect(screen.queryByText('Make one in Login & security → Programs.')).not.toBeInTheDocument();
    await user.click(
      screen.getByRole('button', {
        name: 'Turn on "Ask for a password" in Login & security, then make a program.',
      })
    );
    expect(setTabSpy).toHaveBeenCalledWith('security');
  });

  it('reads green Enabled in local-token mode and amber Not protected only in none', () => {
    // Purpose: the header badge tracks authConfigured — local-token is gated
    // (green), only the degenerate none is unprotected (amber).
    const { Wrapper } = createWrapper();
    const { rerender } = render(<ExternalMcpCard mcp={LOCAL_TOKEN_MCP} authEnabled={false} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByText('Enabled')).toBeInTheDocument();
    expect(screen.queryByText('Not protected')).not.toBeInTheDocument();

    rerender(<ExternalMcpCard mcp={DEFAULT_MCP} authEnabled={false} />);
    expect(screen.getByText('Not protected')).toBeInTheDocument();
    expect(screen.queryByText('Enabled')).not.toBeInTheDocument();
  });
});

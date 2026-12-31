/**
 * @vitest-environment jsdom
 */
/**
 * Settings → Permissions → "Trusted sources": the list shows only what the server's read says
 * (never an add's answer, never an entry that doesn't fit its shape), the add control sends the
 * entry it names, Remove sends the id, and a host says outsiders can write there. An MCP server
 * is picked from the server's candidates: its endpoint shows in words with no variable's value,
 * an unpinned launcher says its code can change, and an add sends the candidate's id.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { McpTrustCandidate, TrustedSource } from '@dorkos/shared/permissions';
import { TransportProvider } from '@/layers/shared/model';
import { TooltipProvider } from '@/layers/shared/ui';
import { TrustedSourcesSection } from '../ui/TrustedSourcesSection';

// Radix Select reads pointer capture, which jsdom lacks.
Element.prototype.hasPointerCapture = () => false;
Element.prototype.setPointerCapture = () => {};
Element.prototype.releasePointerCapture = () => {};

afterEach(() => cleanup());

const DOCS: TrustedSource = {
  id: 'ts_aaaaaaaaaa',
  kind: 'host',
  host: 'docs.example.com',
  addedAt: '2026-12-01T00:00:00.000Z',
};

const FOLDER: TrustedSource = {
  id: 'ts_bbbbbbbbbb',
  kind: 'local-path',
  path: '/Users/test/projects/acme',
  addedAt: '2026-12-02T00:00:00.000Z',
};

/** A made-up secret: it must never reach the page. */
const FAKE_ENV_VALUE = 'fake-notes-token-value';

const BOUND_MCP: TrustedSource = {
  id: 'ts_eeeeeeeeee',
  kind: 'mcp-server',
  server: 'notes',
  endpoint: 'a'.repeat(64),
  endpointLabel: 'https://notes.example.com/mcp?token=…',
  addedAt: '2026-12-03T00:00:00.000Z',
};

const STDIO_CANDIDATE: McpTrustCandidate = {
  id: 'mcpc_0123456789abcdef01234567',
  server: 'notes',
  origin: 'project',
  endpoint: {
    transport: 'stdio',
    command: '/usr/local/bin/npx',
    // As the server words it: a secret-named flag's value is left out.
    args: ['-y', 'notes-mcp', '--api-key', '…', '--title', 'Team notes'],
    cwd: '/agents/wren',
    envNames: ['NOTES_MODE', 'NOTES_TOKEN'],
  },
  unpinned: true,
};

const HTTP_CANDIDATE: McpTrustCandidate = {
  id: 'mcpc_76543210fedcba9876543210',
  server: 'docs',
  origin: 'global',
  // As the server words it: a query's parameters by name only.
  endpoint: { transport: 'http', url: 'https://docs.example.com/mcp?token=…&org=…' },
  unpinned: false,
};

function renderSection(
  list: unknown[],
  candidates: McpTrustCandidate[] = [],
  trustEnded: string[] = []
) {
  const transport = createMockTransport();
  vi.mocked(transport.listTrustedSources).mockResolvedValue({
    trustedSources: list as TrustedSource[],
    trustEnded,
    nextCursor: null,
  });
  // A server that broke its word and sent a value would still be caught by the DOM check.
  vi.mocked(transport.listMcpTrustCandidates).mockResolvedValue({
    candidates: candidates.map((candidate) => ({
      ...candidate,
      env: { NOTES_TOKEN: FAKE_ENV_VALUE },
    })),
    nextCursor: null,
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        <TooltipProvider>
          <TrustedSourcesSection />
        </TooltipProvider>
      </TransportProvider>
    </QueryClientProvider>
  );
  return transport;
}

describe('TrustedSourcesSection', () => {
  it('says nothing is trusted when the list is empty', async () => {
    renderSection([]);
    expect(await screen.findByText('Nothing trusted yet.')).toBeInTheDocument();
  });

  it('lists each entry, a host with its outside-writers line, and drops one that doesn’t fit', async () => {
    renderSection([DOCS, FOLDER, { id: 'ts_cccccccccc', kind: 'mystery', addedAt: 'x' }]);
    const docs = await screen.findByTestId(`trusted-source-${DOCS.id}`);
    expect(docs).toHaveTextContent('docs.example.com');
    expect(docs).toHaveTextContent('Public repos and pages accept text from anyone.');
    const folder = screen.getByTestId(`trusted-source-${FOLDER.id}`);
    expect(folder).toHaveTextContent('The acme folder');
    expect(folder).not.toHaveTextContent('accept text from anyone');
    expect(screen.getAllByRole('button', { name: /^Stop trusting/ })).toHaveLength(2);
  });

  it('says which entries count as outside text again, and only those', async () => {
    const said =
      'Counts as outside text since agents were allowed to update Linear without asking.';
    const tracker: TrustedSource = {
      id: 'ts_dddddddddd',
      kind: 'connection',
      connectionId: 'conn-acme',
      toolkit: 'linear',
      addedAt: '2026-12-04T00:00:00.000Z',
    };
    renderSection([DOCS, tracker], [], [tracker.id]);
    expect(await screen.findByTestId(`trusted-source-${tracker.id}`)).toHaveTextContent(said);
    expect(screen.getByTestId(`trusted-source-${DOCS.id}`)).not.toHaveTextContent(said);
  });

  it('sends the host a person typed, normalized, and checks it first', async () => {
    const user = userEvent.setup();
    const transport = renderSection([]);
    await screen.findByText('Nothing trusted yet.');

    await user.type(screen.getByLabelText('Host'), 'not a host');
    await user.click(screen.getByRole('button', { name: 'Trust source' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a host like example.com.');
    expect(transport.addTrustedSource).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText('Host'));
    await user.type(screen.getByLabelText('Host'), 'https://Docs.Example.com/');
    await user.click(screen.getByRole('button', { name: 'Trust source' }));
    await waitFor(() =>
      expect(transport.addTrustedSource).toHaveBeenCalledWith({
        entry: { kind: 'host', host: 'docs.example.com' },
        surface: 'settings',
      })
    );
  });

  it('shows an added entry only once the server’s list returns it, not from the add’s answer', async () => {
    const user = userEvent.setup();
    const transport = renderSection([]);
    await screen.findByText('Nothing trusted yet.');
    // The add answers with the entry, and the fresh read hasn't come back: the list keeps what
    // the server last said.
    vi.mocked(transport.addTrustedSource).mockResolvedValue({
      changes: [],
      trustedSources: [DOCS],
      eventId: null,
    });
    vi.mocked(transport.listTrustedSources).mockReturnValue(new Promise(() => {}));

    await user.type(screen.getByLabelText('Host'), 'docs.example.com');
    await user.click(screen.getByRole('button', { name: 'Trust source' }));
    await waitFor(() => expect(transport.listTrustedSources).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for your OK.');
    expect(screen.queryByTestId(`trusted-source-${DOCS.id}`)).not.toBeInTheDocument();
    expect(screen.getByText('Nothing trusted yet.')).toBeInTheDocument();
  });

  it('sends the id when Remove is pressed', async () => {
    const user = userEvent.setup();
    const transport = renderSection([DOCS]);
    await user.click(await screen.findByRole('button', { name: 'Stop trusting docs.example.com' }));
    await waitFor(() => expect(transport.removeTrustedSource).toHaveBeenCalledWith(DOCS.id));
  });

  it('lists an MCP entry by its server and endpoint line, and says when one has no endpoint', async () => {
    renderSection([
      BOUND_MCP,
      { ...BOUND_MCP, id: 'ts_ffffffffff', endpointLabel: undefined },
      { ...BOUND_MCP, id: 'ts_dddddddddd', endpoint: undefined, endpointLabel: undefined },
    ]);
    const bound = await screen.findByTestId(`trusted-source-${BOUND_MCP.id}`);
    expect(bound).toHaveTextContent('notes server');
    expect(bound).toHaveTextContent('An MCP server can return text other people wrote.');
    // Two entries for one server read apart by their endpoint, in code type.
    const line = within(bound).getByTestId('trusted-source-detail');
    expect(line).toHaveTextContent('https://notes.example.com/mcp?token=…');
    expect(line).toHaveClass('font-mono');
    // An entry added before the line existed shows none.
    expect(
      within(screen.getByTestId('trusted-source-ts_ffffffffff')).queryByTestId(
        'trusted-source-detail'
      )
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('trusted-source-ts_dddddddddd')).toHaveTextContent(
      'Added before addresses were checked. Remove it and add it again.'
    );
  });
});

describe('trusting an MCP server', () => {
  it('shows the picked server’s endpoint in words, never a variable’s value', async () => {
    const user = userEvent.setup();
    renderSection([], [STDIO_CANDIDATE, HTTP_CANDIDATE]);
    await user.click(await screen.findByRole('radio', { name: 'MCP server' }));
    expect(screen.queryByText('MCP servers can’t be trusted yet.')).not.toBeInTheDocument();
    await choose(user, 'notes · The agent’s .mcp.json');

    const card = screen.getByTestId('mcp-trust-candidate-card');
    expect(card).toHaveTextContent('/usr/local/bin/npx');
    // Each argument reads apart: one with a space is quoted.
    expect(card).toHaveTextContent('-y notes-mcp --api-key … --title "Team notes"');
    expect(card).toHaveTextContent('/agents/wren');
    expect(card).toHaveTextContent('NOTES_MODE, NOTES_TOKEN. Values not shown.');
    expect(card).toHaveTextContent('The agent’s .mcp.json');
    expect(document.body).not.toHaveTextContent(FAKE_ENV_VALUE);
    // `npx` with no exact version: its code can change under the same endpoint.
    expect(screen.getByTestId('mcp-trust-candidate-unpinned')).toHaveTextContent(
      'Not pinned to a version, so new code it downloads stays trusted.'
    );

    await choose(user, 'docs · DorkOS, for every agent');
    expect(screen.getByTestId('mcp-trust-candidate-card')).toHaveTextContent(
      'https://docs.example.com/mcp?token=…&org=…'
    );
    expect(screen.queryByTestId('mcp-trust-candidate-unpinned')).not.toBeInTheDocument();
  });

  it('sends the picked candidate’s id, and lists it only once the server’s list does', async () => {
    const user = userEvent.setup();
    const transport = renderSection([], [STDIO_CANDIDATE]);
    await user.click(await screen.findByRole('radio', { name: 'MCP server' }));
    await user.click(screen.getByRole('button', { name: 'Trust source' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Pick a server first.');
    expect(transport.addTrustedSource).not.toHaveBeenCalled();

    vi.mocked(transport.addTrustedSource).mockResolvedValue({
      changes: [],
      trustedSources: [BOUND_MCP],
      eventId: null,
    });
    vi.mocked(transport.listTrustedSources).mockReturnValue(new Promise(() => {}));
    await choose(user, 'notes · The agent’s .mcp.json');
    await user.click(screen.getByRole('button', { name: 'Trust source' }));
    await waitFor(() =>
      expect(transport.addTrustedSource).toHaveBeenCalledWith({
        entry: { kind: 'mcp-server', candidate: STDIO_CANDIDATE.id },
        surface: 'settings',
      })
    );
    await waitFor(() => expect(transport.listTrustedSources).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId(`trusted-source-${BOUND_MCP.id}`)).not.toBeInTheDocument();
  });

  it('says so when there is no MCP server to trust, and offers nothing to send', async () => {
    const user = userEvent.setup();
    renderSection([]);
    await user.click(await screen.findByRole('radio', { name: 'MCP server' }));
    expect(
      await screen.findByText('No MCP servers yet. Servers your agents can use show up here.')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Trust source' })).toBeDisabled();
  });
});

/** Open the server picker and pick the option named `option`. */
async function choose(user: ReturnType<typeof userEvent.setup>, option: string) {
  await user.click(await screen.findByRole('combobox', { name: 'Server' }));
  await user.click(await screen.findByRole('option', { name: option }));
}

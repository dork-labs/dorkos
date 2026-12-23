/**
 * @vitest-environment jsdom
 */
/**
 * Settings → Permissions → "Trusted sources": the list shows only what the server's read says
 * (never an add's answer, never an entry that doesn't fit its shape), the add control sends the
 * entry it names, Remove sends the id, the MCP server kind can't be picked and says why, and a
 * host says outsiders can write there.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { TrustedSource } from '@dorkos/shared/permissions';
import { TransportProvider } from '@/layers/shared/model';
import { TooltipProvider } from '@/layers/shared/ui';
import { TrustedSourcesSection } from '../ui/TrustedSourcesSection';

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

function renderSection(list: unknown[]) {
  const transport = createMockTransport();
  vi.mocked(transport.listTrustedSources).mockResolvedValue({
    trustedSources: list as TrustedSource[],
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
    });
    vi.mocked(transport.listTrustedSources).mockReturnValue(new Promise(() => {}));

    await user.type(screen.getByLabelText('Host'), 'docs.example.com');
    await user.click(screen.getByRole('button', { name: 'Trust source' }));
    await waitFor(() => expect(transport.listTrustedSources).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId(`trusted-source-${DOCS.id}`)).not.toBeInTheDocument();
    expect(screen.getByText('Nothing trusted yet.')).toBeInTheDocument();
  });

  it('sends the id when Remove is pressed', async () => {
    const user = userEvent.setup();
    const transport = renderSection([DOCS]);
    await user.click(await screen.findByRole('button', { name: 'Stop trusting docs.example.com' }));
    await waitFor(() => expect(transport.removeTrustedSource).toHaveBeenCalledWith(DOCS.id));
  });

  it('shows MCP servers as a kind that can’t be picked, and says why', async () => {
    renderSection([]);
    expect(await screen.findByRole('radio', { name: /MCP server/ })).toBeDisabled();
    expect(screen.getByText('MCP servers can’t be trusted yet.')).toBeInTheDocument();
  });
});

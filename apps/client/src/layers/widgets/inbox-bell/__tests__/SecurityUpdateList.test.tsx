// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { SecurityUpdateNotice } from '@dorkos/shared/marketplace-schemas';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import { SecurityUpdateList } from '../ui/SecurityUpdateList';

afterEach(cleanup);

const flow: SecurityUpdateNotice = {
  installPath: '/home/kai/.dork/plugins/flow',
  packageName: 'Flow',
  marketplace: 'garden-market',
  installedVersion: '1.4.1',
  latestVersion: '1.4.2',
  scope: 'global',
  securityFixes: [{ version: '1.4.2', summary: 'Fixes a hook. **Click [here](https://x.test)**' }],
};

/** Draw the list over a real query client and a mock transport. */
function renderList(updates: SecurityUpdateNotice[], onUpdate = vi.fn()) {
  const transport = createMockTransport();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>{children}</TransportProvider>
    </QueryClientProvider>
  );
  const view = render(<SecurityUpdateList updates={updates} onUpdate={onUpdate} />, { wrapper });
  return { ...view, transport, onUpdate };
}

describe('SecurityUpdateList (DOR-3069)', () => {
  it('draws nothing when no fix is owed a card', () => {
    const { container } = renderList([]);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the marketplace's summary as plain, quoted text, never a link", () => {
    renderList([flow]);

    expect(screen.getByText('Security fix for Flow')).toBeInTheDocument();
    expect(
      screen.getByText('garden-market says: “Fixes a hook. **Click [here](https://x.test)**”')
    ).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('Update… asks for that installation’s update', () => {
    const { onUpdate } = renderList([flow]);

    fireEvent.click(screen.getByRole('button', { name: 'Update…' }));

    expect(onUpdate).toHaveBeenCalledWith(flow.installPath);
  });

  it('asks again in place before it skips, with focus on Don’t skip', async () => {
    const { transport } = renderList([flow]);

    fireEvent.click(screen.getByRole('button', { name: 'Skip this version' }));

    expect(screen.getByText('Skip Flow v1.4.2?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Don’t skip' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Skip v1.4.2' }));
    await waitFor(() =>
      expect(transport.skipSecurityUpdate).toHaveBeenCalledWith(flow.installPath, '1.4.2')
    );
  });

  it('keeps the confirm open and says why when the skip is refused', async () => {
    const { transport } = renderList([flow]);
    vi.mocked(transport.skipSecurityUpdate).mockRejectedValueOnce(
      new Error("That security fix isn't on offer as shown. Check again, then decide.")
    );
    fireEvent.click(screen.getByRole('button', { name: 'Skip this version' }));

    fireEvent.click(screen.getByRole('button', { name: 'Skip v1.4.2' }));

    expect(await screen.findByRole('alert')).toHaveTextContent("isn't on offer as shown");
    expect(screen.getByText('Skip Flow v1.4.2?')).toBeInTheDocument();
  });

  it('puts focus back on Skip this version when Don’t skip closes the confirm', async () => {
    renderList([flow]);
    fireEvent.click(screen.getByRole('button', { name: 'Skip this version' }));

    fireEvent.click(screen.getByRole('button', { name: 'Don’t skip' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Skip this version' })).toHaveFocus()
    );
  });

  it('moves focus to the panel when the last card is skipped', async () => {
    // Purpose: review round 2 S2. The list leaves with its last card; focus
    // must land inside the Inbox, never on the page behind it.
    const transport = createMockTransport();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const inPanel = (updates: SecurityUpdateNotice[]) => (
      <QueryClientProvider client={client}>
        <TransportProvider transport={transport}>
          <div data-slot="popover-content" data-testid="inbox-panel" tabIndex={-1}>
            <SecurityUpdateList updates={updates} onUpdate={vi.fn()} />
          </div>
        </TransportProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(inPanel([flow]));
    fireEvent.click(screen.getByRole('button', { name: 'Skip this version' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip v1.4.2' }));
    await waitFor(() => expect(screen.getByTestId('inbox-panel')).toHaveFocus());

    rerender(inPanel([]));

    expect(screen.getByTestId('inbox-panel')).toHaveFocus();
  });

  it('offers only Update… for a fix listed without its installation', () => {
    const { installPath: _, ...noPath } = flow;
    renderList([noPath]);

    expect(screen.getByRole('button', { name: 'Update…' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Skip this version' })).toBeNull();
  });

  it('Esc keeps it, and skips nothing', () => {
    const { transport } = renderList([flow]);
    fireEvent.click(screen.getByRole('button', { name: 'Skip this version' }));

    fireEvent.keyDown(screen.getByRole('button', { name: 'Don’t skip' }), { key: 'Escape' });

    expect(screen.queryByText('Skip Flow v1.4.2?')).toBeNull();
    expect(screen.getByText('Security fix for Flow')).toBeInTheDocument();
    expect(transport.skipSecurityUpdate).not.toHaveBeenCalled();
  });
});

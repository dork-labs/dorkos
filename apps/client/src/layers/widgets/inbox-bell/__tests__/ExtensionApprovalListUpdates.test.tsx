/**
 * An updated mini app's Activity row says it is an update, from the version
 * the person last allowed (DOR-4984), including when only new places wait
 * and the app keeps running.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PendingExtensionApproval } from '@dorkos/shared/extension-approval-schemas';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import { placesReaskLine } from '../lib/places-reask';
import { ExtensionApprovalList } from '../ui/ExtensionApprovalList';

afterEach(cleanup);

/** A made-up app that keeps running while a newly declared place waits. */
const ATLAS: PendingExtensionApproval = {
  id: 'atlas',
  name: 'Atlas',
  version: '1.1.0',
  path: '/home/me/.dork/plugins/atlas/.dork/extensions/atlas',
  plugin: 'atlas',
  sourceLabel: 'atlas plugin · dork-labs/marketplace',
  runsInServer: false,
  adds: 'It adds an Atlas tab and ⌘K commands',
  since: '2026-12-04T12:00:00.000Z',
  why: 'v1.0.0 → v1.1.0. It now also wants to show ⌘K commands. It runs as you.',
  permissions: null,
  added: { net: [], run: [], agents: false, runtime: false, slots: ['command-palette.items'] },
  agentTools: [],
  agentSkills: [],
  digest: null,
  changedFiles: [],
  updatedFrom: '1.0.0',
  placesOnly: true,
};

/** Render the list over a quiet mock transport. */
function renderList(approvals: PendingExtensionApproval[]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <TransportProvider transport={createMockTransport()}>{children}</TransportProvider>
      </QueryClientProvider>
    );
  }
  return render(<ExtensionApprovalList approvals={approvals} onOpenSettings={vi.fn()} />, {
    wrapper: Wrapper,
  });
}

describe('an updated mini app in Activity', () => {
  // Purpose: an update that only adds a place still reads as an update, not a new app.
  it('says it was updated, from which version, when only new places wait', () => {
    renderList([ATLAS]);
    expect(
      screen.getByText('Atlas was updated and wants to show in new places.')
    ).toBeInTheDocument();
    const why = screen.getByText(/It keeps working meanwhile\. Adds ⌘K commands\./);
    expect(why).toHaveTextContent(
      'v1.0.0 →to v1.1.0. It keeps working meanwhile. Adds ⌘K commands.'
    );
    // The arrow is read out as "to", as on the Marketplace's Installed rows.
    expect(within(why).getByText('→')).toHaveAttribute('aria-hidden');
    expect(within(why).getByText('to')).toHaveClass('sr-only');
  });

  // Purpose: an app that was not updated keeps its own words.
  it('keeps the plain places words when the version did not move', () => {
    renderList([{ ...ATLAS, version: '1.0.0', updatedFrom: null, changedFiles: null }]);
    expect(screen.getByText('Atlas wants to show in new places.')).toBeInTheDocument();
    expect(screen.getByText('It keeps working meanwhile. Adds ⌘K commands.')).toBeInTheDocument();
  });

  // Purpose: a row in the shared places card names the update too.
  it('names the versions on a shared places card row', () => {
    expect(placesReaskLine(ATLAS)).toBe('v1.0.0 → v1.1.0, adds ⌘K commands');
    expect(placesReaskLine({ ...ATLAS, updatedFrom: null })).toBe('adds ⌘K commands');
  });

  // Purpose: a version that already starts with "v" is not given a second one.
  it('adds a v only before a digit', () => {
    expect(placesReaskLine({ ...ATLAS, updatedFrom: 'v1.0.0', version: 'v1.1.0' })).toBe(
      'v1.0.0 → v1.1.0, adds ⌘K commands'
    );
  });
});

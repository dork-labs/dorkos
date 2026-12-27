/**
 * A card that names another agent looks that agent up for its face (DOR-5800),
 * so it draws inside a transport and a query client.
 *
 * @module features/chat/__tests__/agent-lookup-test-helpers
 */
import React from 'react';
import { render, type RenderResult } from '@testing-library/react';
import { createMockTransport } from '@dorkos/test-utils';
import { TestProviders } from '@dorkos/test-utils/react-helpers';
import { TransportProvider } from '@/layers/shared/model';

/**
 * Render with what an agent lookup needs.
 *
 * @param ui - What to render.
 */
export function renderWithAgentLookup(ui: React.ReactElement): RenderResult {
  const transport = createMockTransport();
  return render(ui, {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <TestProviders>
        <TransportProvider transport={transport}>{children}</TransportProvider>
      </TestProviders>
    ),
  });
}

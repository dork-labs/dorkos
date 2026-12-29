/**
 * @vitest-environment jsdom
 */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { MOCK_TEAM_ROSTER } from '@/dev/mock-samples';
import { TransportProvider } from '@/layers/shared/model';
import { PermissionsPage } from '../ui/pages/PermissionsPage';

afterEach(cleanup);

it.each(['codex', 'opencode'] as const)(
  'shows tool rules for %s agents with supportsMcp off',
  async (runtime) => {
    const base = MOCK_TEAM_ROSTER.find((m) => m.id === 'agent-warden')!;
    const member = { ...base, agent: { ...base.agent!, runtime } };
    const transport = createMockTransport();
    const client = new QueryClient();
    const capabilities = await transport.getCapabilities();
    expect(capabilities.capabilities[runtime]?.supportsMcp).toBe(false);
    client.setQueryData(['capabilities'], capabilities);

    const defaults = await transport.getAgentPermissions(member.id);
    const level = { state: 'ask', source: 'preset', layer: 'default' } as const;
    vi.mocked(transport.getAgentPermissions).mockResolvedValue({
      ...defaults,
      areas: [
        {
          id: 'rooms',
          label: 'Rooms',
          description: 'Manage rooms',
          kind: 'state',
          floor: false,
          actions: [],
          resolved: level,
          inherited: level,
          changedOutsideAt: null,
        },
      ],
    });
    render(
      <QueryClientProvider client={client}>
        <TransportProvider transport={transport}>
          <PermissionsPage member={member} roster={MOCK_TEAM_ROSTER} onPush={vi.fn()} />
        </TransportProvider>
      </QueryClientProvider>
    );
    expect(await screen.findByTestId('permission-row-rooms')).toHaveTextContent('Rooms');
    expect(screen.queryByText(/can’t use DorkOS tools/)).not.toBeInTheDocument();
    const outside = await screen.findByText('Outside text');
    const files = await screen.findByTestId('permission-row-files');
    expect(outside.compareDocumentPosition(files) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
);

/**
 * @vitest-environment jsdom
 */
/**
 * An agent's Files & commands row: a person can pin the level it inherits as
 * its own by picking that level (DOR-5746), and picking its own level again
 * writes nothing.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { AgentPermissionsResponse } from '@dorkos/shared/permissions';
import { TransportProvider } from '@/layers/shared/model';

import { AgentFilesAndCommandsRow } from '../ui/FilesAndCommandsRow';

afterEach(() => cleanup());

function renderRow(files: AgentPermissionsResponse['filesAndCommands']) {
  const transport = createMockTransport();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>{children}</TransportProvider>
    </QueryClientProvider>
  );
  render(
    <AgentFilesAndCommandsRow
      agentId="a1"
      agentName="warden"
      files={files}
      open={false}
      onOpenChange={() => {}}
    />,
    { wrapper }
  );
  return transport;
}

const inheritedFull = {
  stop: 'autonomy',
  source: 'default',
  inherited: { stop: 'autonomy', source: 'default' },
} as AgentPermissionsResponse['filesAndCommands'];

describe('AgentFilesAndCommandsRow', () => {
  it('pins the inherited level as the agent’s own when a person picks it', async () => {
    const transport = renderRow(inheritedFull);
    await userEvent.click(screen.getByRole('radio', { name: /full/i }));
    await waitFor(() =>
      expect(transport.patchAgentPermissions).toHaveBeenCalledWith(
        'a1',
        expect.objectContaining({ filesAndCommands: 'autonomy' })
      )
    );
  });

  it('writes nothing when the agent already has that level as its own', async () => {
    const transport = renderRow({ ...inheritedFull, source: 'agent' });
    await userEvent.click(screen.getByRole('radio', { name: /full/i }));
    expect(transport.patchAgentPermissions).not.toHaveBeenCalled();
  });

  it('still saves a different level', async () => {
    const transport = renderRow(inheritedFull);
    await userEvent.click(screen.getByRole('radio', { name: /act/i }));
    await waitFor(() =>
      expect(transport.patchAgentPermissions).toHaveBeenCalledWith(
        'a1',
        expect.objectContaining({ filesAndCommands: 'act' })
      )
    );
    expect(transport.patchAgentPermissions).toHaveBeenCalledTimes(1);
  });
});

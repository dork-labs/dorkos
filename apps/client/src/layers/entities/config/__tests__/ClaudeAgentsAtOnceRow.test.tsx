// @vitest-environment jsdom
/** The row for how many Claude agents run at once: what it says, what it writes, its range. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ServerConfig } from '@dorkos/shared/types';
import { UserConfigSchema } from '@dorkos/shared/config-schema';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import {
  CLAUDE_AGENTS_LABEL,
  CLAUDE_AGENTS_LIMIT,
  ClaudeAgentsAtOnceRow,
} from '../ui/ClaudeAgentsAtOnceRow';

function show(warmProcesses: { used: number; size: number; sizedBy: 'setting' | 'memory' } | null) {
  const transport = createMockTransport({
    getConfig: vi.fn().mockResolvedValue({
      capacity: { maxAgentChats: 8, loadAverage: null, freeDiskBytes: null, warmProcesses },
    } as unknown as ServerConfig),
    updateConfig: vi.fn().mockResolvedValue(undefined),
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<ClaudeAgentsAtOnceRow />, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <TransportProvider transport={transport}>{children}</TransportProvider>
      </QueryClientProvider>
    ),
  });
  return transport;
}

afterEach(() => cleanup());

describe('ClaudeAgentsAtOnceRow', () => {
  it('says how many are open and that the number is automatic, and saves a number', async () => {
    const transport = show({ used: 3, size: 24, sizedBy: 'memory' });
    const input = await screen.findByLabelText(CLAUDE_AGENTS_LABEL);
    expect(input).toHaveValue(24);
    expect(screen.getByText(/your own chats’ too\. 3 open now\./)).toBeInTheDocument();
    expect(screen.getByText('Automatic')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use automatic' })).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: '30' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() =>
      expect(transport.updateConfig).toHaveBeenCalledWith({
        runtimes: { claudeCode: { maxWarmProcesses: 30 } },
      })
    );
  });

  it('goes back to automatic from a number a person set', async () => {
    const transport = show({ used: 3, size: 6, sizedBy: 'setting' });
    fireEvent.click(await screen.findByRole('button', { name: 'Use automatic' }));
    expect(screen.queryByText('Automatic')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(transport.updateConfig).toHaveBeenCalledWith({
        runtimes: { claudeCode: { maxWarmProcesses: null } },
      })
    );
  });

  it('keeps its range to the config schema’s', () => {
    const at = (n: number | null) =>
      UserConfigSchema.safeParse({ version: 1, runtimes: { claudeCode: { maxWarmProcesses: n } } })
        .success;
    expect([null, CLAUDE_AGENTS_LIMIT.min, CLAUDE_AGENTS_LIMIT.max].map(at)).toEqual([
      true,
      true,
      true,
    ]);
    expect([CLAUDE_AGENTS_LIMIT.min - 1, CLAUDE_AGENTS_LIMIT.max + 1].map(at)).toEqual([
      false,
      false,
    ]);
  });
});

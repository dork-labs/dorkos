/**
 * @vitest-environment jsdom
 */
/**
 * The Outside text rows (spec `fewer-asks` §7.1, §7.3): a person picks a stop for everyone or one
 * agent, an agent they didn't make says why it stays at Ask first, and the row for messages from
 * outside the team is fixed.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { AgentOutsideTextResponse } from '@dorkos/shared/permissions';
import { TransportProvider } from '@/layers/shared/model';

import { AgentOutsideTextRow, DefaultOutsideTextRow } from '../ui/OutsideTextRow';
import { PermissionList } from '../ui/PermissionList';

afterEach(() => cleanup());

function renderWith(
  node: ReactNode,
  agent?: Partial<AgentOutsideTextResponse>,
  setup?: (transport: ReturnType<typeof createMockTransport>) => void
) {
  const transport = createMockTransport();
  setup?.(transport);
  if (agent) {
    vi.mocked(transport.getAgentOutsideText).mockResolvedValue({
      stop: 'ask',
      own: null,
      inherited: 'ask',
      everyone: 'ask',
      ownerMade: true,
      strangerTurns: 'ask',
      ...agent,
    });
  }
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>{node}</TransportProvider>
    </QueryClientProvider>
  );
  return transport;
}

describe('DefaultOutsideTextRow', () => {
  it('sets everyone’s stop, and shows the fixed row for messages from outside the team', async () => {
    const transport = renderWith(<DefaultOutsideTextRow />);
    await userEvent.click(await screen.findByRole('radio', { name: 'Don’t ask' }));
    await waitFor(() =>
      expect(transport.setOutsideText).toHaveBeenCalledWith({ stop: 'off', surface: 'settings' })
    );
    expect(screen.getByText('Messages from outside your team')).toBeInTheDocument();
  });
});

describe('when there is no answer yet, or none came', () => {
  it.each([
    ['everyone', <DefaultOutsideTextRow key="d" />, 'getOutsideText' as const],
    ['one agent', <AgentOutsideTextRow key="a" agentId="a1" />, 'getAgentOutsideText' as const],
  ])('holds its place for %s, then says so and asks again', async (_, row, read) => {
    let fail: (error: Error) => void = () => {};
    const transport = renderWith(row, undefined, (mock) =>
      vi
        .mocked(mock[read] as () => Promise<never>)
        .mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)))
    );
    expect(await screen.findByTestId('outside-text-loading')).toBeInTheDocument();

    fail(new Error('not here'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load this setting.');
    expect(screen.queryByTestId('outside-text-loading')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('radio', { name: 'Ask first' })).toBeInTheDocument();
    expect(transport[read]).toHaveBeenCalledTimes(2);
  });
});

describe('AgentOutsideTextRow', () => {
  it('says an agent the owner didn’t make stays at Ask first when everyone’s is looser', async () => {
    renderWith(<AgentOutsideTextRow agentId="a1" />, {
      ownerMade: false,
      everyone: 'off',
    });
    expect(
      await screen.findByText(
        'Ask first: you didn’t make this agent, so everyone’s setting doesn’t apply.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', {
        name: 'Why does this agent ignore everyone’s Outside text setting?',
      })
    ).toBeInTheDocument();
  });

  it('shows what it inherits, sets its own stop, and resets it', async () => {
    const transport = renderWith(<AgentOutsideTextRow agentId="a1" />, {
      stop: 'record-only',
      inherited: 'record-only',
      everyone: 'record-only',
    });
    expect(await screen.findByText('Same as everyone (Flag only)')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Ask first' }));
    await waitFor(() =>
      expect(transport.setAgentOutsideText).toHaveBeenCalledWith('a1', {
        stop: 'ask',
        surface: 'agent-page',
      })
    );
  });

  it('puts its own stop back on what it inherits', async () => {
    const transport = renderWith(<AgentOutsideTextRow agentId="a1" />, {
      stop: 'off',
      own: 'off',
    });
    await userEvent.click(await screen.findByRole('button', { name: /reset to default/i }));
    await waitFor(() =>
      expect(transport.setAgentOutsideText).toHaveBeenCalledWith('a1', {
        stop: null,
        surface: 'agent-page',
      })
    );
  });
});

describe('an agent’s Permissions list', () => {
  it('shows a note under Outside text and above the rows it speaks for', async () => {
    renderWith(
      <PermissionList scope={{ kind: 'agent', agentId: 'a1' }} agentNote={<p>No tools here.</p>} />,
      {},
      (transport) =>
        vi.mocked(transport.getAgentPermissions).mockResolvedValue({
          agentId: 'a1',
          agentName: 'quill',
          overrides: {},
          filesAndCommands: {
            stop: 'act',
            source: 'default',
            inherited: { stop: 'act', source: 'default' },
          },
          areas: [],
        })
    );
    const note = await screen.findByText('No tools here.');
    const outside = await screen.findByText('Outside text');
    const files = await screen.findByTestId('permission-row-files');
    expect(outside.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(note.compareDocumentPosition(files) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

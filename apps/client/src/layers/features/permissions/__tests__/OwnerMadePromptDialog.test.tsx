/**
 * @vitest-environment jsdom
 */
/**
 * The one-time "Which of these agents did you make?" question: it lists only
 * agents nobody has decided on, ticks nothing, saves only what a person ticked,
 * and Skip marks nothing.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import type { OwnerMadeAgent } from '@dorkos/shared/permissions';
import { TransportProvider } from '@/layers/shared/model';
import { TooltipProvider } from '@/layers/shared/ui';
import { OwnerMadePromptDialog } from '../ui/OwnerMadePromptDialog';

afterEach(() => cleanup());

function agent(id: string, name: string, overrides: Partial<OwnerMadeAgent> = {}): OwnerMadeAgent {
  return {
    id,
    name,
    origin: { kind: 'folder' },
    ownerMade: false,
    mark: null,
    moved: false,
    movedNotice: false,
    folder: `/Users/test/agents/${id}`,
    madeAgents: 0,
    canUnmark: true,
    ...overrides,
  };
}

const AGENTS = [
  agent('dorkbot', 'DorkBot', { origin: { kind: 'dorkos' }, ownerMade: true, canUnmark: false }),
  agent('made', 'made-here-bot', { origin: { kind: 'made-here' }, ownerMade: true }),
  agent('found', 'found-bot'),
  agent('moved', 'moved-bot', { mark: 'marked', moved: true, movedNotice: true }),
  agent('declined', 'declined-bot', { mark: 'unmarked' }),
  agent('unchecked', 'unchecked-bot', { origin: { kind: 'unknown' } }),
];

function renderDialog(mode?: 'question' | 'moved') {
  const transport = createMockTransport();
  vi.mocked(transport.listOwnerMade).mockResolvedValue({
    agents: AGENTS,
    askPerson: true,
    nextCursor: null,
  });
  const onOpenChange = vi.fn();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        <TooltipProvider>
          <OwnerMadePromptDialog open onOpenChange={onOpenChange} mode={mode} />
        </TooltipProvider>
      </TransportProvider>
    </QueryClientProvider>
  );
  return { transport, onOpenChange };
}

describe('OwnerMadePromptDialog', () => {
  it('lists only undecided agents, moved ones too, with nothing ticked and Save off', async () => {
    renderDialog();
    expect(await screen.findByText('found-bot')).toBeInTheDocument();
    expect(screen.getByText('moved-bot')).toBeInTheDocument();
    expect(screen.queryByText('declined-bot')).not.toBeInTheDocument();
    expect(screen.queryByText('made-here-bot')).not.toBeInTheDocument();
    for (const box of screen.getAllByRole('checkbox')) expect(box).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it("says when it couldn't check where an agent came from, and counts the rest truly", async () => {
    renderDialog();
    expect(await screen.findByText('Origin unknown')).toBeInTheDocument();
    expect(
      screen.getByText('DorkOS couldn’t check where this agent came from.')
    ).toBeInTheDocument();
    // The moved agent says so, so it never reads as one that already counts.
    expect(screen.getByText('Folder moved')).toBeInTheDocument();
    // DorkBot plus the one agent made in DorkOS: nothing is called "made in DorkOS" by count.
    expect(screen.getByText('DorkBot and 1 other agent already count.')).toBeInTheDocument();
  });

  it('saves only the ticked agents', async () => {
    const user = userEvent.setup();
    const { transport } = renderDialog();
    await user.click(await screen.findByText('found-bot'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(transport.answerOwnerMadePrompt).toHaveBeenCalledWith({
        answer: 'confirmed',
        agentIds: ['found'],
      })
    );
  });

  it('Skip marks nothing', async () => {
    const user = userEvent.setup();
    const { transport } = renderDialog();
    await screen.findByText('found-bot');
    await user.click(screen.getByRole('button', { name: 'Skip' }));
    await waitFor(() =>
      expect(transport.answerOwnerMadePrompt).toHaveBeenCalledWith({
        answer: 'dismissed',
        agentIds: [],
      })
    );
  });

  it('in moved mode lists only the moved agents with where they are now, and saves the moved answer', async () => {
    const user = userEvent.setup();
    const { transport } = renderDialog('moved');
    expect(await screen.findByText('moved-bot')).toBeInTheDocument();
    expect(screen.getByTitle(/^Now in .*agents\/moved$/)).toBeInTheDocument();
    // Undecided, but never marked: not on this list.
    expect(screen.queryByText('found-bot')).not.toBeInTheDocument();
    for (const box of screen.getAllByRole('checkbox')) expect(box).not.toBeChecked();

    await user.click(screen.getByText('moved-bot'));
    await user.click(screen.getByRole('button', { name: 'Mark again' }));
    await waitFor(() =>
      expect(transport.answerOwnerMadeMoved).toHaveBeenCalledWith({ marked: ['moved'], left: [] })
    );
    expect(transport.answerOwnerMadePrompt).not.toHaveBeenCalled();
  });
});

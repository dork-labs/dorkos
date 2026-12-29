/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApprovalSubjectSchema } from '@dorkos/shared/approval-schemas';
import { DESTRUCTIVE_HOLD_MS } from '@dorkos/shared/connector-hold-schemas';
import type { ConnectorAgentRequestItem } from '@dorkos/shared/connector-schemas';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import { ApprovalSubject } from '../ui/ApprovalSubject';

afterEach(cleanup);

function renderSubject(subject: Parameters<typeof ApprovalSubject>[0]['subject']) {
  const transport = createMockTransport({
    getConnectorAgentRequest: vi.fn().mockResolvedValue({
      requestId: 'request-01KX',
      agent: { id: 'agent-newbie', displayName: 'Flow Snapshot' },
    } as ConnectorAgentRequestItem),
    // Two agents with the same name: only the face tells them apart.
    listMeshAgents: vi.fn().mockResolvedValue({
      agents: [
        { id: 'agent-twin', name: 'twin', displayName: 'Flow Snapshot', icon: '🦊' },
        { id: 'agent-newbie', name: 'newbie', displayName: 'Flow Snapshot', icon: '📸' },
      ],
    }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>
        <ApprovalSubject subject={subject} />
      </TransportProvider>
    </QueryClientProvider>
  );
  return transport;
}

describe('ApprovalSubject', () => {
  // A watch (spec `one-wake-and-watchers` §8.1): the name is the watch's label, as the person
  // reads it on the chat's line, in plain text; the id is the quiet second line, as designed.
  it('names a watch by its label in plain text, with its id as the quiet second line', () => {
    renderSubject({
      kind: 'wake',
      label: '<b>PR #123</b> in acme/site',
      id: '01WAKEDEMO0000000000000000',
    });
    const card = document.querySelector('[data-slot="approval-subject"]')!;
    expect(card).toHaveTextContent('Watch');
    expect(screen.getByText('<b>PR #123</b> in acme/site')).toBeInTheDocument();
    // Plain text: markup in a label is shown, never rendered.
    expect(card.querySelector('b')).toBeNull();
    expect(document.querySelector('[data-slot="approval-subject-id"]')).toHaveTextContent(
      '01WAKEDEMO0000000000000000'
    );
  });

  it('names a waiting action in full, on as many lines as it needs, with its id beneath', () => {
    const label = '“Delete message” in Gmail, asked by Scout';
    renderSubject({ kind: 'held_action', label, id: 'hold-made-up' });
    expect(screen.getByText('Waiting action')).toBeInTheDocument();
    expect(screen.getByText(label)).not.toHaveClass('truncate');
    expect(screen.getByText('hold-made-up')).toBeInTheDocument();
  });

  it('says on a waiting action’s card, and no other, that Allow alone doesn’t stop it', () => {
    const note = () => document.querySelector('[data-slot="held-action-note"]');
    for (const kind of ApprovalSubjectSchema.shape.kind.options) {
      renderSubject({ kind, label: 'Made up', id: 'made-up' });
      expect(note() !== null, kind).toBe(kind === 'held_action');
      if (kind === 'held_action') {
        expect(note()).toHaveTextContent('It doesn’t stop it by itself.');
        expect(note()).toHaveTextContent(`It runs ${DESTRUCTIVE_HOLD_MS / 1000} seconds after`);
        expect(note()).toHaveTextContent('press Cancel next to it in the Inbox');
      }
      cleanup();
    }
  });

  // Security S2 on #3575: the face is what tells two same-named agents apart, so it must be the
  // asking agent's own.
  it('draws the asking agent’s own avatar, never a same-named agent’s', async () => {
    renderSubject({ kind: 'agent_request', label: 'Flow Snapshot · Linear', id: 'request-01KX' });
    await waitFor(() =>
      expect(document.querySelector('[data-slot="approval-subject-agent"]')).not.toBeNull()
    );
    const avatar = document.querySelector('[data-slot="approval-subject-agent"]')!;
    expect(avatar).toHaveTextContent('📸');
    expect(avatar).not.toHaveTextContent('🦊');
  });

  it('names another agent’s request by who asked and the app, with their avatar; the id waits behind ⓘ', async () => {
    const user = userEvent.setup();
    renderSubject({ kind: 'agent_request', label: 'Flow Snapshot · Linear', id: 'request-01KX' });

    expect(screen.getByText('Read request')).toBeInTheDocument();
    expect(screen.getByText('Flow Snapshot · Linear')).toBeInTheDocument();
    expect(screen.queryByText('request-01KX')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(document.querySelector('[data-slot="approval-subject-agent"]')).not.toBeNull()
    );

    const details = screen.getByRole('button', { name: 'Details' });
    expect(details).toHaveAttribute('aria-expanded', 'false');
    await user.click(details);
    expect(details).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('request-01KX')).toBeInTheDocument();
  });

  it('shows an agent’s folder in place of its id when the card names one', () => {
    renderSubject({ kind: 'agent', label: 'Scribe', id: '01KXQ3P7AD', place: '~/agents/scribe' });
    expect(screen.getByText('~/agents/scribe')).toBeInTheDocument();
    expect(screen.queryByText('01KXQ3P7AD')).not.toBeInTheDocument();
  });

  it('names a chat a message would go to in words; its ids wait behind ⓘ, with no avatar', async () => {
    const user = userEvent.setup();
    const transport = renderSubject({
      kind: 'chat',
      label: 'Telegram: Team chat',
      id: 'binding-0001:-100424242',
    });
    expect(screen.getByText('Chat')).toBeInTheDocument();
    expect(screen.getByText('Telegram: Team chat')).toBeInTheDocument();
    expect(screen.queryByText('binding-0001:-100424242')).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="approval-subject-agent"]')).toBeNull();
    expect(transport.getConnectorAgentRequest).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText('binding-0001:-100424242')).toBeInTheDocument();
  });

  it('keeps the id in view for every other kind, and reads no request for it', () => {
    const transport = renderSubject({ kind: 'agent', label: 'DorkBot', id: '01KXQ3P7AD' });
    expect(screen.getByText('01KXQ3P7AD')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Details' })).not.toBeInTheDocument();
    expect(transport.getConnectorAgentRequest).not.toHaveBeenCalled();
  });
});

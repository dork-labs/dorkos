/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ConnectionEventDefinitionPage } from '@dorkos/shared/connector-event-schemas';
import type { TeamMember } from '@dorkos/shared/team-schemas';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import { ConnectionNotifications } from '../ui/ConnectionNotifications';

Element.prototype.hasPointerCapture = () => false;
Element.prototype.setPointerCapture = () => {};
Element.prototype.releasePointerCapture = () => {};

afterEach(cleanup);

function member(id: string, displayName: string, isSystem: boolean): TeamMember {
  return {
    id,
    kind: 'agent',
    displayName,
    handle: id,
    isSelf: false,
    ownerId: null,
    origin: 'local',
    agent: {
      manifestId: id,
      runtime: 'claude-code',
      healthStatus: 'active',
      recentlyActive: true,
      activity: { working: null, lastActiveAt: null },
      isDefault: !isSystem,
      isSystem,
      registeredAt: '2026-09-01T00:00:00.000Z',
    },
  };
}

function definition(
  id: string,
  eventType: string,
  displayName: string
): ConnectionEventDefinitionPage['definitions'][number] {
  return {
    id,
    eventType,
    displayName,
    toolkit: 'gmail',
    toolkitVersion: '2026-09-01',
    definitionHash: `sha256:${'a'.repeat(64)}`,
    filterSchema: {
      type: 'object',
      properties: { folder: { type: 'string', title: 'Folder' } },
      required: ['folder'],
    },
    payloadSchema: {},
    deliveryMode: 'webhook',
    expectedCadenceSeconds: null,
  };
}

function renderWithMiniApp() {
  const create = vi.fn().mockResolvedValue({ status: 'active', subscriptionId: 'subscription-a' });
  const transport = createMockTransport({
    getConnectionEventSource: vi.fn().mockResolvedValue({
      setupMode: 'managed',
      configured: false,
      endpoint: null,
      reason: null,
      miniApps: [{ id: 'mail-lookout', name: 'Mail Lookout', eventTypes: ['gmail.message.new'] }],
    }),
    listConnectionEventDefinitions: vi.fn().mockResolvedValue({
      definitions: [
        definition('definition-new', 'gmail.message.new', 'New email'),
        definition('definition-label', 'gmail.label.added', 'Label added'),
      ],
    }),
    listConnectionEventSubscriptions: vi.fn().mockResolvedValue({ subscriptions: [] }),
    createConnectionEventSubscription: create,
  });
  vi.mocked(transport.getTeamRoster).mockResolvedValue({
    members: [member('agent-a', 'Researcher', false), member('agent-dorkbot', 'DorkBot', true)],
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        <ConnectionNotifications connectionId="connection-a" />
      </TransportProvider>
    </QueryClientProvider>
  );
  return create;
}

async function choose(user: ReturnType<typeof userEvent.setup>, label: string, option: string) {
  await user.click(await screen.findByRole('combobox', { name: label }));
  await user.click(await screen.findByRole('option', { name: option }));
}

describe('sending a notification to a mini app', () => {
  it('offers a mini app only for activity one can receive, and sends its id', async () => {
    const user = userEvent.setup();
    const create = renderWithMiniApp();
    await screen.findByText('No notifications set up.');

    await choose(user, 'Account activity', 'Label added');
    await user.click(screen.getByRole('combobox', { name: 'Send to' }));
    expect(await screen.findByRole('option', { name: 'Room' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'A mini app' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');

    await choose(user, 'Account activity', 'New email');
    await choose(user, 'Send to', 'A mini app');
    expect(screen.queryByRole('combobox', { name: 'Agent' })).not.toBeInTheDocument();
    await choose(user, 'Mini app', 'Mail Lookout');
    await user.type(screen.getByRole('textbox', { name: 'Folder' }), 'inbox');
    await user.click(screen.getByRole('button', { name: 'Set up notification' }));

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        'connection-a',
        expect.objectContaining({
          definitionId: 'definition-new',
          extensionId: 'mail-lookout',
          agentId: 'agent-dorkbot',
          destination: { kind: 'agent', id: 'agent-dorkbot' },
          filter: { folder: 'inbox' },
        })
      )
    );
  });
});

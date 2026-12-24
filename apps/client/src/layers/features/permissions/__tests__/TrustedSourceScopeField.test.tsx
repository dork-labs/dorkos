/**
 * @vitest-environment jsdom
 */
/**
 * Narrowing a trusted account to one place (spec `fewer-asks` §7.2): offered only for a Linear,
 * GitHub or Slack account; each says who else can write there; a Linear team is picked from the
 * teams an agent with access can see, and the add sends that team as the entry's scope.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ConnectorConnectionDetail } from '@dorkos/shared/connector-resource-schemas';
import { createMockTransport, MOCK_ALLOWANCE_TEAMS } from '@dorkos/test-utils';
import { TransportProvider } from '@/layers/shared/model';
import { TooltipProvider } from '@/layers/shared/ui';
import { TrustedSourcesSection } from '../ui/TrustedSourcesSection';

Element.prototype.hasPointerCapture = () => false;
Element.prototype.setPointerCapture = () => {};
Element.prototype.releasePointerCapture = () => {};
Element.prototype.scrollIntoView = () => {};

afterEach(() => cleanup());

const ACCOUNTS = [
  { connectionId: 'c-linear', toolkit: 'linear', label: 'Linear' },
  { connectionId: 'c-github', toolkit: 'github', label: 'GitHub' },
  { connectionId: 'c-slack', toolkit: 'slack', label: 'Slack' },
  { connectionId: 'c-mail', toolkit: 'gmail', label: 'Mail' },
].map((account) => ({ ...account, lifecycle: 'connected', identityHint: null }));

function renderForm() {
  const transport = createMockTransport();
  vi.mocked(transport.listTrustedSources).mockResolvedValue({
    trustedSources: [],
    nextCursor: null,
  });
  vi.mocked(transport.getConnectorConnections).mockResolvedValue({
    connections: ACCOUNTS,
  } as never);
  vi.mocked(transport.getConnectorConnection).mockResolvedValue({
    connection: {
      connectionId: 'c-linear',
      toolkit: 'linear',
      everyAgent: null,
      readiness: { reason: null },
    },
    agents: [{ agentId: 'pip', displayName: 'Pip' }],
  } as unknown as ConnectorConnectionDetail);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        <TooltipProvider>
          <TrustedSourcesSection />
        </TooltipProvider>
      </TransportProvider>
    </QueryClientProvider>
  );
  return transport;
}

/** Pick the connected-account kind, then one account by its label. */
async function pickAccount(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(await screen.findByRole('radio', { name: 'Connected account' }));
  await user.click(await screen.findByRole('combobox', { name: 'Account' }));
  await user.click(await screen.findByRole('option', { name: label }));
}

describe('narrowing a trusted account', () => {
  it('is offered only for Linear, GitHub and Slack, each saying who else can write there', async () => {
    const user = userEvent.setup();
    renderForm();
    await pickAccount(user, 'Mail');
    expect(screen.queryByTestId('trusted-source-scope')).not.toBeInTheDocument();

    await pickAccount(user, 'GitHub');
    const repo = screen.getByTestId('trusted-source-scope');
    expect(repo).toHaveTextContent('Outside collaborators can push to a repo too.');
    expect(repo).toHaveTextContent('Issues, pull requests and comments still ask first.');

    await pickAccount(user, 'Slack');
    expect(screen.getByTestId('trusted-source-scope')).toHaveTextContent(
      'Slack Connect and external members can post in a channel too.'
    );

    await pickAccount(user, 'Linear');
    expect(await screen.findByTestId('trusted-source-scope')).toHaveTextContent(
      'Guests and intake apps can write in a team too.'
    );
  });

  it('sends the Linear team picked from the teams an agent with access can see', async () => {
    const user = userEvent.setup();
    const transport = renderForm();
    await pickAccount(user, 'Linear');
    await user.click(await screen.findByRole('combobox', { name: 'Team (optional)' }));
    await user.click(await screen.findByRole('option', { name: 'Borealis (BOR)' }));
    expect(transport.listConnectorAllowanceTeams).toHaveBeenCalledWith('c-linear', 'pip');
    await user.click(screen.getByRole('button', { name: 'Trust source' }));
    await waitFor(() =>
      expect(transport.addTrustedSource).toHaveBeenCalledWith({
        entry: {
          kind: 'connection',
          connectionId: 'c-linear',
          toolkit: 'linear',
          scope: { kind: 'team', value: MOCK_ALLOWANCE_TEAMS[1]!.id, label: 'Borealis' },
        },
        surface: 'settings',
      })
    );
  });

  it('checks a typed repo before sending it, as the reads compare it', async () => {
    const user = userEvent.setup();
    const transport = renderForm();
    await pickAccount(user, 'GitHub');
    await user.type(screen.getByLabelText('Repo (optional)'), 'not a repo');
    await user.click(screen.getByRole('button', { name: 'Trust source' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a repo like owner/name.');
    expect(transport.addTrustedSource).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText('Repo (optional)'));
    await user.type(screen.getByLabelText('Repo (optional)'), 'Acme/Garden');
    await user.click(screen.getByRole('button', { name: 'Trust source' }));
    await waitFor(() =>
      expect(transport.addTrustedSource).toHaveBeenCalledWith({
        entry: {
          kind: 'connection',
          connectionId: 'c-github',
          toolkit: 'github',
          scope: { kind: 'repo', value: 'acme/garden' },
        },
        surface: 'settings',
      })
    );
  });
});

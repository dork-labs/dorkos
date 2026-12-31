/**
 * @vitest-environment jsdom
 */
/**
 * Narrowing a trusted account to one place (spec `fewer-asks` §7.2): offered only for a Linear,
 * GitHub or Slack account; each says who else can write there; a Linear team is picked from the
 * teams an agent with access can see, and the add sends that team as the entry's scope.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ConnectorConnectionDetail } from '@dorkos/shared/connector-resource-schemas';
import type { TrustedSource } from '@dorkos/shared/permissions';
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

function renderForm(trustedSources: TrustedSource[] = [], accountId?: string) {
  const transport = createMockTransport();
  vi.mocked(transport.listTrustedSources).mockResolvedValue({
    trustedSources,
    trustEnded: [],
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
          <TrustedSourcesSection accountId={accountId} />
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
      'Guests and people from other companies (Slack Connect) can post in a channel too.'
    );

    await pickAccount(user, 'Linear');
    expect(await screen.findByTestId('trusted-source-scope')).toHaveTextContent(
      'Guests and apps that file issues, like support tools, can write in a team too.'
    );
  });

  it('sends the Linear team picked from the teams an agent with access can see', async () => {
    const user = userEvent.setup();
    const transport = renderForm();
    await pickAccount(user, 'Linear');
    await user.click(await screen.findByRole('combobox', { name: 'Team (optional)' }));
    await user.click(await screen.findByRole('option', { name: 'Borealis BOR' }));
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

  it('opened for one account, trusts nothing until the person picks a team or all of it', async () => {
    const user = userEvent.setup();
    const transport = renderForm([], 'c-linear');
    const picker = await screen.findByRole('combobox', { name: 'Team (optional)' });
    expect(picker).toHaveTextContent('Pick a team or the whole account');
    const add = screen.getByRole('button', { name: 'Trust source' });
    expect(add).toBeDisabled();
    // Changing the account and coming back picks nothing either.
    await pickAccount(user, 'GitHub');
    expect(add).toBeEnabled();
    await pickAccount(user, 'Linear');
    expect(add).toBeDisabled();
    await user.click(await screen.findByRole('combobox', { name: 'Team (optional)' }));
    await user.click(await screen.findByRole('option', { name: 'Whole account' }));
    await user.click(add);
    await waitFor(() =>
      expect(transport.addTrustedSource).toHaveBeenCalledWith({
        entry: { kind: 'connection', connectionId: 'c-linear', toolkit: 'linear' },
        surface: 'settings',
      })
    );
  });

  it('opened for one account whose teams can’t be read, still offers all of it', async () => {
    const user = userEvent.setup();
    const transport = renderForm([], 'c-linear');
    vi.mocked(transport.listConnectorAllowanceTeams).mockRejectedValue(new Error('down'));
    expect(await screen.findByText('Couldn’t load teams.')).toBeInTheDocument();
    const add = screen.getByRole('button', { name: 'Trust source' });
    expect(add).toBeDisabled();
    await user.click(screen.getByRole('combobox', { name: 'Team (optional)' }));
    await user.click(await screen.findByRole('option', { name: 'Whole account' }));
    expect(add).toBeEnabled();
  });

  it('checks a typed repo under its field, and takes a pasted link', async () => {
    const user = userEvent.setup();
    const transport = renderForm();
    await pickAccount(user, 'GitHub');
    const repo = screen.getByLabelText('Repo (optional)');
    await user.type(repo, 'not a repo');
    await user.click(screen.getByRole('button', { name: 'Trust source' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Enter a repo like owner/name, or paste its link.');
    expect(repo).toHaveAttribute('aria-invalid', 'true');
    expect(repo.getAttribute('aria-describedby')).toContain(alert.id);
    expect(transport.addTrustedSource).not.toHaveBeenCalled();

    await user.clear(repo);
    await user.click(repo);
    await user.paste('https://github.com/Acme/Garden.git');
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

  it('takes a pasted Slack channel link as its ID', async () => {
    const user = userEvent.setup();
    const transport = renderForm();
    await pickAccount(user, 'Slack');
    expect(screen.getByTestId('trusted-source-scope')).toHaveTextContent(
      'In Slack, open the channel’s details. The ID is at the bottom.'
    );
    await user.click(screen.getByLabelText('Channel ID (optional)'));
    await user.paste('https://acme.slack.com/archives/C0123ABCDE');
    await user.click(screen.getByRole('button', { name: 'Trust source' }));
    await waitFor(() =>
      expect(transport.addTrustedSource).toHaveBeenCalledWith(
        expect.objectContaining({
          entry: expect.objectContaining({ scope: { kind: 'channel', value: 'C0123ABCDE' } }),
        })
      )
    );
  });

  it('says why there is no team list: no reader, a failed read, or no teams', async () => {
    const user = userEvent.setup();
    const transport = renderForm();
    vi.mocked(transport.getConnectorConnection).mockResolvedValueOnce({
      connection: {
        connectionId: 'c-linear',
        toolkit: 'linear',
        everyAgent: null,
        readiness: { reason: null },
      },
      agents: [],
    } as unknown as ConnectorConnectionDetail);
    await pickAccount(user, 'Linear');
    const field = await screen.findByTestId('trusted-source-scope');
    expect(
      await within(field).findByText(
        'No agent can see this account’s teams, so trust the whole account.'
      )
    ).toBeInTheDocument();
    // With no control, the label names nothing.
    expect(within(field).getByText('Team (optional)')).not.toHaveAttribute('for');

    vi.mocked(transport.listConnectorAllowanceTeams).mockRejectedValueOnce(new Error('down'));
    await pickAccount(user, 'GitHub');
    await pickAccount(user, 'Linear');
    expect(await screen.findByText('Couldn’t load teams.')).toBeInTheDocument();
    vi.mocked(transport.listConnectorAllowanceTeams).mockResolvedValueOnce({
      connectionId: 'c-linear',
      agentId: 'pip',
      available: true,
      teams: [],
      nextCursor: null,
    });
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('This account has no teams.')).toBeInTheDocument();
  });

  it('lists a narrowed account with who else can write in that one place', async () => {
    renderForm([
      {
        id: 'ts_gggggggggg',
        kind: 'connection',
        connectionId: 'c-github',
        toolkit: 'github',
        scope: { kind: 'repo', value: 'acme/garden' },
        addedAt: '2026-12-04T00:00:00.000Z',
      },
    ]);
    const row = await screen.findByTestId('trusted-source-ts_gggggggggg');
    expect(row).toHaveTextContent('GitHub · acme/garden');
    expect(row).toHaveTextContent('Outside collaborators can push to a repo too.');
    expect(row).toHaveTextContent('Issues, pull requests and comments still ask first.');
    expect(row).not.toHaveTextContent('Shared teams and channels');
  });
});

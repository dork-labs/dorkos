/**
 * Letting the agents a person made change Linear's issues without asking: the switch on the
 * account's page, held until DorkOS has checked the account, and the card under Needs you that
 * offers it once. Turning it on always shows what to check in Linear first.
 *
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ConnectorTeamWritesState } from '@dorkos/shared/connector-exclusion-schemas';
import type { ConnectorConnectionSummary } from '@dorkos/shared/connector-resource-schemas';
import { STEP_UP_REQUIRED_CODE } from '@dorkos/shared/step-up';
import type { Transport } from '@dorkos/shared/transport';
import { createMockTransport, teamWritesState, writesBackState } from '@dorkos/test-utils';
import { TransportProvider } from '@/layers/shared/model';
import { NeedsYou } from '../ui/NeedsYou';
import { accountOnOneLine } from '../lib/app-list';
import { TEAM_WRITES_ALLOWS } from '../ui/writes-back/TeamWritesAsk';
import { TEAM_WRITES_LABEL } from '../ui/writes-back/TeamWritesSwitch';
import { WritesBackBlock } from '../ui/writes-back/WritesBackBlock';

Element.prototype.hasPointerCapture = () => false;
Element.prototype.setPointerCapture = () => {};
Element.prototype.releasePointerCapture = () => {};

afterEach(cleanup);

const YES = 'None of these, turn on';
const TO_CHECK = [
  'Two-way GitHub issue sync',
  'Issue details Linear posts on pull requests in public repos',
  'Slack channels people outside your team can read',
  'Linear Asks or email replies',
];

/** What it costs, on the card and in the dialog: still so after it is turned off. */
const COSTS = [
  'Once on, reading a connected Linear account counts as outside text, even a trusted one.',
  'That can’t be undone, even by turning it off.',
  'It also means agents may ask you more often about other things.',
];

/** The account's page, for an account called Acme. */
const BLOCK = (
  <WritesBackBlock
    connectionId="c-1"
    appName="Linear"
    accountLabel="Acme"
    accountName="Acme · pat@acme.example"
  />
);

function renderWith(ui: ReactNode, overrides: Partial<Transport>) {
  const transport = createMockTransport(overrides);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>{ui}</TransportProvider>
    </QueryClientProvider>
  );
  return transport;
}

/** The account's page, with the switch as the server has it. */
function renderSwitch(
  state: Partial<ConnectorTeamWritesState>,
  overrides: Partial<Transport> = {}
) {
  const read = writesBackState('c-1', { teamWrites: teamWritesState('c-1', state) });
  return renderWith(BLOCK, {
    getConnectorWritesBack: vi.fn().mockResolvedValue(read),
    ...overrides,
  });
}

const teamSwitch = (name = TEAM_WRITES_LABEL) => screen.findByRole('switch', { name });

describe('the switch on the account’s page', () => {
  it('asks what to check in Linear before turning on, starting on Not now', async () => {
    const transport = renderSwitch({});
    await userEvent.click(await teamSwitch());

    const dialog = await screen.findByRole('alertdialog');
    for (const way of TO_CHECK) expect(within(dialog).getByText(way)).toBeInTheDocument();
    expect(within(dialog).getByText('Acme · pat@acme.example')).toBeInTheDocument();
    for (const cost of COSTS) expect(within(dialog).getByText(cost)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Not now' })).toHaveFocus();
    expect(transport.setConnectorTeamWrites).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole('button', { name: YES }));
    expect(transport.setConnectorTeamWrites).toHaveBeenCalledWith('c-1', true);
    // The narrower switch is its own choice, and stays as it was.
    expect(transport.setConnectorWritesBack).not.toHaveBeenCalled();
  });

  it('turns off at once, even for an account DorkOS can no longer vouch for', async () => {
    const transport = renderSwitch({ teamWritesUnasked: true, ready: false });
    await userEvent.click(await teamSwitch());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(transport.setConnectorTeamWrites).toHaveBeenCalledWith('c-1', false);
  });

  const check = {
    linkedIssues: 3,
    linkedIssuesNeeded: 20,
    cleanTeams: 1,
    teams: 2,
    unanswered: 1,
    waitingFor: 'answers' as const,
    synced: 0,
    syncedWith: [],
  };
  const noReader = { ...check, waitingFor: 'agent-with-read' as const };
  const notUsed = { ...check, waitingFor: 'agent-use' as const };
  it.each<[string, Partial<ConnectorTeamWritesState>]>([
    ['DorkOS is still checking this account.', { check }],
    ['To check this account, DorkOS needs an agent with Read access.', { check: noReader }],
    ['DorkOS checks this account as agents use it.', { check: notUsed }],
    ['DorkOS couldn’t check this account.', { checkUnreadable: true }],
    [
      'Issues here sync to another app, so this stays off.',
      { check: { ...check, synced: 1, syncedWith: ['jira'] } },
    ],
  ])('can’t be turned on yet, and says why: %s', async (said, held) => {
    renderSwitch({ ready: false, ...held });
    expect(await teamSwitch()).toBeDisabled();
    expect(screen.getByText(said)).toBeInTheDocument();
  });

  // Agents ask in each of these, so "They can create and edit…" would be untrue.
  it.each<[string, Partial<ConnectorTeamWritesState>]>([
    ['DorkOS is still checking this account, so agents still ask.', { ready: false, check }],
    [
      'Agents still ask. To check this account, DorkOS needs an agent with Read access.',
      { ready: false, check: noReader },
    ],
    [
      'Agents still ask. DorkOS checks this account as they use it.',
      { ready: false, check: notUsed },
    ],
    [
      'DorkOS couldn’t check this account, so agents still ask.',
      { ready: false, checkUnreadable: true },
    ],
    [
      'Issues here sync to another app, so agents still ask.',
      { ready: false, check: { ...check, synced: 1, syncedWith: ['jira'] } },
    ],
  ])('says so when it is on but agents still ask, and can be turned off: %s', async (said, why) => {
    renderSwitch({ teamWritesUnasked: true, ...why });
    expect(await teamSwitch()).toBeEnabled();
    expect(screen.getByText(said)).toBeInTheDocument();
    expect(screen.queryByText(TEAM_WRITES_ALLOWS)).not.toBeInTheDocument();
  });

  it('tries the check again when asked', async () => {
    const transport = renderSwitch({ ready: false, checkUnreadable: true });
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(transport.getConnectorWritesBack).toHaveBeenCalledTimes(2));
  });

  it('is named after its account when there is more than one', async () => {
    renderSwitch({ severalAccounts: true });
    expect(await teamSwitch(`${TEAM_WRITES_LABEL} in Acme`)).toBeEnabled();
  });

  it('is left out when an older server doesn’t send it', async () => {
    renderWith(BLOCK, {});
    expect(await screen.findAllByRole('switch')).toHaveLength(1);
  });
});

describe('the account a yes names', () => {
  it.each([
    ['Work', 'pat@acme.example', 'Work · pat@acme.example'],
    ['Work', null, 'Work'],
    // Nobody named it, so its label is the app's id.
    ['linear', 'pat@acme.example', 'pat@acme.example'],
    ['linear', null, 'Your Linear account'],
  ])('called %s, at %s, reads "%s"', (label, identityHint, said) => {
    const connection = { toolkit: 'linear', label, identityHint };
    expect(accountOnOneLine(connection as unknown as ConnectorConnectionSummary)).toBe(said);
  });
});

describe('the card under Needs you', () => {
  const account = () =>
    ({
      connectionId: 'c-1',
      toolkit: 'linear',
      label: 'Acme',
      teamWritesOffer: { linkedIssues: 20, teams: 2 },
    }) as unknown as ConnectorConnectionSummary;

  /** The strip, over a server that drops the offer once it is answered. */
  function renderOffer(overrides: Partial<Transport> = {}) {
    let connection = account();
    const drop = () => {
      const { teamWritesOffer: _answered, ...rest } = connection;
      connection = rest as ConnectorConnectionSummary;
      return Promise.resolve({ connectionId: 'c-1', changed: true } as never);
    };
    return renderWith(
      <NeedsYou services={new Map()} onOpenRequest={vi.fn()} onOpenReview={vi.fn()} />,
      {
        getConnectorAgentRequests: vi.fn().mockResolvedValue([]),
        getConnectorManagementReviews: vi.fn().mockResolvedValue([]),
        getConnectorConnections: vi.fn(async () => ({ connections: [connection] })),
        setConnectorTeamWrites: vi.fn(drop),
        dismissConnectorTeamWritesOffer: vi.fn(drop),
        ...overrides,
      }
    );
  }
  const offer = () => screen.findByTestId('needs-you-team-writes-c-1');

  it('shows everything to check, and turns it on with one press', async () => {
    const transport = renderOffer();
    const card = await offer();
    for (const way of TO_CHECK) expect(within(card).getByText(way)).toBeInTheDocument();
    // DorkOS can't tell whose workspace it is, so the card says which account the yes is for.
    expect(within(card).getByText('Acme')).toBeInTheDocument();
    for (const cost of COSTS) expect(within(card).getByText(cost)).toBeInTheDocument();
    // It comes by itself, so it never takes the keyboard to its yes.
    expect(card).not.toContainElement(document.activeElement as HTMLElement);

    await userEvent.click(within(card).getByRole('button', { name: YES }));
    expect(transport.setConnectorTeamWrites).toHaveBeenCalledWith('c-1', true);
    const said = await screen.findByRole('status');
    expect(said).toHaveTextContent(
      'Agents you made can now update Linear. Change this in Connections.'
    );
    expect(said).toHaveFocus();
  });

  it('is put away by Not now, which turns nothing on', async () => {
    const transport = renderOffer();
    await userEvent.click(within(await offer()).getByRole('button', { name: 'Not now' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'You can turn this on later in Connections.'
    );
    expect(transport.dismissConnectorTeamWritesOffer).toHaveBeenCalledWith('c-1');
    expect(transport.setConnectorTeamWrites).not.toHaveBeenCalled();
  });

  it('stays, calmly, when "Confirm it’s you" is not confirmed', async () => {
    renderOffer({
      setConnectorTeamWrites: vi
        .fn()
        .mockRejectedValue(Object.assign(new Error('held'), { code: STEP_UP_REQUIRED_CODE })),
    });
    const card = await offer();
    await userEvent.click(within(card).getByRole('button', { name: YES }));
    expect(await within(card).findByRole('status')).toHaveTextContent(
      'Not confirmed. Nothing changed.'
    );
    expect(within(card).getByRole('button', { name: YES })).toBeEnabled();
  });
});

/**
 * @vitest-environment jsdom
 *
 * The rules under one Claude account's row in Settings → Runtimes, and the
 * "Move agents here automatically" switch (Re-seat P0): on by default, off for
 * an account a person kept agents off, and absent for Main with no row.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { TransportProvider } from '@/layers/shared/model';
import { AccountRowRules, type AccountRule } from '../sections/AccountRowRules';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderRules(rule: AccountRule) {
  const transport = createMockTransport();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>
        <AccountRowRules name="Work" rule={rule} disabled={false} />
      </TransportProvider>
    </QueryClientProvider>
  );
  return transport;
}

const SWITCH = { name: 'Move agents here automatically' };

describe('AccountRowRules — automatic moves', () => {
  // Purpose: the default reads on, and turning it off keeps agents off the account.
  it('shows the switch on, and turning it off sends noAutoMove: true', async () => {
    const transport = renderRules({ accountId: 'work', onlyProjects: null, noAutoMove: false });
    const toggle = screen.getByRole('switch', SWITCH);
    expect(toggle).toBeChecked();
    expect(toggle).toHaveAccessibleName(SWITCH.name);
    expect(toggle).toHaveAccessibleDescription(
      'When an agent runs out in a room, it can continue here.'
    );
    expect(
      screen.getByText('When an agent runs out in a room, it can continue here.')
    ).toBeInTheDocument();

    await userEvent.click(toggle);

    await waitFor(() => expect(transport.setAccountNoAutoMove).toHaveBeenCalledWith('work', true));
  });

  // Purpose: an account a person kept agents off reads off, and turning it on lets them back.
  it('shows the switch off for a kept-off account, and turning it on sends false', async () => {
    const transport = renderRules({ accountId: 'work', onlyProjects: null, noAutoMove: true });
    const toggle = screen.getByRole('switch', SWITCH);
    expect(toggle).not.toBeChecked();

    await userEvent.click(toggle);

    await waitFor(() => expect(transport.setAccountNoAutoMove).toHaveBeenCalledWith('work', false));
  });

  // Purpose: Main with no registry row cannot carry the flag, so it has no switch.
  it('draws no switch for an account with no registry row', () => {
    renderRules({ accountId: 'default', onlyProjects: null });
    expect(screen.queryByRole('switch', SWITCH)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Limit to projects…' })).toBeInTheDocument();
  });

  // Purpose: a refused write shows the server's sentence.
  it("shows the server's sentence when the change is refused", async () => {
    const transport = renderRules({ accountId: 'work', onlyProjects: null, noAutoMove: false });
    vi.mocked(transport.setAccountNoAutoMove).mockRejectedValueOnce(
      new Error('Only a person can choose whether agents move here automatically.')
    );

    await userEvent.click(screen.getByRole('switch', SWITCH));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Only a person can choose whether agents move here automatically.'
    );
  });
});

const PICK_SWITCH = { name: 'Agents may pick this account' };

describe('AccountRowRules — agents may pick this account (DOR-5033)', () => {
  // Purpose: the default reads off, and turning it on lets agents name the account.
  it('shows the switch off, and turning it on sends agentsMayPick: true', async () => {
    const transport = renderRules({
      accountId: 'work',
      onlyProjects: null,
      noAutoMove: false,
      agentsMayPick: false,
    });
    const toggle = screen.getByRole('switch', PICK_SWITCH);
    expect(toggle).not.toBeChecked();
    expect(screen.getByText('Used when Flow is off or still loading.')).toBeInTheDocument();

    await userEvent.click(toggle);

    await waitFor(() =>
      expect(transport.setAccountAgentsMayPick).toHaveBeenCalledWith('work', true)
    );
  });

  // Purpose: an account a person let agents pick reads on, and turning it off takes it back.
  it('shows the switch on for an account agents may pick, and turning it off sends false', async () => {
    const transport = renderRules({
      accountId: 'work',
      onlyProjects: null,
      noAutoMove: false,
      agentsMayPick: true,
    });
    const toggle = screen.getByRole('switch', PICK_SWITCH);
    expect(toggle).toBeChecked();

    await userEvent.click(toggle);

    await waitFor(() =>
      expect(transport.setAccountAgentsMayPick).toHaveBeenCalledWith('work', false)
    );
  });

  // Purpose: on the row Main aliases, core always refuses agents, so the switch
  // reads off, cannot be turned on, and says why.
  it("shows the switch off and disabled on Main's own row, with the reason", async () => {
    const transport = renderRules({
      accountId: 'work',
      onlyProjects: null,
      noAutoMove: false,
      agentsMayPick: true,
      isMain: true,
    });
    const toggle = screen.getByRole('switch', PICK_SWITCH);
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeDisabled();
    expect(screen.getByText('Agents never pick the main sign-in.')).toBeInTheDocument();
    expect(screen.queryByText('Used when Flow is off or still loading.')).not.toBeInTheDocument();

    await userEvent.click(toggle);
    // The label is the row's tap area on a phone, so it must do nothing too.
    await userEvent.click(screen.getByText(PICK_SWITCH.name), { pointerEventsCheck: 0 });
    expect(transport.setAccountAgentsMayPick).not.toHaveBeenCalled();
  });

  // Purpose: Main with no registry row is never picked by an agent, so it has no switch.
  it('draws no switch for an account with no registry row', () => {
    renderRules({ accountId: 'default', onlyProjects: null });
    expect(screen.queryByRole('switch', PICK_SWITCH)).not.toBeInTheDocument();
  });
});

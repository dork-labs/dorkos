/**
 * @vitest-environment jsdom
 */
/**
 * An app's own switch: what it shows for the rows it covers, what a pick saves, and the step
 * before Allow. Spend money stays out of it.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, cleanup, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import '@testing-library/jest-dom/vitest';
import type { AppRowEntry, AppRows, PermissionHistoryEntry } from '@dorkos/shared/permissions';

import { FULL_ASKS_LESS } from '../lib/app-rows-view';
import { openRow, renderList } from './permission-list-fixtures';

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

type Shows = AppRowEntry['shows'];

/** Notes with one saved choice per kind, and Every app following the preset. */
function notes(choices: Partial<Record<AppRowEntry['kind'], Shows>>): AppRows {
  const row = (account: string, kind: AppRowEntry['kind'], shows?: Shows): AppRowEntry => ({
    id: `app_${account}.${kind}`,
    kind,
    own: shows ?? null,
    shows: shows ?? 'allowed',
    from: shows ? 'everyone' : 'preset',
    ...(shows ? {} : { level: 'below-full-asks' }),
    differs: [],
  });
  const kinds = ['read', 'change', 'send', 'delete', 'spend'] as const;
  return {
    every: kinds.map((kind) => row('every', kind)),
    accounts: [
      {
        connectionId: 'notes',
        app: 'Notes',
        account: 'Notes',
        rows: kinds.map((kind) => row('notes', kind, choices[kind])),
      },
    ],
    waits: true,
    networkOpen: false,
  };
}

const app = () => screen.findByTestId('permission-row-app-notes');
const appSwitch = async () => within(await app()).getByRole('radiogroup', { name: 'Notes' });
const ALL_BLOCKED = {
  'app_notes.read': 'blocked',
  'app_notes.change': 'blocked',
  'app_notes.send': 'blocked',
  'app_notes.delete': 'blocked',
};

describe('an app’s own switch', () => {
  it('shows a choice only while its rows share one, whatever Spend money says', async () => {
    const same = { read: 'ask', change: 'ask', send: 'ask', delete: 'ask', spend: 'blocked' };
    renderList({ apps: notes(same as Record<string, Shows>) });
    expect(within(await appSwitch()).getByRole('radio', { name: 'Ask' })).toBeChecked();
    cleanup();
    renderList({ apps: notes({ read: 'ask' }) });
    for (const radio of within(await appSwitch()).getAllByRole('radio')) {
      expect(radio).not.toBeChecked();
    }
    expect(within(await app()).getByText('Mixed')).toBeInTheDocument();
    expect(
      within(await app()).getByText('1 row set. The rest follow Every app.')
    ).toBeInTheDocument();
  });

  it('saves Block on every row it covers at once, with one Undo for exactly that change', async () => {
    const transport = renderList({ apps: notes({}) });
    const change = (id: string, after: string) => ({
      target: { kind: 'default' },
      key: { kind: 'action', action: id, area: 'connections' },
      before: null,
      after,
    });
    const line = (id: string, changes: unknown[]) =>
      ({ id, undoable: true, undone: false, metadata: { changes } }) as PermissionHistoryEntry;
    vi.mocked(transport.getPermissionHistory).mockResolvedValue({
      entries: [
        line('someone-else', [change('app_every.read', 'blocked')]),
        line(
          'mine',
          Object.entries(ALL_BLOCKED).map(([id, state]) => change(id, state))
        ),
      ],
      nextCursor: null,
    });
    await userEvent.click(within(await appSwitch()).getByRole('radio', { name: 'Block' }));
    await waitFor(() =>
      expect(transport.patchPermissionDefaults).toHaveBeenCalledWith({
        actions: ALL_BLOCKED,
        surface: 'settings',
      })
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const [words, options] = vi.mocked(toast.success).mock.calls[0]!;
    expect(words).toBe('4 actions are Blocked now.');
    (options!.action as unknown as { onClick: () => void }).onClick();
    await waitFor(() => expect(transport.undoPermissionChange).toHaveBeenCalledWith('mine', {}));
  });

  it('lists what Allow changes first, and saves only that', async () => {
    const transport = renderList({
      apps: notes({ read: 'allowed', change: 'allowed', send: 'ask', delete: 'blocked' }),
    });
    await userEvent.click(within(await appSwitch()).getByRole('radio', { name: 'Allow' }));
    const step = await screen.findByRole('dialog', { name: 'Allow 2 actions?' });
    expect(transport.patchPermissionDefaults).not.toHaveBeenCalled();
    expect(
      within(step)
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual(['Send or shareAsk to Allowed', 'DeleteBlocked to Allowed']);
    expect(within(step).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await userEvent.click(within(step).getByRole('button', { name: 'Allow 2 actions' }));
    await waitFor(() =>
      expect(transport.patchPermissionDefaults).toHaveBeenCalledWith({
        actions: { 'app_notes.send': 'allowed', 'app_notes.delete': 'allowed' },
        surface: 'settings',
      })
    );
  });

  it('says while closed that Full autonomy asks less, when a row on Ask does', async () => {
    const apps = notes({ read: 'ask', change: 'ask', send: 'ask', delete: 'ask' });
    renderList({ apps });
    expect(within(await app()).queryByText(FULL_ASKS_LESS)).not.toBeInTheDocument();
    cleanup();
    const [account] = apps.accounts;
    const rows = account!.rows.map((row) =>
      row.kind === 'read' ? { ...row, own: null, level: 'full-runs' as const } : row
    );
    renderList({ apps: { ...apps, accounts: [{ ...account!, rows }] } });
    expect(within(await app()).getByText(FULL_ASKS_LESS)).toBeInTheDocument();
    const row = await openRow('app-notes', /^Notes/);
    expect(within(row).queryByText(FULL_ASKS_LESS)).not.toBeInTheDocument();
  });

  it('offers Allow for lower levels while closed, and leaves it to the rows once open', async () => {
    renderList({ apps: notes({}) });
    const link = { name: 'Allow for them too: Notes' };
    await userEvent.click(within(await app()).getByRole('button', link));
    const step = await screen.findByRole('dialog', { name: 'Allow 4 actions?' });
    expect(within(step).getAllByText('Asks below Full autonomy to Allowed')).toHaveLength(4);
    expect(
      within(step).queryByText('This includes apps you connect later.')
    ).not.toBeInTheDocument();
    await userEvent.click(within(step).getByRole('button', { name: 'Cancel' }));
    const row = await openRow('app-notes', /^Notes/);
    expect(within(row).queryByRole('button', link)).not.toBeInTheDocument();
  });
});

it('says that Allow on Every app covers apps connected later', async () => {
  renderList({ apps: notes({}) });
  await userEvent.click(
    await screen.findByRole('button', { name: 'Allow for them too: Every app' })
  );
  const step = await screen.findByRole('dialog', { name: 'Allow 4 actions?' });
  expect(within(step).getByText('This includes apps you connect later.')).toBeInTheDocument();
});

describe('Spend money without a monthly limit', () => {
  it('shows Ask, and says so when its own choice is Allowed', async () => {
    const transport = renderList({ apps: notes({ spend: 'allowed' }) });
    vi.mocked(transport.getConnectorSpending).mockResolvedValue({ limitMicro: null } as Awaited<
      ReturnType<typeof transport.getConnectorSpending>
    >);
    const row = await openRow('app-notes', /^Notes/);
    expect(
      await within(row).findByText('Asks until you set a limit. Its own choice is Allowed.')
    ).toBeInTheDocument();
    const spend = within(row).getByRole('radiogroup', { name: 'Notes: Spend money' });
    expect(within(spend).getByRole('radio', { name: 'Ask' })).toBeChecked();
    expect(within(row).getByRole('button', { name: 'Set a limit' })).toBeInTheDocument();
  });
});

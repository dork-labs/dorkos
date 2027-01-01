/**
 * @vitest-environment jsdom
 */
/**
 * The Connected apps group: what each row says with nothing saved and once set, what a pick writes,
 * and what folds.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { screen, cleanup, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import type { AppRowEntry, AppRows } from '@dorkos/shared/permissions';

import { openRow, renderList } from './permission-list-fixtures';

afterEach(() => cleanup());

const row = (id: string, extra: Partial<AppRowEntry> = {}): AppRowEntry => ({
  id,
  kind: id.split('.')[1] as AppRowEntry['kind'],
  own: null,
  shows: 'allowed',
  from: 'preset',
  level: 'below-full-asks',
  differs: [],
  ...extra,
});

const KINDS = ['read', 'change', 'send', 'delete'];

/** Every app and one account per name, with nothing saved unless told otherwise. */
function apps(names: string[], extra: Partial<AppRows> = {}): AppRows {
  return {
    every: KINDS.map((kind) => row(`app_every.${kind}`)),
    accounts: names.map((name) => ({
      connectionId: name.toLowerCase(),
      app: name,
      account: 'Home',
      rows: KINDS.map((kind) => row(`app_${name.toLowerCase()}.${kind}`)),
    })),
    waits: true,
    networkOpen: false,
    ...extra,
  };
}

const group = () => screen.findByRole('region', { name: 'Connected apps' });

describe('the Connected apps group', () => {
  it('says which chats still ask on a row nobody set, and saves Allow for them', async () => {
    const transport = renderList({ apps: apps(['Notes']) });
    const app = await openRow('app-notes', /^Notes \(Home\)/);
    expect(within(app).getAllByText('Chats below Full autonomy still ask.')).toHaveLength(4);
    await userEvent.click(
      within(app).getByRole('button', { name: 'Allow for them too: Notes (Home): Send or share' })
    );
    await waitFor(() =>
      expect(transport.patchPermissionDefaults).toHaveBeenCalledWith(
        expect.objectContaining({ actions: { 'app_notes.send': 'allowed' } })
      )
    );
  });

  it('says what can still ask on an Allowed row, and offers Reset', async () => {
    const set = apps(['Notes'], { networkOpen: true });
    set.accounts[0]!.rows = [
      row('app_notes.change', { own: 'allowed', from: 'everyone', level: undefined }),
      row('app_notes.delete', { own: 'allowed', from: 'everyone', level: undefined }),
    ];
    const transport = renderList({ apps: set });
    const app = await openRow('app-notes', /Notes/);
    expect(within(app).getAllByText(/^Runs without asking you first/)).toHaveLength(2);
    expect(within(app).getAllByText(/devices on your network are let in/)).toHaveLength(1);
    await userEvent.click(within(app).getByRole('button', { name: /^Reset .*Delete/ }));
    await waitFor(() =>
      expect(transport.patchPermissionDefaults).toHaveBeenCalledWith(
        expect.objectContaining({ actions: { 'app_notes.delete': null } })
      )
    );
  });

  it('names an agent whose own Every app choice beats the row', async () => {
    const set = apps(['Notes']);
    set.accounts[0]!.rows = [
      row('app_notes.send', {
        own: 'blocked',
        shows: 'blocked',
        from: 'everyone',
        level: undefined,
        differs: [
          { agentId: 'ana', agentName: 'Ana', state: 'allowed', entryId: 'app_every.send' },
        ],
      }),
    ];
    const transport = renderList({ apps: set });
    const app = await openRow('app-notes', /Notes/);
    await userEvent.click(within(app).getByRole('button', { name: '1 agent differs' }));
    expect(await screen.findByText('Ana: Allowed (every app)')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Reset Ana to the default' }));
    await waitFor(() =>
      expect(transport.patchAgentPermissions).toHaveBeenCalledWith(
        'ana',
        expect.objectContaining({ actions: { 'app_every.send': null } })
      )
    );
  });

  it('turns the wait off, and says unset rows still wait', async () => {
    const transport = renderList({ apps: apps(['Notes']) });
    await userEvent.click(await screen.findByRole('switch', { name: /Wait 60 seconds/ }));
    await waitFor(() =>
      expect(transport.patchPermissionDefaults).toHaveBeenCalledWith(
        expect.objectContaining({ actions: { 'app_every.skip_wait': 'allowed' } })
      )
    );
    cleanup();
    renderList({ apps: apps(['Notes'], { waits: false }) });
    expect(await screen.findByText('Rows you haven’t set still wait.')).toBeInTheDocument();
  });

  it('folds accounts past six, but never one with a choice of its own', async () => {
    const many = apps(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);
    many.accounts[7]!.rows[0] = row('app_h.read', { own: 'ask', shows: 'ask', from: 'everyone' });
    renderList({ apps: many });
    const list = await group();
    expect(within(list).queryByTestId('permission-row-app-g')).not.toBeInTheDocument();
    expect(within(list).getByTestId('permission-row-app-h')).toBeInTheDocument();
    await userEvent.click(within(list).getByRole('button', { name: 'Show all 8' }));
    expect(within(list).getByTestId('permission-row-app-g')).toBeInTheDocument();
  });

  it('finds an app by name, and counts a saved row among the changes shown', async () => {
    const set = apps(['Notes', 'Video']);
    set.accounts[0]!.rows[0] = row('app_notes.read', {
      own: 'ask',
      shows: 'ask',
      from: 'everyone',
    });
    const defaults = { areas: {}, actions: { 'app_notes.read': 'ask' as const } };
    renderList({ apps: set, defaults, changeCount: 1 }, { onlyChanges: true });
    const list = await group();
    expect(within(list).queryByTestId('permission-row-app-video')).not.toBeInTheDocument();
    expect(screen.queryByText(/no row here/)).not.toBeInTheDocument();
    cleanup();
    renderList({ apps: set });
    await userEvent.type(await screen.findByRole('searchbox'), 'video');
    expect(within(await group()).queryByTestId('permission-row-app-notes')).toBeNull();
    expect(screen.getByTestId('permission-row-app-video')).toBeInTheDocument();
  });

  it('says so when nothing is connected', async () => {
    renderList({ apps: apps([]) });
    expect(await screen.findByText('No apps connected yet.')).toBeInTheDocument();
  });
});

/**
 * @vitest-environment jsdom
 */
/**
 * Everyone's permissions list: what a closed row says, what an open one holds,
 * how a search and "Show changes" narrow it, and what each change writes.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, cleanup, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import type { PermissionsResponse } from '@dorkos/shared/permissions';

import {
  type AreaId,
  ROOMS,
  TASKS,
  action,
  actionTitles,
  answer,
  area,
  openRow,
  renderList,
  rowIds,
} from './permission-list-fixtures';

afterEach(() => cleanup());

describe('the groups', () => {
  it('puts everyday areas first, and an area it has never heard of in setup', async () => {
    renderList(
      {
        areas: [
          area('unheard-of' as AreaId, 'Brand new'),
          TASKS,
          area('own_chat', 'Own chat'),
          ROOMS,
        ],
      },
      { renderFiles: () => <div data-testid="permission-row-files" /> }
    );
    expect(rowIds(await screen.findByRole('region', { name: 'Everyday work' }))).toEqual([
      'rooms',
      'tasks',
      'own_chat',
    ]);
    expect(rowIds(screen.getByRole('region', { name: 'Setup and tools' }))).toEqual([
      'files',
      'unheard-of',
    ]);
  });
});

describe('a closed row', () => {
  it('says nothing extra when every action follows the area', async () => {
    renderList({});
    const row = await screen.findByTestId('permission-row-rooms');
    expect(within(row).queryByText(/Except|From|affects|differ/)).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /^Why/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId('permission-actions-rooms')).not.toBeInTheDocument();
  });

  it('names one exception, counts more, and counts those nobody set by hand', async () => {
    renderList({
      areas: [
        area('rooms', 'Rooms', [
          action('rooms', 'rooms.create', 'Open a room', 'ask'),
          action('rooms', 'rooms.archive', 'Archive a room'),
        ]),
        area('tasks', 'Tasks & schedules', [
          action('tasks', 'tasks.create', 'Create a schedule', 'blocked'),
          action('tasks', 'tasks.delete', 'Delete a schedule', 'ask', { tier: 'destructive' }),
        ]),
      ],
    });
    expect(await screen.findByText('Except Open a room: Ask')).toBeInTheDocument();
    expect(screen.getByText('Except 2 actions')).toBeInTheDocument();
  });

  it('does not count a read that runs under Ask, and says so once open', async () => {
    renderList({
      areas: [
        area(
          'rooms',
          'Rooms',
          [
            action('rooms', 'rooms.create', 'Open a room', 'ask'),
            action('rooms', 'rooms.list', 'List rooms', 'allowed', { tier: 'observe' }),
          ],
          'ask'
        ),
      ],
    });
    const row = await openRow('rooms', /^Rooms/);
    expect(within(row).queryByText(/^Except/)).not.toBeInTheDocument();
    expect(within(row).getByText('Reads don’t ask.')).toBeInTheDocument();
  });
});

describe('a read', () => {
  it('shows Allow where Ask is set, since a read never asks, and offers no Ask', async () => {
    renderList({
      areas: [
        area('rooms', 'Rooms', [
          action('rooms', 'rooms.list', 'List rooms', 'ask', { tier: 'observe' }),
          action('rooms', 'rooms.create', 'Open a room'),
        ]),
      ],
    });
    const row = await openRow('rooms', /^Rooms/);
    expect(within(row).queryByText(/^Except/)).not.toBeInTheDocument();
    const read = screen.getByTestId('permission-action-rooms.list');
    expect(within(read).getByRole('radio', { name: 'Allow' })).toBeChecked();
    expect(within(read).queryByRole('radio', { name: 'Ask' })).not.toBeInTheDocument();
  });

  it('shows Ask where some of its calls do ask', async () => {
    renderList({
      areas: [
        area(
          'tasks',
          'Tasks & schedules',
          [
            action('tasks', 'tasks.list', 'List tasks', 'ask', { tier: 'observe' }),
            action('tasks', 'tasks.history', 'Read run history', 'ask', {
              tier: 'observe',
              readMayAsk: true,
            }),
          ],
          'ask'
        ),
      ],
    });
    const row = await openRow('tasks', /^Tasks/);
    const read = screen.getByTestId('permission-action-tasks.history');
    expect(within(read).getByRole('radio', { name: 'Ask' })).toBeChecked();
    expect(within(row).queryByText('Reads don’t ask.')).not.toBeInTheDocument();
  });
});

describe('the keyboard', () => {
  it('keeps its place on the switch while a change saves', async () => {
    const transport = renderList({});
    vi.mocked(transport.patchPermissionDefaults).mockReturnValue(new Promise(() => {}));
    const row = await screen.findByTestId('permission-row-rooms');
    const ask = within(row).getByRole('radio', { name: 'Ask' });
    await userEvent.click(ask);
    await waitFor(() => expect(transport.patchPermissionDefaults).toHaveBeenCalledTimes(1));
    expect(ask).toBeEnabled();
    expect(ask).toHaveFocus();

    // A second pick is ignored until the first one is saved, and the switch says it is busy.
    expect(within(row).getByRole('radiogroup')).toHaveAttribute('aria-busy', 'true');
    await userEvent.click(within(row).getByRole('radio', { name: 'Block' }));
    expect(transport.patchPermissionDefaults).toHaveBeenCalledTimes(1);
  });
});

describe('an open row', () => {
  it('writes one action from its own switch', async () => {
    const transport = renderList({
      areas: [
        area('tasks', 'Tasks & schedules', [
          action('tasks', 'tasks.delete', 'Delete a schedule', 'ask', {
            tier: 'destructive',
            resolved: {
              area: 'tasks',
              state: 'ask',
              source: 'preset',
              layer: 'default',
              destructiveAsk: true,
            },
          }),
        ]),
      ],
    });
    await openRow('tasks', /^Tasks/);
    const row = screen.getByTestId('permission-action-tasks.delete');
    expect(within(row).getByText(/Asks unless you set it here/)).toBeInTheDocument();

    await userEvent.click(within(row).getByRole('radio', { name: 'Allow' }));
    await waitFor(() =>
      expect(transport.patchPermissionDefaults).toHaveBeenCalledWith({
        actions: { 'tasks.delete': 'allowed' },
        surface: 'settings',
      })
    );
  });

  it('offers all three choices on an action, and two on an area that can’t be Allowed', async () => {
    const transport = renderList({
      areas: [
        area('rooms', 'Rooms', [
          action('rooms', 'rooms.create', 'Open a room', 'ask', { alwaysAsks: true }),
          action('rooms', 'ext_notes.wipe', 'Wipe notes', 'ask', {
            alwaysAsks: true,
            neverAllowed: true,
            source: { kind: 'extension', id: 'notes', name: 'Notes' },
          }),
          action('rooms', 'shapes.apply', 'Switch to a Shape', 'ask', {
            alwaysAsks: true,
            neverAllowed: true,
          }),
        ]),
        area(
          'reach',
          'Reach & secrets',
          [action('reach', 'reach.login', 'Change login', 'allowed')],
          'ask',
          { floor: true }
        ),
        area('safety', 'Safety limits', [], 'ask', { floor: true }),
      ],
    });
    const choices = (el: HTMLElement, name: string) =>
      within(within(el).getByRole('radiogroup', { name }))
        .getAllByRole('radio')
        .map((radio) => radio.textContent);

    const reach = await openRow('reach', /^Reach/);
    expect(choices(reach, 'Reach & secrets')).toEqual(['Block', 'Ask']);
    expect(
      within(reach).getByText('The whole area can be Block or Ask. Each action can also be Allow.')
    ).toBeInTheDocument();
    const login = screen.getByTestId('permission-action-reach.login');
    expect(choices(login, 'Change login')).toEqual(['Block', 'Ask', 'Allow']);
    expect(within(login).getByText(/^Runs without asking you first/)).toBeInTheDocument();

    const empty = await openRow('safety', /^Safety/);
    expect(within(empty).getByText('This can be Block or Ask.')).toBeInTheDocument();

    await openRow('rooms', /^Rooms/);
    const create = screen.getByTestId('permission-action-rooms.create');
    expect(choices(create, 'Open a room')).toEqual(['Block', 'Ask', 'Allow']);
    expect(within(create).getByText(/Asks unless you set it here/)).toBeInTheDocument();
    expect(within(create).queryByText(/^Runs without asking you first/)).toBeNull();
    const wipe = screen.getByTestId('permission-action-ext_notes.wipe');
    expect(choices(wipe, 'Wipe notes')).toEqual(['Block', 'Ask']);
    expect(
      within(wipe).getByText(/^Can’t be Allow, because an extension update/)
    ).toBeInTheDocument();
    const shape = screen.getByTestId('permission-action-shapes.apply');
    expect(choices(shape, 'Switch to a Shape')).toEqual(['Block', 'Ask']);
    expect(within(shape).getByText(/^Can’t be Allow, because DorkOS can’t tell/)).toBeVisible();
    await userEvent.click(within(create).getByRole('radio', { name: 'Allow' }));
    await waitFor(() =>
      expect(transport.patchPermissionDefaults).toHaveBeenCalledWith({
        actions: { 'rooms.create': 'allowed' },
        surface: 'settings',
      })
    );
  });

  it('puts changes first and folds the reads of a long area', async () => {
    const acts = Array.from({ length: 10 }, (_, i) => action('rooms', `rooms.a${i}`, `Act ${i}`));
    const reads = Array.from({ length: 3 }, (_, i) =>
      action('rooms', `rooms.r${i}`, `Read ${i}`, 'allowed', { tier: 'observe' })
    );
    const areas = [area('rooms', 'Rooms', [...reads, ...acts])];
    const transport = renderList({
      areas,
      defaults: { areas: {}, actions: { 'rooms.a9': 'allowed' } },
    });
    // Set by hand to what the area says anyway, so no "Except" line names it.
    expect(await screen.findByText('1 action changed')).toBeInTheDocument();
    const row = await openRow('rooms', /^Rooms/);
    expect(actionTitles(row)).toHaveLength(10);
    expect(actionTitles(row)[0]).toBe('Act 9');

    await userEvent.click(within(row).getByRole('button', { name: 'Show 3 reads' }));
    expect(actionTitles(row).slice(-3)).toEqual(['Read 0', 'Read 1', 'Read 2']);

    // A read changed now keeps its place, and stays when the others are hidden.
    vi.mocked(transport.getPermissions).mockResolvedValue(
      answer({
        areas,
        defaults: { areas: {}, actions: { 'rooms.a9': 'allowed', 'rooms.r1': 'blocked' } },
      })
    );
    await userEvent.click(
      within(screen.getByTestId('permission-action-rooms.r1')).getByRole('radio', { name: 'Block' })
    );
    await within(row).findByRole('button', { name: 'Reset Read 1' });
    expect(actionTitles(row).slice(-3)).toEqual(['Read 0', 'Read 1', 'Read 2']);
    await userEvent.click(within(row).getByRole('button', { name: 'Hide reads' }));
    expect(actionTitles(row).at(-1)).toBe('Read 1');
    expect(within(row).getByRole('button', { name: 'Show 2 reads' })).toBeInTheDocument();
  });

  it('names the extension an action came from (DOR-2685)', async () => {
    renderList({
      areas: [
        area('extensions', 'Extension tools', [
          action('extensions', 'ext_mail_app.send', 'Send an email', 'allowed', {
            source: { kind: 'extension', id: 'mail-app', name: 'Mail' },
          }),
        ]),
      ],
    });
    await openRow('extensions', /^Extension tools/);
    expect(
      within(screen.getByTestId('permission-action-ext_mail_app.send')).getByText(/From Mail/)
    ).toBeInTheDocument();
  });
});

describe('changing an area', () => {
  const exceptions: PermissionsResponse['exceptions'] = [
    { agentId: 'a1', agentName: 'security-auditor', area: 'rooms', state: 'blocked' },
  ];

  it('asks about an agent that differs before writing anything', async () => {
    const transport = renderList({ exceptions });
    const row = await screen.findByTestId('permission-row-rooms');
    expect(within(row).getByRole('button', { name: '1 agent differs' })).toBeInTheDocument();
    await userEvent.click(within(row).getByRole('radio', { name: 'Ask' }));

    expect(await screen.findByText('Set Rooms to Ask for everyone?')).toBeInTheDocument();
    expect(transport.patchPermissionDefaults).not.toHaveBeenCalled();

    await userEvent.click(screen.getByLabelText('security-auditor: Blocked'));
    await userEvent.click(screen.getByRole('button', { name: 'Update selected' }));
    await waitFor(() =>
      expect(transport.patchPermissionDefaults).toHaveBeenCalledWith({
        areas: { rooms: 'ask' },
        applyToAgents: ['a1'],
        surface: 'settings',
      })
    );
  });

  it.each(['{Escape}', 'Keep their settings'])(
    'gives the keyboard back to the switch when the question closes (%s)',
    async (close) => {
      renderList({ exceptions });
      const row = await screen.findByTestId('permission-row-rooms');
      const ask = within(row).getByRole('radio', { name: 'Ask' });
      await userEvent.click(ask);
      await screen.findByText('Set Rooms to Ask for everyone?');
      if (close === '{Escape}') await userEvent.keyboard(close);
      else await userEvent.click(screen.getByRole('button', { name: close }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(ask).toHaveFocus();
    }
  );

  it('asks nothing when the agents set apart match the change already', async () => {
    const transport = renderList({ exceptions });
    const row = await screen.findByTestId('permission-row-rooms');
    await userEvent.click(within(row).getByRole('radio', { name: 'Block' }));
    await waitFor(() =>
      expect(transport.patchPermissionDefaults).toHaveBeenCalledWith({
        areas: { rooms: 'blocked' },
        surface: 'settings',
      })
    );
    expect(screen.queryByText(/for everyone\?/)).not.toBeInTheDocument();
  });

  it('resets a changed area to what the preset says', async () => {
    const transport = renderList({
      areas: [area('rooms', 'Rooms', [], 'blocked')],
      defaults: { areas: { rooms: 'blocked' }, actions: {} },
      changeCount: 1,
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Reset to Allowed: Rooms' }));
    await waitFor(() =>
      expect(transport.patchPermissionDefaults).toHaveBeenCalledWith({
        areas: { rooms: null },
        surface: 'settings',
      })
    );
  });
});

describe('an area this app has no preset for', () => {
  it('says plain Reset, and names no state in the question', async () => {
    renderList({
      areas: [area('unheard-of' as AreaId, 'Brand new', [], 'blocked')],
      defaults: { areas: { 'unheard-of': 'blocked' }, actions: {} },
      exceptions: [
        { agentId: 'a1', agentName: 'test-bot', area: 'unheard-of' as AreaId, state: 'ask' },
      ],
    });
    const reset = await screen.findByRole('button', { name: 'Reset: Brand new' });
    expect(reset).toHaveTextContent(/^Reset$/);
    await userEvent.click(reset);
    expect(await screen.findByText('Reset Brand new for everyone?')).toBeInTheDocument();
  });
});

describe('when a refresh fails', () => {
  it('keeps the last list under the error', async () => {
    const transport = renderList({});
    const row = await screen.findByTestId('permission-row-rooms');
    vi.mocked(transport.getPermissions).mockRejectedValue(new Error('not here'));
    // Saving a change reads the list again.
    await userEvent.click(within(row).getByRole('radio', { name: 'Ask' }));
    expect(await screen.findByText('Couldn’t read the permissions.')).toBeInTheDocument();
    expect(screen.getByTestId('permission-row-rooms')).toBeInTheDocument();
  });
});

describe('narrowing the list', () => {
  it('searches the area, what it covers and the action together', async () => {
    renderList({
      areas: [
        ROOMS,
        area(
          'connections',
          'Chat connections',
          [action('connections', 'c.bind', 'Link a chat')],
          'ask',
          {
            description: 'Turn Telegram and Slack connections on or off',
          }
        ),
        area('reach', 'Reach & secrets', [], 'ask', { description: 'Change login and keys' }),
      ],
    });
    const box = await screen.findByRole('searchbox', { name: 'Find an action' });

    await userEvent.type(box, 'telegram');
    expect(actionTitles(screen.getByTestId('permission-row-connections'))).toEqual(['Link a chat']);
    expect(screen.queryByTestId('permission-row-rooms')).not.toBeInTheDocument();

    await userEvent.clear(box);
    await userEvent.type(box, 'login');
    expect(screen.getByTestId('permission-row-reach')).toBeInTheDocument();

    await userEvent.clear(box);
    await userEvent.type(box, 'rooms archive');
    expect(actionTitles(screen.getByTestId('permission-row-rooms'))).toEqual(['Archive a room']);
  });

  it('clears on Escape first, and only then lets Escape close Settings', async () => {
    renderList({});
    const box = await screen.findByRole('searchbox', { name: 'Find an action' });
    await userEvent.type(box, 'archive');
    expect(box).toHaveAttribute('data-keeps-escape');
    await userEvent.keyboard('{Escape}');
    expect(box).toHaveValue('');
    expect(box).not.toHaveAttribute('data-keeps-escape');
  });

  it('moves focus to the search when a reset takes its row away', async () => {
    const transport = renderList(
      { defaults: { areas: {}, actions: { 'rooms.create': 'allowed' } }, changeCount: 1 },
      { onlyChanges: true }
    );
    const reset = await screen.findByRole('button', { name: 'Reset Open a room' });
    vi.mocked(transport.getPermissions).mockResolvedValue(answer({}));
    await userEvent.click(reset);
    await waitFor(() =>
      expect(screen.queryByTestId('permission-row-rooms')).not.toBeInTheDocument()
    );
    await waitFor(() =>
      expect(screen.getByRole('searchbox', { name: 'Find an action' })).toHaveFocus()
    );
  });

  it('opens what a search finds, shows all of an area found by name, and clears', async () => {
    renderList({});
    const box = await screen.findByRole('searchbox', { name: 'Find an action' });
    // There before the words are, or a screen reader would not hear them.
    const status = screen.getByRole('status');

    await userEvent.type(box, 'archive');
    expect(actionTitles(screen.getByTestId('permission-row-rooms'))).toEqual(['Archive a room']);
    expect(screen.queryByTestId('permission-row-tasks')).not.toBeInTheDocument();

    await userEvent.clear(box);
    await userEvent.type(box, 'rooms');
    expect(actionTitles(screen.getByTestId('permission-row-rooms'))).toHaveLength(2);

    await userEvent.clear(box);
    await userEvent.type(box, 'fax');
    expect(status).toHaveTextContent('No actions match “fax”.');
    await userEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(box).toHaveValue('');
    expect(screen.getByTestId('permission-row-tasks')).toBeInTheDocument();
    // Closed again, as it was before the search.
    expect(screen.queryByTestId('permission-actions-rooms')).not.toBeInTheDocument();
  });

  it('shows only what changed, and owns up to a change with no row', async () => {
    renderList(
      {
        defaults: { areas: {}, actions: { 'rooms.create': 'ask', 'ext_gone.send': 'ask' } },
        changeCount: 2,
      },
      { onlyChanges: true }
    );
    const row = await screen.findByTestId('permission-row-rooms');
    expect(actionTitles(row)).toEqual(['Open a room']);
    expect(screen.queryByTestId('permission-row-tasks')).not.toBeInTheDocument();
    expect(screen.getByText('1 change has no row here.')).toBeInTheDocument();
  });
});

/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  PROGRAM_LEVELS,
  PROGRAM_SAVED_KEY_LINE,
  type ProgramView,
} from '@dorkos/shared/program-schemas';
import type { Transport } from '@dorkos/shared/transport';
import { createMockProgram, createMockTransport } from '@dorkos/test-utils';
import { TransportProvider } from '@/layers/shared/model';
import { ProgramsSection } from '../ui/ProgramsSection';

Element.prototype.hasPointerCapture = () => false;
Element.prototype.setPointerCapture = () => {};
Element.prototype.releasePointerCapture = () => {};
Element.prototype.scrollIntoView = () => {};

const NIGHTLY = createMockProgram({ programId: 'key-1', name: 'Nightly report' });
const CARRIED = createMockProgram({
  programId: 'key-2',
  name: 'Old sync',
  reach: 'all',
  carriedOver: true,
});
const CLI = createMockProgram({ programId: 'key-3', name: 'This laptop', savedKey: true });

function setup(programs: ProgramView[], over: Partial<Transport> = {}) {
  const transport = createMockTransport({
    listPrograms: vi.fn().mockResolvedValue({ programs, nextCursor: null }),
    ...over,
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>
        <ProgramsSection />
      </TransportProvider>
    </QueryClientProvider>
  );
  return { transport, client };
}

/** Open a program's sheet by its name. */
async function open(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await screen.findByRole('button', { name: `Change ${name}` }));
  return screen.findByRole('dialog');
}

beforeEach(() => {
  // A desktop width, so the sheet is a dialog.
  window.matchMedia = vi.fn().mockReturnValue({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }) as never;
});
afterEach(cleanup);

describe('the list', () => {
  it('shows each program’s level and what it may read, carried over included', async () => {
    setup([NIGHTLY, CARRIED, CLI]);
    expect(await screen.findAllByText('Read only · Own chats')).toHaveLength(2);
    expect(screen.getByText('Read only · All chats (carried over)')).toBeInTheDocument();
    expect(screen.getByText('Command line')).toBeInTheDocument();
  });
});

describe('a program used by a remote tool (DOR-4206)', () => {
  it('says when a remote tool last used it, and nothing for one never used', async () => {
    const usedAt = new Date(Date.now() - 5 * 60_000).toISOString();
    setup([{ ...NIGHTLY, lastUsedRemotelyAt: usedAt }, CARRIED]);
    const row = await screen.findByRole('group', {
      name: `Nightly report. Last used by a remote tool ${new Date(usedAt).toLocaleString()}`,
    });
    expect(within(row).getByText(/Last used by a remote tool/)).toBeInTheDocument();
    expect(within(row).getByText('5m ago')).toHaveAttribute('dateTime', usedAt);
    const unused = screen.getByRole('group', { name: 'Old sync' });
    expect(within(unused).queryByText(/Last used by a remote tool/)).not.toBeInTheDocument();
  });
});

describe('a program’s expiry', () => {
  it('says when a key expires, and that an expired one has', async () => {
    const later = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const past = new Date(Date.now() - 86_400_000).toISOString();
    setup([
      { ...NIGHTLY, expiresAt: later },
      { ...CARRIED, expiresAt: past },
    ]);
    expect(
      await screen.findByText(
        `Read only · Own chats · Expires ${new Date(later).toLocaleDateString()}`
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        `Read only · All chats (carried over) · Expired ${new Date(past).toLocaleDateString()}`
      )
    ).toBeInTheDocument();
  });
});

describe('making a program', () => {
  it('shows its key once, and keeps it out of every query', async () => {
    const user = userEvent.setup();
    const createProgram = vi
      .fn()
      .mockResolvedValue({ ...NIGHTLY, key: 'made-up-program-key-value' });
    const { client } = setup([], { createProgram });
    await user.type(await screen.findByLabelText('Name'), 'Nightly report');
    await user.click(screen.getByRole('button', { name: 'Make program' }));
    expect(createProgram).toHaveBeenCalledWith({ name: 'Nightly report' });
    expect(await screen.findByText('made-up-program-key-value')).toBeInTheDocument();
    expect(screen.getByText('It won’t be shown again.')).toBeInTheDocument();
    const cached = JSON.stringify(
      client
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data)
    );
    expect(cached).not.toContain('made-up-program-key-value');
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText('made-up-program-key-value')).not.toBeInTheDocument();
  });
});

describe('the sheet', () => {
  it('offers the four levels by name, and says what a raise gives before saving it', async () => {
    const user = userEvent.setup();
    const updateProgram = vi.fn().mockResolvedValue({ ...NIGHTLY, level: PROGRAM_LEVELS.Act });
    setup([NIGHTLY], { updateProgram });
    const sheet = await open(user, 'Nightly report');
    const levels = within(within(sheet).getByRole('radiogroup', { name: 'Level' })).getAllByRole(
      'radio'
    );
    expect(levels.map((radio) => radio.getAttribute('value'))).toEqual([
      'Read only',
      'Ask first',
      'Act',
      'Full autonomy',
    ]);
    await user.click(within(sheet).getByLabelText('Act'));
    await user.click(within(sheet).getByLabelText('All chats'));
    expect(within(sheet).getByText('Works at the Act level')).toBeInTheDocument();
    expect(within(sheet).getByText('Reads every chat')).toBeInTheDocument();
    await user.click(within(sheet).getByRole('button', { name: 'Save' }));
    expect(updateProgram).toHaveBeenCalledWith('key-1', {
      level: PROGRAM_LEVELS.Act,
      reach: 'all',
    });
  });

  it('sends only what changed, and a narrowing says nothing about confirming', async () => {
    const user = userEvent.setup();
    const updateProgram = vi.fn().mockResolvedValue({ ...CARRIED, reach: 'own' });
    setup([CARRIED], { updateProgram });
    const sheet = await open(user, 'Old sync');
    await user.click(within(sheet).getByLabelText('Its own chats'));
    expect(within(sheet).queryByText(/confirm it’s you/)).not.toBeInTheDocument();
    await user.click(within(sheet).getByRole('button', { name: 'Save' }));
    expect(updateProgram).toHaveBeenCalledWith('key-2', { reach: 'own' });
  });

  it('keeps a carried-over program at All chats in one save, and says it ends carried over', async () => {
    const user = userEvent.setup();
    const updateProgram = vi.fn().mockResolvedValue({ ...CARRIED, carriedOver: false });
    setup([CARRIED], { updateProgram });
    const sheet = await open(user, 'Old sync');
    expect(
      within(sheet).getByText('Saving keeps it at All chats and clears “carried over”.')
    ).toBeInTheDocument();
    // Nothing else changed: keeping All chats is the choice, and saving sends it.
    await user.click(within(sheet).getByRole('button', { name: 'Save' }));
    expect(updateProgram).toHaveBeenCalledWith('key-2', { reach: 'all' });
  });

  it('offers files only with All chats, and says what turning them on gives', async () => {
    const user = userEvent.setup();
    const updateProgram = vi.fn().mockResolvedValue(NIGHTLY);
    setup([NIGHTLY], { updateProgram });
    const sheet = await open(user, 'Nightly report');
    const files = () => within(sheet).queryByRole('switch', { name: 'Files on this computer' });
    expect(files()).not.toBeInTheDocument();
    expect(within(sheet).getByText(/It can’t open files itself/)).toBeInTheDocument();
    await user.click(within(sheet).getByLabelText('All chats'));
    expect(files()).not.toBeChecked();
    await user.click(files()!);
    expect(within(sheet).getByText('Opens files on this computer')).toBeInTheDocument();
    await user.click(within(sheet).getByRole('button', { name: 'Save' }));
    expect(updateProgram).toHaveBeenCalledWith('key-1', { reach: 'all', files: true });
  });

  it('shows files on and locked at Full autonomy, and sends no switch for it', async () => {
    const user = userEvent.setup();
    const all = { ...NIGHTLY, reach: 'all' as const };
    const updateProgram = vi.fn().mockResolvedValue(all);
    setup([all], { updateProgram });
    const sheet = await open(user, 'Nightly report');
    const files = within(sheet).getByRole('switch', { name: 'Files on this computer' });
    expect(files).not.toBeChecked();
    await user.click(within(sheet).getByLabelText('Full autonomy'));
    expect(files).toBeChecked();
    expect(files).toBeDisabled();
    expect(within(sheet).getByText('Full autonomy includes files.')).toBeInTheDocument();
    await user.click(within(sheet).getByRole('button', { name: 'Save' }));
    expect(updateProgram).toHaveBeenCalledWith('key-1', { level: PROGRAM_LEVELS['Full autonomy'] });
  });

  it('sends files never asked about as they show, so one save answers it', async () => {
    const user = userEvent.setup();
    const asked = { ...CARRIED, carriedOver: false, files: null };
    const updateProgram = vi.fn().mockResolvedValue({ ...asked, files: false });
    setup([asked], { updateProgram });
    const sheet = await open(user, 'Old sync');
    await user.click(within(sheet).getByRole('button', { name: 'Save' }));
    expect(updateProgram).toHaveBeenCalledWith('key-2', { files: false });
  });

  it('offers the command line’s own key no raise, at the level its row shows', async () => {
    const user = userEvent.setup();
    setup([{ ...CLI, level: PROGRAM_LEVELS.Act, wordsTrusted: true }]);
    expect(await screen.findByText('Read only · Own chats')).toBeInTheDocument();
    const sheet = await open(user, 'This laptop');
    expect(within(sheet).getByText(PROGRAM_SAVED_KEY_LINE)).toBeInTheDocument();
    expect(within(sheet).getByRole('radio', { name: 'Read only' })).toBeChecked();
    for (const level of ['Ask first', 'Act', 'Full autonomy']) {
      expect(within(sheet).getByRole('radio', { name: level })).toBeDisabled();
    }
    const trust = within(sheet).getByRole('switch', { name: 'Trust its words' });
    expect(trust).toBeDisabled();
    expect(trust).not.toBeChecked();
  });

  it('revokes only after a yes', async () => {
    const user = userEvent.setup();
    const revokeProgram = vi.fn().mockResolvedValue(undefined);
    setup([NIGHTLY], { revokeProgram });
    const sheet = await open(user, 'Nightly report');
    await user.click(within(sheet).getByRole('button', { name: 'Revoke' }));
    expect(revokeProgram).not.toHaveBeenCalled();
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(revokeProgram).toHaveBeenCalledWith('key-1'));
  });
});

/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PageRow } from '@dorkos/shared/publishing-schemas';
import type { Transport } from '@dorkos/shared/transport';
import { createMockPage, createMockTransport } from '@dorkos/test-utils';
import { TransportProvider } from '@/layers/shared/model';
import { PublishedPagesList, type PagesScope } from '../ui/PublishedPagesList';

let currentSearch: Record<string, string | undefined> = {};
const navigate = vi.fn();

// The Pages screen keeps its filters in the address.
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigate,
  useSearch: () => currentSearch,
  useRouter: () => ({ state: { location: { search: currentSearch } } }),
}));

Element.prototype.hasPointerCapture = () => false;
Element.prototype.setPointerCapture = () => {};
Element.prototype.releasePointerCapture = () => {};
Element.prototype.scrollIntoView = () => {};

const Q3 = createMockPage({
  pageId: 'page-q3',
  title: 'Q3 deck',
  newestVersion: 2,
  shownVersion: 2,
  shownDigest: 'b'.repeat(64),
  passwordGeneration: 1,
});

const WRITER = { agentId: 'agent-writer', name: 'Writer' };
const OPS = { agentId: 'agent-ops', name: 'Ops' };

function setup(
  pages: PageRow[],
  over: Partial<Transport> = {},
  props: { scope?: PagesScope; density?: 'full' | 'compact' } = {}
) {
  const transport = createMockTransport({
    listPages: vi.fn().mockResolvedValue({ items: pages, nextCursor: null }),
    ...over,
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>
        <PublishedPagesList {...props} />
      </TransportProvider>
    </QueryClientProvider>
  );
  return { transport };
}

/** A refusal as the transport throws it. */
function refusal(code: string, message: string, body: unknown = {}) {
  return Object.assign(new Error(message), { status: 503, code, body });
}

/** The row a page's title sits in. */
async function rowOf(title: string) {
  return within((await screen.findByText(title)).closest('li')!);
}

afterEach(() => {
  cleanup();
  navigate.mockReset();
  currentSearch = {};
});

describe('PublishedPagesList', () => {
  it('names who published each page, where, and who can open it', async () => {
    setup([
      createMockPage({ ...Q3, publisher: WRITER, room: { roomId: 'room-1', name: '#launch' } }),
      createMockPage({
        pageId: 'page-x',
        title: 'Launch list',
        publisher: OPS,
        room: null,
        waysIn: { list: false, password: true, link: false },
      }),
      createMockPage({ pageId: 'page-old', title: 'Old notes', publisher: null, room: null }),
    ]);
    const q3 = await rowOf('Q3 deck');
    expect(q3.getByText('Writer')).toBeInTheDocument();
    expect(q3.getByText('#launch')).toBeInTheDocument();
    expect(q3.getAllByText('Only you').length).toBeGreaterThan(0);
    const list = await rowOf('Launch list');
    expect(list.getByText('Direct chat')).toBeInTheDocument();
    expect(list.getAllByText('Password').length).toBeGreaterThan(0);
    expect((await rowOf('Old notes')).getByText('Publisher unknown')).toBeInTheDocument();
  });

  it('narrows to the filters in the address, and says why nothing matches', async () => {
    const pages = [
      createMockPage({ ...Q3, publisher: WRITER }),
      createMockPage({ pageId: 'page-x', title: 'Launch list', publisher: OPS }),
    ];
    currentSearch = { agent: 'agent-ops' };
    setup(pages);
    expect(await screen.findByText('Launch list')).toBeInTheDocument();
    expect(screen.queryByText('Q3 deck')).not.toBeInTheDocument();
    expect(screen.getByText('1 of 2 pages')).toBeInTheDocument();
    cleanup();
    currentSearch = { agent: 'agent-ops', access: 'link' };
    setup(pages);
    expect(await screen.findByText('No pages match')).toBeInTheDocument();
    expect(screen.getByText('Ops hasn’t published a page shared by link.')).toBeInTheDocument();
  });

  it('asks the server for a room’s or an agent’s pages, never filtering the whole list here', async () => {
    const listPages = vi.fn().mockResolvedValue({ items: [], nextCursor: null });
    setup([], { listPages }, { scope: { kind: 'room', roomId: 'room-1' }, density: 'compact' });
    expect(await screen.findByText('No pages in this room yet')).toBeInTheDocument();
    expect(listPages).toHaveBeenCalledWith({ limit: 200, roomId: 'room-1' });
    cleanup();
    setup(
      [],
      { listPages },
      { scope: { kind: 'agent', agentId: 'agent-ops', name: 'Ops' }, density: 'compact' }
    );
    expect(await screen.findByText('Ops hasn’t published a page')).toBeInTheDocument();
    expect(listPages).toHaveBeenLastCalledWith({ limit: 200, agentId: 'agent-ops' });
  });

  it('shows a page`s list, versions and who opened it, never naming a link or password opener', async () => {
    const user = userEvent.setup();
    const page = createMockPage({ ...Q3, waysIn: { list: false, password: false, link: true } });
    const version = { files: 1, bytes: 10, publishedBy: 'laptop', savedBy: null, chat: null };
    setup([page], {
      getPage: vi.fn().mockResolvedValue({
        page,
        versions: [
          { ...version, version: 2, digest: 'b'.repeat(64), publishedAt: new Date().toISOString() },
          {
            ...version,
            version: 1,
            digest: 'a'.repeat(64),
            publishedAt: new Date(0).toISOString(),
          },
        ].map((v) => ({ ...v, readOutsideWords: false })),
        shownFiles: [],
        source: null,
        list: [{ kind: 'domain', value: 'example.org' }],
      }),
      pageOpens: vi.fn().mockResolvedValue({
        items: [
          { at: '2026-01-02T12:10:00Z', way: 'link' },
          { at: '2026-01-02T12:05:00Z', way: 'password' },
          { at: '2026-01-02T12:00:00Z', way: 'list', email: 'sam@example.org' },
          { at: '2026-01-02T11:00:00Z', way: 'unrecognised' },
        ],
        nextCursor: null,
      }),
    });
    await user.click(await screen.findByRole('button', { name: 'More for Q3 deck' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Details' }));
    const dialog = await screen.findByRole('dialog');
    expect(await screen.findByText('Someone with the link')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('Someone with the password');
    expect(dialog).toHaveTextContent('sam@example.org');
    expect(dialog).toHaveTextContent('Someone, in a way this app doesn’t know yet');
    expect(dialog).toHaveTextContent('Anyone at example.org');
    expect(dialog).toHaveTextContent('Version 2');
    expect(dialog).toHaveTextContent('Version 1');
  });

  it('reads every page of the list, not only the first', async () => {
    const second = createMockPage({ pageId: 'page-2', title: 'Second page' });
    const listPages = vi
      .fn()
      .mockResolvedValueOnce({ items: [Q3], nextCursor: 'next' })
      .mockResolvedValueOnce({ items: [second], nextCursor: null });
    setup([], { listPages });
    expect(await screen.findByText('Second page')).toBeInTheDocument();
    expect(listPages).toHaveBeenLastCalledWith({ limit: 200, cursor: 'next' });
  });

  it('updates from the preview digest and the page as the row showed it', async () => {
    const user = userEvent.setup();
    const previewPageUpdate = vi.fn().mockResolvedValue({ digest: 'c'.repeat(64) });
    const updatePage = vi
      .fn()
      .mockResolvedValue({ page: Q3, version: 3, shown: true, versionsDeleted: [] });
    setup([Q3], { previewPageUpdate, updatePage });
    await user.click(await screen.findByRole('button', { name: 'More for Q3 deck' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Update from source' }));
    await waitFor(() => expect(updatePage).toHaveBeenCalled());
    expect(previewPageUpdate).toHaveBeenCalledWith('page-q3');
    expect(updatePage).toHaveBeenCalledWith({
      pageId: 'page-q3',
      expectDigest: 'c'.repeat(64),
      expect: {
        waysIn: Q3.waysIn,
        newestVersion: 2,
        pinnedVersion: null,
        shownDigest: 'b'.repeat(64),
        passwordGeneration: 1,
      },
    });
  });

  it('shows why an update was refused, in the server’s words', async () => {
    const user = userEvent.setup();
    setup([Q3], {
      previewPageUpdate: vi
        .fn()
        .mockRejectedValue(refusal('not_publishable', 'This can’t be published as a page yet.')),
    });
    await user.click(await screen.findByRole('button', { name: 'More for Q3 deck' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Update from source' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This can’t be published as a page yet.'
    );
  });

  it('says where to change the setting when a page action is Blocked', async () => {
    const user = userEvent.setup();
    const words = 'Blocked here. Ask a person for it with the request_permission tool.';
    const blocked = refusal('forbidden', words, { approvable: true });
    setup([Q3], {
      previewPageUpdate: vi.fn().mockResolvedValue({ digest: 'd' }),
      updatePage: vi.fn().mockRejectedValue(blocked),
    });
    await user.click(await screen.findByRole('button', { name: 'More for Q3 deck' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Update from source' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This is Blocked under Published pages. Change it in Settings → Permissions, then try again.'
    );
  });

  it('takes a page down only after the person confirms', async () => {
    const user = userEvent.setup();
    const takeDownPage = vi.fn().mockResolvedValue(undefined);
    setup([Q3], { takeDownPage });
    await user.click(await screen.findByRole('button', { name: 'More for Q3 deck' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Take down…' }));
    expect(
      await screen.findByText(
        'Its link stops working and its files are deleted. Its open history is cleared.'
      )
    ).toBeInTheDocument();
    expect(takeDownPage).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Take down' }));
    await waitFor(() => expect(takeDownPage).toHaveBeenCalledWith('page-q3'));
  });

  it('says why when this install can’t publish, without pointing at a missing Settings screen', async () => {
    setup([], {
      listPages: vi.fn().mockRejectedValue(
        refusal(
          'publishing_unavailable',
          'Your DorkOS Publish key doesn’t work. Check it in Settings.',
          {
            reason: 'key_refused',
          }
        )
      ),
    });
    expect(await screen.findByText('Your DorkOS Publish key doesn’t work.')).toBeInTheDocument();
    expect(screen.queryByText(/Check it in Settings/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  /** The list refused for `reason`, on a computer that is linked, not linked, or not known yet. */
  function unavailable(reason: string, linked: boolean | null) {
    const listPages = vi
      .fn()
      .mockRejectedValue(refusal('publishing_unavailable', 'No.', { reason }));
    const status = { linked: linked === true, accountLabel: null, lastHeartbeatAt: null };
    const getCloudStatus =
      linked === null
        ? vi.fn().mockReturnValue(new Promise(() => {}))
        : vi.fn().mockResolvedValue(status);
    setup([], { listPages, getCloudStatus });
    return { listPages };
  }

  it('offers to link an account when none is linked, and opens the account screen', async () => {
    const user = userEvent.setup();
    unavailable('no_account', false);
    expect(
      await screen.findByText('Publishing needs a linked DorkOS account with an active plan.')
    ).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Link a DorkOS account' }));
    expect(JSON.stringify(navigate.mock.calls[0]?.[0].search({}))).toContain('account');
  });

  it('never offers linking on a linked computer: names the email check, and tries again', async () => {
    const user = userEvent.setup();
    const { listPages } = unavailable('no_account', true);
    expect(
      await screen.findByText(
        'Couldn’t turn on publishing. Try again in 10 minutes, or check your email is confirmed.'
      )
    ).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(listPages).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: 'Link a DorkOS account' })).toBeNull();
  });

  it('keeps the message and shows the button working while it tries again', async () => {
    const user = userEvent.setup();
    unavailable('no_account', true);
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    // The refusal comes straight back, and the press still shows.
    expect(screen.getByRole('button', { name: /Try again/ })).toBeDisabled();
    expect(screen.getByText(/^Couldn’t turn on publishing\./)).toBeInTheDocument();
    expect(screen.queryByLabelText('Loading published pages')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled(), {
      timeout: 2000,
    });
    expect(screen.getByText(/^Couldn’t turn on publishing\./)).toBeInTheDocument();
  });

  it('shows the pages as soon as trying again works', async () => {
    const user = userEvent.setup();
    const { listPages } = unavailable('no_account', true);
    const button = await screen.findByRole('button', { name: 'Try again' });
    listPages.mockResolvedValue({ items: [Q3], nextCursor: null });
    await user.click(button);
    expect(await screen.findByText('Q3 deck')).toBeInTheDocument();
  });

  it('offers nothing until it knows whether an account is linked', async () => {
    unavailable('no_account', null);
    expect(await screen.findByText('Can’t show published pages')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('says a linked account needs a plan, and opens the account screen', async () => {
    const user = userEvent.setup();
    unavailable('plan_required', true);
    expect(await screen.findByText(/^Publishing needs an active plan\./)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open DorkOS account' }));
    expect(JSON.stringify(navigate.mock.calls[0]?.[0].search({}))).toContain('account');
  });
});

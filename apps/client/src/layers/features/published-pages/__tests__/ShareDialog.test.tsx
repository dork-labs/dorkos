/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PageRow } from '@dorkos/shared/publishing-schemas';
import type { Transport } from '@dorkos/shared/transport';
import { createMockPage, createMockTransport } from '@dorkos/test-utils';
import { TransportProvider } from '@/layers/shared/model';
import { PublishedPagesList } from '../ui/PublishedPagesList';

// The Pages screen keeps its filters in the address; these tests set none.
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => () => {},
  useSearch: () => ({}),
  useRouter: () => ({ state: { location: { search: {} } } }),
}));

Element.prototype.hasPointerCapture = () => false;
Element.prototype.setPointerCapture = () => {};
Element.prototype.releasePointerCapture = () => {};
Element.prototype.scrollIntoView = () => {};

const PRIVATE = createMockPage({ pageId: 'page-q3', title: 'Q3 deck' });
const SHARED = createMockPage({
  pageId: 'page-faq',
  title: 'Spring FAQ',
  waysIn: { list: false, password: true, link: false },
});

function setup(pages: PageRow[], over: Partial<Transport> = {}) {
  const transport = createMockTransport({
    listPages: vi.fn().mockResolvedValue({ items: pages, nextCursor: null }),
    ...over,
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>
        <PublishedPagesList />
      </TransportProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  // A desktop width, so the dialog is a dialog and the row's menu a menu, not sheets.
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: !query.includes('max-width'),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as never;
});
afterEach(() => cleanup());

describe('sharing a page by password', () => {
  it('shows a new password once, and never again after the dialog closes', async () => {
    const user = userEvent.setup();
    const sharePagePassword = vi.fn().mockResolvedValue({
      page: { ...PRIVATE, waysIn: { list: false, password: true, link: false } },
      password: 'made-up-pass-1234',
    });
    setup([PRIVATE], { sharePagePassword });
    await user.click(await screen.findByRole('button', { name: 'Share Q3 deck' }));
    await user.click(await screen.findByRole('button', { name: 'Turn on password' }));
    expect(await screen.findByText('made-up-pass-1234')).toBeInTheDocument();
    expect(
      screen.getByText('Copy this password now. It won’t be shown again.')
    ).toBeInTheDocument();
    expect(sharePagePassword).toHaveBeenCalledWith('page-q3');

    await user.click(screen.getByRole('button', { name: 'Done' }));
    await user.click(await screen.findByRole('button', { name: 'Share Q3 deck' }));
    await screen.findByRole('dialog');
    expect(screen.queryByText('made-up-pass-1234')).not.toBeInTheDocument();
  });

  it('says plainly when the account can’t share yet', async () => {
    const user = userEvent.setup();
    const refusal = Object.assign(new Error('Your DorkOS Publish key can’t do this.'), {
      status: 503,
      code: 'publishing_unavailable',
      body: { reason: 'key_lacks_ability' },
    });
    setup([PRIVATE], { sharePagePassword: vi.fn().mockRejectedValue(refusal) });
    await user.click(await screen.findByRole('button', { name: 'Share Q3 deck' }));
    await user.click(await screen.findByRole('button', { name: 'Turn on password' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Sharing isn’t available for your DorkOS Publish account yet.'
    );
  });

  it('stops sharing a shared page from its menu, after one confirm', async () => {
    const user = userEvent.setup();
    const unsharePage = vi.fn().mockResolvedValue({
      page: { ...SHARED, waysIn: { list: false, password: false, link: false } },
    });
    setup([SHARED, PRIVATE], { unsharePage });
    await user.click(await screen.findByRole('button', { name: 'More for Spring FAQ' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Stop sharing' }));
    expect(unsharePage).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: 'Stop sharing' }));
    await waitFor(() => expect(unsharePage).toHaveBeenCalledWith('page-faq'));
    // A private page has nothing to stop.
    await user.keyboard('{Escape}');
    await user.click(await screen.findByRole('button', { name: 'More for Q3 deck' }));
    expect(screen.queryByRole('menuitem', { name: 'Stop sharing' })).not.toBeInTheDocument();
  });
});

describe('sharing a page by its link', () => {
  it('turns the link on, and then says anyone with the link can open it', async () => {
    const user = userEvent.setup();
    const linked = { ...PRIVATE, waysIn: { list: false, password: false, link: true } };
    const listPages = vi
      .fn()
      .mockResolvedValueOnce({ items: [PRIVATE], nextCursor: null })
      .mockResolvedValue({ items: [linked], nextCursor: null });
    const sharePageLink = vi.fn().mockResolvedValue({ page: linked });
    setup([], { listPages, sharePageLink });
    await user.click(await screen.findByRole('button', { name: 'Share Q3 deck' }));
    await user.click(await screen.findByRole('button', { name: 'Share by link' }));
    expect(sharePageLink).toHaveBeenCalledWith('page-q3');
    expect(await screen.findByText('Anyone with the link can open it.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Share by link' })).not.toBeInTheDocument();
  });

  it('turns the option off and says why once DorkOS Publish says the link isn`t available', async () => {
    const user = userEvent.setup();
    const refusal = Object.assign(
      new Error('Sharing by link isn’t available yet. A password still works.'),
      { status: 501, code: 'link_not_available', body: {} }
    );
    setup([PRIVATE], { sharePageLink: vi.fn().mockRejectedValue(refusal) });
    await user.click(await screen.findByRole('button', { name: 'Share Q3 deck' }));
    await user.click(await screen.findByRole('button', { name: 'Share by link' }));
    expect(await screen.findByText('Sharing by link isn’t available yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Share by link' })).toBeDisabled();
    // The password still works.
    expect(screen.getByRole('button', { name: 'Turn on password' })).toBeEnabled();
  });
});

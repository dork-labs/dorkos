/**
 * @vitest-environment jsdom
 */
/**
 * The owner's own published page on a room's canvas (project canvas-html): the
 * frame shows the short-lived copy address the server mints, and that address
 * stays in this window. It never reaches the stored browser history (which the
 * follow position is read from), the follow position itself, or any room
 * canvas write, since every one of those can leave for another member.
 *
 * Seeded defect: writing the resolved frame source into the history, or
 * publishing it as the followed view, reddens the matching assertion.
 *
 * @module features/canvas/tests/RoomCanvasOwnPage
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, cleanup, waitFor, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMockTransport, mockCanvasDocument } from '@dorkos/test-utils/mock-factories';
import type { RoomWithRoster } from '@dorkos/shared/room-schemas';
import type { Transport } from '@dorkos/shared/transport';
import { useRoomFollowStore, useRoomOpenThreadStore } from '@/layers/entities/room';
import { TransportProvider, useAppStore } from '@/layers/shared/model';
import { BrowserContent } from '../index';
import { CanvasBrowserContent } from '../ui/CanvasBrowserContent';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

const ROOM = 'room-1';
const VIEWER = 'author-you';
const KAI = 'author-kai';
const PAGE_URL = '/api/pages/pg_q3/view';
const TOKEN_PATH = '/api/page-views/';
const VIEW_URL = '/api/page-views/tok.sig/';

const ROSTER = {
  id: ROOM,
  viewerAuthorId: VIEWER,
  members: [
    { author: { id: VIEWER, kind: 'human', displayName: 'You', handle: 'you' } },
    { author: { id: KAI, kind: 'human', displayName: 'Kai', handle: 'kai' } },
  ],
} as unknown as RoomWithRoster;

let transport: Transport;
let queryClient: QueryClient;
/** Every browser history written to the store, as JSON. */
let histories: string[];

beforeEach(() => {
  transport = createMockTransport();
  vi.mocked(transport.createPageView).mockResolvedValue({ url: VIEW_URL, matchesPublished: true });
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(['rooms', 'detail', ROOM], ROSTER);
  useAppStore.setState({
    roomCanvasDocuments: {},
    roomCanvasActive: {},
    roomCanvasUnread: {},
    roomCanvasEditing: {},
    roomCanvasStale: {},
    browserHistories: {},
    roomCanvasLiveRoomId: ROOM,
  });
  useRoomFollowStore.setState({ intent: {}, claims: {}, positions: {} });
  useRoomOpenThreadStore.setState({ open: {} });
  histories = [];
  // The real write, watched: its guard keeps only an open document's history.
  const write = useAppStore.getState().writeBrowserHistory;
  useAppStore.setState({
    writeBrowserHistory: (documentId, entry) => {
      histories.push(JSON.stringify(entry));
      write(documentId, entry);
    },
  });
});

afterEach(() => {
  cleanup();
  useAppStore.setState({ roomCanvasLiveRoomId: null });
});

/** Render a tree inside the app's providers. */
function renderWithApp(ui: React.ReactElement) {
  return render(
    <QueryClientProvider client={queryClient}>
      <TransportProvider transport={transport}>{ui}</TransportProvider>
    </QueryClientProvider>
  );
}

/** Wait for the frame to show the minted copy, then reload it, which mints again. */
async function framedThenReloaded(): Promise<void> {
  await waitFor(() =>
    expect(window.document.querySelector('iframe')?.getAttribute('src')).toBe(VIEW_URL)
  );
  expect(transport.createPageView).toHaveBeenCalledWith('pg_q3');
  fireEvent.click(screen.getByLabelText('Reload'));
  await waitFor(() => expect(transport.createPageView).toHaveBeenCalledTimes(2));
}

/** Assert the copy's address is in no history write and no transport call. */
function expectAddressKeptHere(): void {
  for (const held of histories) expect(held).not.toContain(TOKEN_PATH);
  const sent = sentToTransport();
  for (const args of sent) expect(args).not.toContain(TOKEN_PATH);
}

/** Every argument of every transport call but the mint itself, as JSON. */
function sentToTransport(): string[] {
  return Object.entries(transport)
    .filter(([name]) => name !== 'createPageView')
    .flatMap(([, method]) =>
      vi.isMockFunction(method) ? method.mock.calls.map((args) => JSON.stringify(args)) : []
    );
}

describe('the owner’s own page on a canvas', () => {
  it('frames the minted copy, and never lets its address leave this window', async () => {
    const document = mockCanvasDocument({
      id: 'page',
      title: 'k3y9.dork.page',
      roomId: ROOM,
      scope: `room:${ROOM}`,
      content: { type: 'browser', url: PAGE_URL },
    });
    useAppStore
      .getState()
      .applyRoomCanvasFrame(
        ROOM,
        { type: 'canvas', documentId: document.id, document, change: 'opened' },
        VIEWER
      );
    renderWithApp(<BrowserContent />);
    // Somebody follows this viewer, so its position goes out.
    act(() => {
      useRoomFollowStore.getState().observe(ROOM, {
        type: 'signal',
        signal: 'presence',
        at: '2026-09-12T10:00:00.000Z',
        authorId: KAI,
        follows: VIEWER,
      } as never);
    });

    await framedThenReloaded();
    await waitFor(() =>
      expect(transport.publishRoomView).toHaveBeenCalledWith(
        ROOM,
        expect.objectContaining({ documentId: 'page' })
      )
    );

    expectAddressKeptHere();
    expect(JSON.stringify(useAppStore.getState().roomCanvasDocuments)).not.toContain(TOKEN_PATH);
  });

  it('keeps the copy’s address out of a one-on-one canvas’s stored history', async () => {
    useAppStore.setState({ roomCanvasLiveRoomId: null, openDocuments: [], browserHistories: {} });
    act(() => useAppStore.getState().openCanvasDocument({ type: 'browser', url: PAGE_URL }));
    const opened = useAppStore.getState().openDocuments[0];
    if (!opened || opened.content.type !== 'browser') throw new Error('no browser document');
    renderWithApp(<CanvasBrowserContent documentId={opened.id} content={opened.content} />);

    await framedThenReloaded();
    expect(histories.length).toBeGreaterThan(0);
    expect(useAppStore.getState().browserHistories[opened.id]?.stack).toEqual([PAGE_URL]);
    expectAddressKeptHere();
  });
});

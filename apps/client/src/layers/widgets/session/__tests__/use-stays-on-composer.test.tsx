// @vitest-environment jsdom
/**
 * The composer of a chat whose agent moved to another computer (spec
 * `space-computer-contract` §9, W18): closed, saying where the chat stays, with
 * a New chat button; and how an open window hears of the move. The real
 * composer card is drawn, and only the server is a stand-in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import type { ChatRun } from '@dorkos/shared/run-schemas';
import type { Session, SessionStaysOn } from '@dorkos/shared/schemas';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { useSessionStreamStore } from '@/layers/entities/session';
import { Composer } from '@/layers/features/composer';
import { TransportProvider, useAppStore } from '@/layers/shared/model';
import { useStaysOnComposer } from '../model/use-stays-on-composer';

const SID = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2b';

/** What the server says about the chat now. */
let staysOn: SessionStaysOn | undefined;
const onSubmit = vi.fn();
let getSession: ReturnType<typeof vi.fn<() => Promise<Session>>>;
/** The server's folder for a new chat, and the chat it made. */
const createSessionLocation = vi.fn(async (_cwd: string) => ({ id: 'location-1' }));
const NEW_CHAT = '0b4b1a2c-3d4e-4f50-8a6b-7c8d9e0f1a2c';

/** The chat's composer card, as `SessionComposer` hands it the closed state. */
function Card() {
  return (
    <Composer.Root>
      <Composer.Input
        value="Hello"
        onChange={vi.fn()}
        onSubmit={onSubmit}
        isStreaming={false}
        {...useStaysOnComposer(SID)}
      />
    </Composer.Root>
  );
}

function show() {
  getSession = vi.fn(async () => ({ id: SID, title: 'Chat', staysOn }) as unknown as Session);
  const transport = createMockTransport({
    getSession,
    createSessionLocation,
    allocateSession: vi.fn(async () => ({ sessionId: NEW_CHAT })),
  } as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute({ staticData: { header: null } });
  const session = createRoute({
    staticData: { header: null },
    getParentRoute: () => root,
    path: '/session',
    validateSearch: (search: Record<string, unknown>) => search,
    component: Card,
  });
  const router = createRouter({
    routeTree: root.addChildren([session]),
    history: createMemoryHistory({ initialEntries: [`/session?session=${SID}`] }),
  });
  render(
    <QueryClientProvider client={client}>
      <TransportProvider transport={transport}>
        <RouterProvider router={router as never} />
      </TransportProvider>
    </QueryClientProvider>
  );
  return router;
}

/** Each event's place in the chat's stream: one at or before the last is dropped. */
let seq = 0;

/** Tell the window the chat has one run, waiting for `waitReason`. */
function runWaits(waitReason: ChatRun['waitReason']): void {
  act(() =>
    useSessionStreamStore.getState().applyEvent(SID, {
      seq: (seq += 1),
      type: 'run_update',
      runs: [{ id: 'run-1', status: 'queued', openedBy: 'caller', waitReason } as ChatRun],
    } as never)
  );
}

beforeEach(() => {
  staysOn = undefined;
  createSessionLocation.mockClear();
  useAppStore.setState({ selectedCwd: '/projects/scout' });
  onSubmit.mockClear();
  useSessionStreamStore.setState({ sessions: {}, sessionAccessOrder: [] });
});
afterEach(cleanup);

describe('the composer of a chat that stays on another computer', () => {
  it('names the computer, sends nothing, and offers a new chat with the same agent', async () => {
    staysOn = { computerName: 'Garage box' };
    const router = show();
    expect(await screen.findByText('This chat stays on Garage box.')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('combobox'), '{Enter}');
    expect(onSubmit).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'New chat' }));
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ session: NEW_CHAT, draft: '1' })
    );
    expect(createSessionLocation).toHaveBeenCalledWith('/projects/scout');
  });

  it('says “another computer” when the home has no name for it', async () => {
    staysOn = {};
    show();
    expect(await screen.findByText('This chat stays on another computer.')).toBeInTheDocument();
  });

  it('stays open for every other chat', async () => {
    show();
    await waitFor(() => expect(getSession).toHaveBeenCalled());
    expect(screen.queryByText(/This chat stays on/)).toBeNull();
    await userEvent.type(screen.getByRole('combobox'), '{Enter}');
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('closes in an open window once a message waits for the move', async () => {
    show();
    await waitFor(() => expect(getSession).toHaveBeenCalledOnce());
    staysOn = { computerName: 'Garage box' };
    runWaits('chat_busy');
    expect(getSession).toHaveBeenCalledOnce();
    runWaits('bound_elsewhere');
    expect(await screen.findByText('This chat stays on Garage box.')).toBeInTheDocument();
  });
});

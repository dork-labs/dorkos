// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import type { Session } from '@dorkos/shared/types';
import { createMockTransport } from '@dorkos/test-utils/mock-factories';
import { sessionKeys } from '../../../api/query-keys';
import { sessionListQueryOptions } from '../../../api/session-list-query';
import {
  noteSessionListsResetStamp,
  resetSessionListResetMarker,
} from '../../../lib/session-list-reset';

// Stub the StreamManager so the hook's `connectList()` never opens a real fetch
// in jsdom. The binding stays real (it only wires listeners), and we drive the
// list store directly via `applyListEvent` to simulate global-stream frames.
vi.mock('@/layers/shared/lib/transport', () => ({
  streamManager: {
    connectList: vi.fn(),
    setListeners: vi.fn(),
    attachSession: vi.fn(),
    getAttachedSessionId: vi.fn().mockReturnValue(null),
    subscribeListConnectionState: vi.fn().mockReturnValue(() => {}),
    // The hook also listens for `session_list_invalidated` (Claude account
    // switch); these cases drive the store directly and never fire it.
    subscribeEvent: vi.fn().mockReturnValue(() => {}),
  },
}));

import { useSessionListStore } from '../session-list-store';
import { resetSessionStreamBinding } from '../session-stream-binding';
import {
  RECENT_REFRESH_MIN_GAP_MS,
  reconcileRetiredSessions,
  reconcileSessionsCache,
  useGlobalSessionStream,
} from '../use-global-session-stream';

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: 's1',
    title: 'Session 1',
    createdAt: '2026-06-10T00:00:00.000Z',
    updatedAt: '2026-06-10T00:00:00.000Z',
    permissionMode: 'default',
    runtime: 'claude-code',
    cwd: '/test/cwd',
    ...overrides,
  };
}

describe('reconcileSessionsCache', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  it('upserts a new session into its cwd-keyed cache and only that key', () => {
    const s = session();
    reconcileSessionsCache(queryClient, { s1: s }, {});

    expect(queryClient.getQueryData<Session[]>(sessionKeys.list('/test/cwd'))).toEqual([s]);
    // A different cwd key is untouched.
    expect(queryClient.getQueryData(sessionKeys.list('/other'))).toBeUndefined();
  });

  it('updates an existing session by id without duplicating it', () => {
    const s = session();
    reconcileSessionsCache(queryClient, { s1: s }, {});
    const updated = session({ title: 'Renamed' });
    reconcileSessionsCache(queryClient, { s1: updated }, { s1: s });

    const list = queryClient.getQueryData<Session[]>(sessionKeys.list('/test/cwd'))!;
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe('Renamed');
  });

  it('updates and removes a row already listed through a project alias', () => {
    const projectAlias = sessionKeys.list('/project-link');
    const unrelatedProject = sessionKeys.list('/unrelated-project');
    const native = session({ id: 'native', runtime: 'codex' });
    const renamed = { ...native, title: 'Renamed' };
    const unrelated = session({ id: 'unrelated', cwd: '/unrelated-project' });
    queryClient.setQueryData(projectAlias, [native]);
    queryClient.setQueryData(unrelatedProject, [unrelated]);

    reconcileSessionsCache(queryClient, { native: renamed }, {});

    expect(queryClient.getQueryData(projectAlias)).toEqual([renamed]);
    expect(queryClient.getQueryData(unrelatedProject)).toEqual([unrelated]);

    reconcileSessionsCache(queryClient, {}, { native: renamed });

    expect(queryClient.getQueryData(projectAlias)).toEqual([]);
    expect(queryClient.getQueryData(unrelatedProject)).toEqual([unrelated]);
  });

  it('removes a session present in prev but absent in next', () => {
    const s = session();
    reconcileSessionsCache(queryClient, { s1: s }, {});
    reconcileSessionsCache(queryClient, {}, { s1: s });

    expect(queryClient.getQueryData<Session[]>(sessionKeys.list('/test/cwd'))).toEqual([]);
  });

  it('rejects pre-move and removed rows from the old directory and accepts a newer server row', async () => {
    const original = session({ id: 'moved', cwd: '/before' });
    const removed = session({ id: 'removed', cwd: '/before' });
    const moved = { ...original, cwd: '/after' };
    const newer = { ...moved, title: 'Newer on disk', updatedAt: '2026-06-11T00:00:00.000Z' };
    const before = { moved: original, removed };
    reconcileSessionsCache(queryClient, before, {});
    reconcileSessionsCache(queryClient, { moved }, before);
    const transport = createMockTransport({
      listSessions: async (cwd) => ({
        sessions: cwd === '/before' ? [original, removed] : [newer],
        nextCursor: null,
      }),
    });

    expect(await sessionListQueryOptions({ queryClient, transport }, '/before').queryFn()).toEqual(
      []
    );
    expect(await sessionListQueryOptions({ queryClient, transport }, '/after').queryFn()).toEqual([
      newer,
    ]);
  });

  it('discards a live row from before an account switch reported on reconnect', async () => {
    const original = session();
    reconcileSessionsCache(queryClient, { s1: original }, {});
    try {
      noteSessionListsResetStamp('2026-06-10T01:00:00.000Z');
      const transport = createMockTransport({
        listSessions: async () => ({ sessions: [], nextCursor: null }),
      });
      expect(
        await sessionListQueryOptions({ queryClient, transport }, original.cwd!).queryFn()
      ).toEqual([]);
    } finally {
      resetSessionListResetMarker();
    }
  });

  it('skips an entry whose object reference is unchanged (idempotent)', () => {
    const s = session();
    reconcileSessionsCache(queryClient, { s1: s }, {});
    const before = queryClient.getQueryData<Session[]>(sessionKeys.list('/test/cwd'));

    // Same reference in next and prev → the loop short-circuits, no re-add.
    reconcileSessionsCache(queryClient, { s1: s }, { s1: s });
    const after = queryClient.getQueryData<Session[]>(sessionKeys.list('/test/cwd'));

    expect(after).toBe(before); // cache array reference untouched
    expect(after).toHaveLength(1); // no duplicate
  });

  it('keeps the list sorted most-recent-first by updatedAt', () => {
    const older = session({ id: 'a', updatedAt: '2026-06-09T00:00:00.000Z' });
    const newer = session({ id: 'b', updatedAt: '2026-06-10T00:00:00.000Z' });
    // Insert older first, then newer — sort must reorder newer to the front.
    reconcileSessionsCache(queryClient, { a: older }, {});
    reconcileSessionsCache(queryClient, { a: older, b: newer }, { a: older });

    const list = queryClient.getQueryData<Session[]>(sessionKeys.list('/test/cwd'))!;
    expect(list.map((s) => s.id)).toEqual(['b', 'a']);
  });
});

describe('reconcileRetiredSessions', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  it('re-ids a retired placeholder to the canonical id in EVERY sessions cache (NF-3)', async () => {
    // The optimistic placeholder is keyed by the operator's selectedCwd while
    // the retire announce's cwd is optional — so the sweep must not depend on
    // matching a specific cwd key. The canonical row has not landed yet, so the
    // placeholder is RE-IDed (not dropped): the session the operator is
    // actively driving must never vanish from the rail.
    const placeholder = session({ id: 'request-uuid', title: 'Session request-' });
    queryClient.setQueryData(sessionKeys.list('/test/cwd'), [placeholder, session()]);
    queryClient.setQueryData(sessionKeys.list(null), [placeholder]);

    reconcileRetiredSessions(queryClient, { 'request-uuid': 'canonical-id' }, {});

    expect(
      queryClient.getQueryData<Session[]>(sessionKeys.list('/test/cwd'))!.map((s) => s.id)
    ).toEqual(['canonical-id', 's1']);
    expect(queryClient.getQueryData<Session[]>(sessionKeys.list(null))!.map((s) => s.id)).toEqual([
      'canonical-id',
    ]);
    const transport = createMockTransport({
      listSessions: async () => ({ sessions: [placeholder], nextCursor: null }),
    });
    const listedThroughAlias = await sessionListQueryOptions(
      { queryClient, transport },
      null
    ).queryFn();
    expect(listedThroughAlias.map((row) => row.id)).toEqual(['canonical-id']);
  });

  it('drops the retired placeholder when the canonical row already landed (duplicate)', () => {
    const placeholder = session({ id: 'request-uuid', title: 'Session request-' });
    const canonical = session({ id: 'canonical-id', title: 'Real title' });
    queryClient.setQueryData(sessionKeys.list('/test/cwd'), [canonical, placeholder]);

    reconcileRetiredSessions(queryClient, { 'request-uuid': 'canonical-id' }, {});

    expect(queryClient.getQueryData<Session[]>(sessionKeys.list('/test/cwd'))).toEqual([canonical]);
  });

  it('only processes retirements NEW since the previous reconcile', () => {
    const known = { 'old-retired': 'canonical-old' };
    queryClient.setQueryData(sessionKeys.list('/test/cwd'), [session({ id: 'old-retired' })]);

    // No new keys → untouched (an already-processed retirement is not re-swept,
    // so a cache rebuilt by a later refetch is left alone).
    const before = queryClient.getQueryData<Session[]>(sessionKeys.list('/test/cwd'));
    reconcileRetiredSessions(queryClient, known, known);
    expect(queryClient.getQueryData<Session[]>(sessionKeys.list('/test/cwd'))).toBe(before);
  });
});

describe('useGlobalSessionStream', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    useSessionListStore.setState({ sessions: {}, statuses: {}, rekeys: {} });
    resetSessionStreamBinding();
  });

  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  }

  // Regression for the connect-before-subscribe event-loss window: a frame that
  // already landed in the store BEFORE the hook mounts must still reach the cache,
  // because the hook reconciles current state after subscribing (subscribe →
  // reconcile-current → connect). If the order were connect-first or the seed were
  // skipped, this pre-existing session would never reach the cache.
  it('reconciles sessions already present in the store at mount time', () => {
    useSessionListStore.getState().applyListEvent({ type: 'session_upserted', session: session() });
    // Cache is empty until the hook mounts and reconciles the existing store state.
    expect(queryClient.getQueryData(sessionKeys.list('/test/cwd'))).toBeUndefined();

    renderHook(() => useGlobalSessionStream(), { wrapper });

    expect(queryClient.getQueryData<Session[]>(sessionKeys.list('/test/cwd'))).toEqual([session()]);
  });

  it('reflects live global-stream session_upserted / session_removed into the cache', () => {
    renderHook(() => useGlobalSessionStream(), { wrapper });

    // A session surfaced on the global stream lands in its cwd-keyed cache.
    act(() => {
      useSessionListStore
        .getState()
        .applyListEvent({ type: 'session_upserted', session: session() });
    });
    expect(queryClient.getQueryData<Session[]>(sessionKeys.list('/test/cwd'))).toEqual([session()]);

    // Removing it on the stream drops it from the cache.
    act(() => {
      useSessionListStore.getState().applyListEvent({ type: 'session_removed', sessionId: 's1' });
    });
    expect(queryClient.getQueryData<Session[]>(sessionKeys.list('/test/cwd'))).toEqual([]);
  });

  it('surfaces new sessions live and refreshes lists fetched through an alias', () => {
    const aliasKey = sessionKeys.list('/alias/cwd');
    queryClient.setQueryData<Session[]>(aliasKey, []);
    renderHook(() => useGlobalSessionStream(), { wrapper });

    const external = session({ id: 'cli-1', title: 'CLI session' });
    act(() => {
      useSessionListStore
        .getState()
        .applyListEvent({ type: 'session_upserted', session: external });
    });

    const list = queryClient.getQueryData<Session[]>(sessionKeys.list('/test/cwd'))!;
    expect(list.map((s) => s.id)).toContain('cli-1');
    expect(queryClient.getQueryState(sessionKeys.list('/test/cwd'))?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(aliasKey)?.isInvalidated).toBe(true);
  });

  it('keeps both exact rows when batched directories also need server membership', async () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() => useGlobalSessionStream(), { wrapper });
    const store = useSessionListStore.getState();
    const project = '/project';
    const subproject = '/project/sub';
    const parent = session({ id: 'parent', cwd: project });
    const child = session({ id: 'child', cwd: subproject });
    const alias = '/project-link';
    const serverLists = new Map<string, Session[]>([
      [project, [child]], // This directory is also a containing project.
      [alias, [parent]],
    ]);
    const listSessions = vi.fn(async (cwd?: string) => ({
      sessions: serverLists.get(cwd ?? '') ?? [],
      nextCursor: null,
    }));
    const transport = createMockTransport({ listSessions });
    const unsubscribers: (() => void)[] = [];
    try {
      // Consume the leading refresh so both real events share the trailing one.
      act(() => store.upsertSession(session({ id: 'first', cwd: '/elsewhere' })));
      for (const cwd of [project, subproject, alias]) {
        queryClient.setQueryData(sessionKeys.list(cwd), []);
        const observer = new QueryObserver(queryClient, {
          ...sessionListQueryOptions({ queryClient, transport }, cwd),
          staleTime: Infinity,
        });
        unsubscribers.push(observer.subscribe(() => {}));
      }
      act(() => {
        store.upsertSession(parent);
        store.upsertSession(child);
      });
      expect(listSessions).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(RECENT_REFRESH_MIN_GAP_MS);
      });

      expect(listSessions.mock.calls.flat().sort()).toEqual([alias, project, subproject].sort());
      expect(queryClient.getQueryData(sessionKeys.list(project))).toEqual([child, parent]);
      expect(queryClient.getQueryData(sessionKeys.list(subproject))).toEqual([child]);
      expect(queryClient.getQueryData(sessionKeys.list(alias))).toEqual([parent]);

      // A later, independent read can still remove a row absent from the server.
      await queryClient.refetchQueries({ queryKey: sessionKeys.list(subproject), exact: true });
      expect(queryClient.getQueryData(sessionKeys.list(subproject))).toEqual([]);
    } finally {
      for (const unsubscribe of unsubscribers) unsubscribe();
      unmount();
      queryClient.clear();
      vi.useRealTimers();
    }
  });

  it('a live retire announce re-ids the optimistic placeholder row in the cache (NF-3)', () => {
    // Real failure mode (acceptance run 20260611-145454): the first message
    // optimistically inserts a "Session <uuid>" row under the client UUID; the
    // canonical id arrives via watcher upsert as a SECOND row, and the
    // placeholder lingered as a dead duplicate until a full refetch. The retire
    // announce resolves it in place (re-id, since the canonical row has not
    // landed yet) so the rail shows exactly one row for the session throughout.
    renderHook(() => useGlobalSessionStream(), { wrapper });
    queryClient.setQueryData(sessionKeys.list('/test/cwd'), [
      session({ id: 'request-uuid', title: 'Session request-' }),
    ]);

    act(() => {
      useSessionListStore.getState().applyListEvent({
        type: 'session_status',
        sessionId: 'canonical-id',
        retiredSessionId: 'request-uuid',
        status: {
          contextUsage: null,
          cost: null,
          usage: null,
          cacheStats: null,
          model: null,
          permissionMode: 'default',
          todoCounts: null,
          runningSubagentCount: 0,
          lifecycle: 'streaming',
          lastError: null,
          limit: null,
          accountUsage: null,
        },
      });
    });

    expect(
      queryClient.getQueryData<Session[]>(sessionKeys.list('/test/cwd'))!.map((s) => s.id)
    ).toEqual(['canonical-id']);
  });
});

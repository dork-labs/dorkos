import type { Query, QueryClient } from '@tanstack/react-query';
import type { Session } from '@dorkos/shared/types';
import { predatesSessionListReset } from '../lib/session-list-reset';
import { sessionKeys } from './query-keys';

interface ListReceipt {
  session: Session | null;
  receivedAt: number;
  canonical?: string;
}

// Each directory's next successful read consumes its own stream updates. A
// later read can be fully authoritative, and evicting the query forgets them.
const receipts = new WeakMap<Query, Map<string, ListReceipt>>();

/** Remember live changes for lists that already know the row or are fetching it. */
export function noteSessionListChanges(
  queryClient: QueryClient,
  changed: ReadonlyMap<string, Session>,
  removed: ReadonlySet<string>,
  rekeys: Readonly<Record<string, string>> = {}
): void {
  const receivedAt = Date.now();
  for (const query of queryClient.getQueryCache().findAll({ queryKey: sessionKeys.listRoot })) {
    const cached = query.state.data as Session[] | undefined;
    const pending = receipts.get(query) ?? new Map<string, ListReceipt>();
    const fetching = query.state.fetchStatus === 'fetching';
    for (const [id, row] of changed) {
      if (
        fetching ||
        query.queryKey[1] === (row.cwd ?? null) ||
        pending.has(id) ||
        cached?.some((s) => s.id === id)
      ) {
        pending.set(id, { session: row, receivedAt });
      }
    }
    for (const id of removed) {
      const old = cached?.find((s) => s.id === id);
      const canonical = rekeys[id];
      if (fetching || old || pending.has(id)) {
        pending.set(id, { session: null, receivedAt, canonical });
      }
      if (old && canonical && !pending.has(canonical)) {
        const session = cached?.find((s) => s.id === canonical) ?? { ...old, id: canonical };
        pending.set(canonical, { session, receivedAt });
      }
    }
    if (pending.size) receipts.set(query, pending);
  }
}

/** Fold unobserved stream changes into one answer, leaving alias membership to the server. */
export function reconcileSessionListRead(
  queryClient: QueryClient,
  cwd: string | null,
  sessions: Session[]
): Session[] {
  const query = queryClient.getQueryCache().find({ queryKey: sessionKeys.list(cwd), exact: true });
  const pending = query && receipts.get(query);
  if (!query || !pending) return sessions;
  receipts.delete(query);
  const rows = new Map(sessions.map((row) => [row.id, row]));
  const current = [...pending].filter(
    ([, receipt]) => !predatesSessionListReset(receipt.receivedAt)
  );
  // Resolve request IDs first, even when the canonical upsert arrived earlier.
  for (const [id, { session, canonical }] of current) {
    if (session) continue;
    const retired = rows.get(id);
    rows.delete(id);
    if (canonical && retired && !rows.has(canonical))
      rows.set(canonical, { ...retired, id: canonical });
  }
  for (const [id, { session: live }] of current) {
    if (!live) continue;
    const listed = rows.get(id);
    if (!listed || listed.updatedAt <= live.updatedAt) {
      if ((live.cwd ?? null) === cwd || (listed && listed.cwd === live.cwd)) rows.set(id, live);
      else rows.delete(id);
    }
  }
  return [...rows.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** An account switch replaces the source of every directory list. */
export function forgetSessionListChanges(queryClient: QueryClient): void {
  for (const query of queryClient.getQueryCache().findAll({ queryKey: sessionKeys.listRoot })) {
    receipts.delete(query);
  }
}

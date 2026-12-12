/**
 * The person's read of the access-change ledger (spec `agent-grant-autonomy`
 * §6.2): every change agents made on the owner's apps, with the agents' own
 * reasons. Only the person's routes call this; agents get
 * `connectors.list_access_changes`, which never carries a reason.
 *
 * @module services/connectors/access/access-change-ledger
 */
import {
  and,
  connectionGrantChanges,
  connections,
  connectorProviderInstances,
  desc,
  eq,
  lt,
  or,
  type Db,
} from '@dorkos/db';
import type {
  ConnectorAccessChange,
  ConnectorAccessChangeList,
  ConnectorAccessChangeListQuery,
} from '@dorkos/shared/connector-exclusion-schemas';
import type { ConnectorAgentApproval } from '@dorkos/shared/connector-schemas';
import type { ConnectorOwnerAuthority } from '../../core/connections-lease/index.js';
import { encodePageCursor, openPageCursor, type PageKey } from '../../../lib/paging/keyset-page.js';

/** What {@link listAccessChangesForOwner} narrows by. */
interface AccessChangeFilters {
  /** One app. */
  connectionId?: string;
  /** One agent, as actor or target. */
  agentId?: string;
  /** The most rows read; 50 when left out. */
  limit?: number;
  /** One change. */
  changeId?: string;
  /** Only rows after this `[createdAt, id]`, in the list's order. */
  after?: PageKey;
}

/**
 * The owner's access changes, newest first (`createdAt`, then id: ids are
 * ULIDs, and the id breaks a tie so a page boundary never splits one time).
 *
 * @param db - Canonical connector database.
 * @param owner - The verified owner.
 * @param filters - An app, an agent (as actor or target), a page size and where to go on from.
 * @internal Exported for testing.
 */
export function listAccessChangesForOwner(
  db: Db,
  owner: ConnectorOwnerAuthority,
  filters: AccessChangeFilters = {}
): ConnectorAccessChange[] {
  const after = filters.after;
  const ownerKind = owner.kind;
  const ownerId = owner.kind === 'user' ? owner.userId : owner.installationId;
  return db
    .select({ change: connectionGrantChanges })
    .from(connectionGrantChanges)
    .innerJoin(connections, eq(connections.id, connectionGrantChanges.connectionId))
    .innerJoin(
      connectorProviderInstances,
      eq(connectorProviderInstances.id, connections.providerInstanceId)
    )
    .where(
      and(
        eq(connectorProviderInstances.ownerKind, ownerKind),
        eq(connectorProviderInstances.ownerId, ownerId),
        filters.connectionId
          ? eq(connectionGrantChanges.connectionId, filters.connectionId)
          : undefined,
        filters.changeId ? eq(connectionGrantChanges.id, filters.changeId) : undefined,
        filters.agentId
          ? or(
              eq(connectionGrantChanges.actorId, filters.agentId),
              eq(connectionGrantChanges.targetAgentId, filters.agentId)
            )
          : undefined,
        after
          ? or(
              lt(connectionGrantChanges.createdAt, after[0]),
              and(
                eq(connectionGrantChanges.createdAt, after[0]),
                lt(connectionGrantChanges.id, after[1])
              )
            )
          : undefined
      )
    )
    .orderBy(desc(connectionGrantChanges.createdAt), desc(connectionGrantChanges.id))
    .limit(filters.limit ?? 50)
    .all()
    .map(({ change }) => ({
      changeId: change.id,
      kind: change.kind,
      outcome: change.outcome,
      refusalCode: change.refusalCode,
      actorKind: change.actorKind,
      actorId: change.actorId,
      targetAgentId: change.targetAgentId,
      connectionId: change.connectionId,
      reason: change.reason,
      requestId: change.requestId,
      undoOf: change.undoOf,
      undoneBy: change.undoneBy,
      createdAt: change.createdAt,
    }));
}

/**
 * One of the owner's access changes, or `undefined` when there is no such
 * change on the owner's apps.
 *
 * @param db - Canonical connector database.
 * @param owner - The verified owner.
 * @param changeId - The ledger row.
 * @internal Exported for testing.
 */
export function findAccessChangeForOwner(
  db: Db,
  owner: ConnectorOwnerAuthority,
  changeId: string
): ConnectorAccessChange | undefined {
  return listAccessChangesForOwner(db, owner, { changeId, limit: 1 })[0];
}

/**
 * One page of the owner's access changes, newest first, cut in SQL. The cursor
 * is plain (only the owner reads this list) and bound to the filters, so a
 * cursor from another app's or agent's list is refused.
 *
 * @param db - Canonical connector database.
 * @param owner - The verified owner.
 * @param query - The filters, the cursor and the page size.
 * @param refuse - The error for a cursor this list did not give.
 */
function pageAccessChangesForOwner(
  db: Db,
  owner: ConnectorOwnerAuthority,
  query: ConnectorAccessChangeListQuery,
  refuse: () => Error
): ConnectorAccessChangeList {
  const list = JSON.stringify(['access-changes', query.connectionId ?? '', query.agentId ?? '']);
  const rows = listAccessChangesForOwner(db, owner, {
    ...(query.connectionId !== undefined && { connectionId: query.connectionId }),
    ...(query.agentId !== undefined && { agentId: query.agentId }),
    ...(query.cursor !== undefined && { after: openPageCursor(list, query.cursor, refuse) }),
    limit: query.limit + 1,
  });
  const changes = rows.slice(0, query.limit);
  const last = changes.at(-1);
  return {
    changes,
    nextCursor:
      rows.length > query.limit && last
        ? encodePageCursor(list, [last.createdAt, last.changeId])
        : null,
  };
}

/** The owner's reads of the ledger, bound to one database: what the access-change routes call. */
export interface AccessChangeReads {
  /** {@link pageAccessChangesForOwner}. */
  page(
    owner: ConnectorOwnerAuthority,
    query: ConnectorAccessChangeListQuery,
    refuse: () => Error
  ): ConnectorAccessChangeList;
  /** {@link findAccessChangeForOwner}. */
  find(owner: ConnectorOwnerAuthority, changeId: string): ConnectorAccessChange | undefined;
}

/**
 * Bind the owner's ledger reads to the connector database, so the routes never hold it.
 *
 * @param db - Canonical connector database.
 * @returns The reads the access-change routes call.
 */
export function accessChangeReads(db: Db): AccessChangeReads {
  return {
    page: (owner, query, refuse) => pageAccessChangesForOwner(db, owner, query, refuse),
    find: (owner, changeId) => findAccessChangeForOwner(db, owner, changeId),
  };
}

/**
 * Another agent's approval of one request for Read, as the request's owner sees it on the card:
 * the approver as it looked then, when, and when the person undid it. Read by the request's own
 * id through its index, never through a window of recent rows, so no number of other rows (a
 * flood of refusals, say) can hide it (Security M1 on #3575). The caller has already read the
 * request as its owner's.
 *
 * @param db - Canonical connector database.
 * @param requestId - The request.
 */
export function agentApprovalOf(db: Db, requestId: string): ConnectorAgentApproval | undefined {
  const row = db
    .select()
    .from(connectionGrantChanges)
    .where(
      and(
        eq(connectionGrantChanges.requestId, requestId),
        eq(connectionGrantChanges.kind, 'approve_read'),
        eq(connectionGrantChanges.outcome, 'applied'),
        eq(connectionGrantChanges.actorKind, 'agent')
      )
    )
    .orderBy(desc(connectionGrantChanges.createdAt))
    .limit(1)
    .get();
  if (!row) return undefined;
  const snapshot = parseSnapshot(row.actorSnapshotJson);
  const undo = row.undoneBy
    ? db
        .select({ createdAt: connectionGrantChanges.createdAt })
        .from(connectionGrantChanges)
        .where(eq(connectionGrantChanges.id, row.undoneBy))
        .get()
    : undefined;
  return {
    agentId: row.actorId,
    displayName: snapshot?.displayName ?? null,
    ...(snapshot?.color ? { color: snapshot.color } : {}),
    ...(snapshot?.icon ? { icon: snapshot.icon } : {}),
    approvedAt: row.createdAt,
    ...(undo ? { undoneAt: undo.createdAt } : {}),
  };
}

/** A stored approver snapshot, or `undefined` for none or one that doesn't read. */
function parseSnapshot(
  json: string | null
): { displayName?: string; color?: string; icon?: string } | undefined {
  if (!json) return undefined;
  try {
    const value = JSON.parse(json) as Record<string, unknown>;
    const text = (key: string) =>
      typeof value[key] === 'string' && value[key] !== '' ? (value[key] as string) : undefined;
    return { displayName: text('displayName'), color: text('color'), icon: text('icon') };
  } catch {
    return undefined;
  }
}

/**
 * {@link agentApprovalOf} as the field a request item spreads in: `{ approvedBy }`, or nothing.
 *
 * @param db - Canonical connector database.
 * @param requestId - The request.
 */
export function approvedByField(
  db: Db,
  requestId: string
): { approvedBy?: ConnectorAgentApproval } {
  const approvedBy = agentApprovalOf(db, requestId);
  return approvedBy ? { approvedBy } : {};
}

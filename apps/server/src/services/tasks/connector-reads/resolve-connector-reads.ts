/**
 * What each of a schedule's `connector-reads` requests means for its owner right now (DOR-4832),
 * and the one check that turns a person's yes into stored approvals.
 *
 * A request names an app and an operation (`linear:LINEAR_LIST_LINEAR_ISSUES`). It resolves to
 * the ONE active account of that app the schedule's agent was given, and the newest revision of
 * that operation granted on it that DorkOS classifies as a read. None, or more than one account,
 * a slug that isn't granted, or one that isn't a read, resolves to nothing, with the reason.
 *
 * Every name the card shows comes from here, out of DorkOS's own grants and catalog, never from
 * the package's file. An approval pins the exact revision the person saw and is never moved to a
 * newer one: when it stops being granted it shows as `stale`, with the newest one to approve.
 * Security's conditions, Dec 16.
 *
 * @module services/tasks/connector-reads/resolve-connector-reads
 */
import { parseConnectorReadRequest } from '@dorkos/shared/connector-read-requests';
import type {
  ApprovedConnectorRead,
  ConnectorReadMatch,
  Task,
  TaskConnectorRead,
} from '@dorkos/shared/types';
import type { ConnectorOwnerAuthority } from '../../core/connections-lease/principal-types.js';

/** One account the agent was given, as the owner's access listing shows it. */
interface AccessibleConnection {
  connectionId: string;
  toolkit: string;
  label: string;
  status: string;
}

/** One granted operation revision on an account. */
interface AccessibleOperation {
  operationRevisionId: string;
  operationSlug: string;
  toolkitVersion: string;
  capabilityClassification: string;
}

/** The owner-side connector listing this reads: `ConnectorAccessQueryService`. */
interface ConnectorReadAccess {
  /** The accounts the agent holds at least one grant on. */
  listConnections(
    owner: ConnectorOwnerAuthority,
    agentId: string
  ): Promise<{ connections: readonly AccessibleConnection[] }>;
  /** The exact revisions granted to the agent on one account. */
  listOperations(
    owner: ConnectorOwnerAuthority,
    agentId: string,
    connectionId: string
  ): Promise<{ operations: readonly AccessibleOperation[] }>;
}

/** What resolving needs: the listing and the install's owner. */
export interface ConnectorReadDeps {
  access: ConnectorReadAccess;
  owner: () => ConnectorOwnerAuthority;
}

/**
 * Resolve every request the task's file makes, in its order.
 *
 * @param deps - The owner-side listing and the owner; absent when connected apps are off.
 * @param task - The task, with its requests and approvals.
 */
export async function resolveConnectorReads(
  deps: ConnectorReadDeps | undefined,
  task: Pick<Task, 'agentId' | 'requestedConnectorReads' | 'approvedConnectorReads'>
): Promise<TaskConnectorRead[]> {
  const requests = task.requestedConnectorReads ?? [];
  if (requests.length === 0) return [];
  const grants = !task.agentId
    ? 'no_agent'
    : deps
      ? await grantsOf(deps, task.agentId)
      : 'unavailable';
  // Only approvals made for this schedule's own agent count.
  const approved = new Map(
    (task.approvedConnectorReads ?? [])
      .filter((a) => a.agentId === task.agentId)
      .map((a) => [a.request, a])
  );
  return requests.map((request) => resolveOne(request, grants, approved.get(request)));
}

/** Why an approval was refused: the read changed between what the person saw and now. */
export interface ConnectorReadApprovalRefusal {
  request: string;
}

/**
 * The approvals to store for the reads a person approved, or the first one that no longer
 * matches what DorkOS resolves now. Only a request the file makes, resolved `ready` or `stale`
 * (or already `approved`) to exactly the account and revision named, is approved.
 *
 * @param current - The task's reads, resolved now.
 * @param chosen - The account and revision the person saw for each read they approved.
 * @param kept - The task's approvals so far.
 * @param agentId - The schedule's agent, which each new approval is for.
 */
export function approveConnectorReads(
  current: readonly TaskConnectorRead[],
  chosen: readonly ConnectorReadMatch[],
  kept: readonly ApprovedConnectorRead[],
  agentId: string
):
  | { ok: true; approved: ApprovedConnectorRead[] }
  | { ok: false; refusal: ConnectorReadApprovalRefusal } {
  const byRequest = new Map(current.map((read) => [read.request, read]));
  for (const pick of chosen) {
    const read = byRequest.get(pick.request);
    const matches =
      read !== undefined &&
      read.status !== 'refused' &&
      read.connectionId === pick.connectionId &&
      read.operationRevisionId === pick.operationRevisionId;
    if (!matches) return { ok: false, refusal: { request: pick.request } };
  }
  const picked = new Set(chosen.map((pick) => pick.request));
  // Approvals for requests the file no longer makes are dropped, never carried.
  const stillRequested = kept.filter(
    (a) => byRequest.has(a.request) && !picked.has(a.request) && a.agentId === agentId
  );
  const approved = chosen.map(({ request, connectionId, operationRevisionId }) => ({
    request,
    connectionId,
    operationRevisionId,
    agentId,
  }));
  return { ok: true, approved: [...stillRequested, ...approved] };
}

/** One account and the reads granted on it, keyed by operation slug. */
interface ToolkitGrant {
  connection: AccessibleConnection;
  readsBySlug: Map<string, AccessibleOperation[]>;
  slugs: Set<string>;
}

/** The agent's grants, by app, or why none can be read. */
type Grants = Map<string, ToolkitGrant[]> | 'no_agent' | 'unavailable';

async function grantsOf(deps: ConnectorReadDeps, agentId: string): Promise<Grants> {
  const owner = deps.owner();
  let connections: readonly AccessibleConnection[];
  try {
    ({ connections } = await deps.access.listConnections(owner, agentId));
  } catch {
    // An agent the owner doesn't own, one gone from Mesh, or a listing that failed: unknown.
    return 'unavailable';
  }
  const byToolkit = new Map<string, ToolkitGrant[]>();
  for (const connection of connections) {
    if (connection.status !== 'active') continue;
    const operations = await deps.access
      .listOperations(owner, agentId, connection.connectionId)
      .then((listed) => listed.operations)
      // An account that went away between the two reads holds nothing.
      .catch((): readonly AccessibleOperation[] => []);
    const readsBySlug = new Map<string, AccessibleOperation[]>();
    for (const op of operations) {
      if (op.capabilityClassification !== 'read') continue;
      readsBySlug.set(op.operationSlug, [...(readsBySlug.get(op.operationSlug) ?? []), op]);
    }
    const slugs = new Set(operations.map((op) => op.operationSlug));
    byToolkit.set(connection.toolkit, [
      ...(byToolkit.get(connection.toolkit) ?? []),
      { connection, readsBySlug, slugs },
    ]);
  }
  return byToolkit;
}

function resolveOne(
  request: string,
  grants: Grants,
  approved: ApprovedConnectorRead | undefined
): TaskConnectorRead {
  const parsed = parseConnectorReadRequest(request);
  const base = {
    request,
    toolkit: parsed?.toolkit ?? '',
    operationSlug: parsed?.operationSlug ?? '',
  };
  if (typeof grants === 'string') return { ...base, status: 'refused', reason: grants };
  // The schema checked the shape, so a request that doesn't parse is one nothing grants.
  if (!parsed) return { ...base, status: 'refused', reason: 'not_granted' };
  const accounts = grants.get(parsed.toolkit) ?? [];
  // An approval stands while its exact account and revision are still granted as a read.
  const kept = approved && findApproved(accounts, parsed.operationSlug, approved);
  if (kept) return { ...base, status: 'approved', ...matchOf(kept.account, kept.op) };
  if (accounts.length === 0) return { ...base, status: 'refused', reason: 'no_connection' };
  if (accounts.length > 1) return { ...base, status: 'refused', reason: 'several_connections' };
  const account = accounts[0]!;
  const reads = account.readsBySlug.get(parsed.operationSlug) ?? [];
  if (reads.length === 0) {
    const reason = account.slugs.has(parsed.operationSlug) ? 'not_a_read' : 'not_granted';
    return { ...base, status: 'refused', reason };
  }
  const newest = [...reads].sort(newestFirst)[0]!;
  return { ...base, status: approved ? 'stale' : 'ready', ...matchOf(account, newest) };
}

function findApproved(
  accounts: readonly ToolkitGrant[],
  slug: string,
  approved: ApprovedConnectorRead
): { account: ToolkitGrant; op: AccessibleOperation } | null {
  const account = accounts.find((a) => a.connection.connectionId === approved.connectionId);
  const op = account?.readsBySlug
    .get(slug)
    ?.find((o) => o.operationRevisionId === approved.operationRevisionId);
  return account && op ? { account, op } : null;
}

function matchOf(account: ToolkitGrant, op: AccessibleOperation) {
  return {
    connectionId: account.connection.connectionId,
    connectionLabel: account.connection.label,
    operationRevisionId: op.operationRevisionId,
    toolkitVersion: op.toolkitVersion,
  };
}

function newestFirst(a: AccessibleOperation, b: AccessibleOperation): number {
  return (
    b.toolkitVersion.localeCompare(a.toolkitVersion) ||
    b.operationRevisionId.localeCompare(a.operationRevisionId)
  );
}

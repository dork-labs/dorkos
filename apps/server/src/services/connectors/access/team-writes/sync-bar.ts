/**
 * Whether one connection has shown that its ordinary issues don't read as synced elsewhere, worked
 * out from its saved answers (`sync-results-store.ts`) each time it is asked. While it hasn't, the
 * owner's team-writes switch is held there (`team-writes-store.ts`).
 *
 * The first time a connection gets there, the time is kept on its own row and one Activity line says
 * so, once ever. That turns nothing on: only the owner does, through the operator-only route.
 *
 * @module services/connectors/access/team-writes/sync-bar
 */
import { and, connections, eq, isNull, type ConnectorSyncResultRow, type Db } from '@dorkos/db';
import type { ActivityService } from '../../../record/activity/activity-service.js';
import { everyAgentActivityLink, serviceName } from '../../every-agent-activity.js';
import { linearIdOf } from './sync-answers.js';
import { syncResultStore } from './sync-results-store.js';

/** How many different issues with a linked pull request must read as not synced. */
const LINKED_ISSUES_NEEDED = 20;

/** Event type for a connection whose team writes the owner may now turn on. */
const TEAM_WRITES_READY_EVENT = 'connectors.team_writes_ready';

/** What a connection's saved answers add up to. Counts and service names only. */
export interface SyncBar {
  /** Whether the owner may turn team writes on. */
  readonly met: boolean;
  /** Different issues with a linked GitHub pull request that read as not synced. */
  readonly linkedIssues: number;
  /** How many of those it takes. */
  readonly linkedIssuesNeeded: number;
  /** Teams whose newest issues read as not synced. */
  readonly cleanTeams: number;
  /** Every team asked about, or waiting to be. */
  readonly teams: number;
  /** Issues and teams with no usable answer yet. */
  readonly unanswered: number;
  /** Whether any of them was ever really asked about. */
  readonly started: boolean;
  /** Issues and teams that are synced elsewhere. */
  readonly synced: number;
  /** The services those are synced with, each once. */
  readonly syncedWith: readonly string[];
}

/**
 * The part of a saved answer that counts.
 *
 * @internal Exported for testing.
 */
export type SyncBarRow = Pick<
  ConnectorSyncResultRow,
  'kind' | 'subjectId' | 'state' | 'detail' | 'pullRequestLinked'
>;

/**
 * Add up one connection's saved answers.
 *
 * @param rows - Every row of that connection, and of no other.
 * @internal Exported for testing.
 */
export function syncBarOf(rows: readonly SyncBarRow[]): SyncBar {
  const synced = rows.filter((row) => row.state === 'synced');
  const clean = rows.filter((row) => row.state === 'not-synced');
  // Anything that isn't one of the two answers counts here, so an odd row holds the bar too.
  const unanswered = rows.length - synced.length - clean.length;
  const linked = new Set(
    clean
      .filter((row) => row.kind === 'issue' && row.pullRequestLinked)
      .flatMap((row) => linearIdOf(row.subjectId) ?? [])
  );
  const teams = rows.filter((row) => row.kind === 'team').length;
  const cleanTeams = clean.filter((row) => row.kind === 'team').length;
  return {
    met:
      linked.size >= LINKED_ISSUES_NEEDED &&
      teams > 0 &&
      cleanTeams === teams &&
      synced.length === 0 &&
      unanswered === 0,
    linkedIssues: linked.size,
    linkedIssuesNeeded: LINKED_ISSUES_NEEDED,
    cleanTeams,
    teams,
    unanswered,
    started: rows.some((row) => row.detail !== 'PENDING'),
    synced: synced.length,
    syncedWith: [...new Set(synced.map((row) => row.detail))],
  };
}

/**
 * Add up one connection's saved answers as they are now. Never cached, so an answer that changes
 * counts at once. Throws when they can't be read, which its callers take as not met.
 *
 * @param db - The connector database.
 * @param connectionId - The connection.
 */
export function readSyncBar(db: Db, connectionId: string): SyncBar {
  return syncBarOf(syncResultStore(db).read(connectionId));
}

/** What a met bar is recorded through. */
export interface SyncBarRecordDeps {
  /** The connector database. */
  readonly db: Db;
  /** The Activity trail. */
  readonly activity: Pick<ActivityService, 'get' | 'tryEmit'>;
}

/**
 * Record that a connection's bar was met, unless that was done before or it isn't met now. The line
 * has one fixed id per connection, so two calls at once, or a restart, still leave one. A line that
 * couldn't be saved is written by a later call.
 *
 * @param deps - The database and the Activity trail.
 * @param connectionId - The connection.
 */
export async function recordSyncBarMet(
  { db, activity }: SyncBarRecordDeps,
  connectionId: string
): Promise<void> {
  const id = `team-writes-ready:${connectionId}`;
  if (await activity.get(id)) return;
  const bar = readSyncBar(db, connectionId);
  if (!bar.met) return;
  const live = and(eq(connections.id, connectionId), isNull(connections.removedAt));
  const { toolkit, label } = connections;
  const row = db.select({ toolkit, label }).from(connections).where(live).get();
  if (!row) return;
  db.update(connections)
    .set({ teamWritesReadyAt: new Date().toISOString() })
    .where(and(live, isNull(connections.teamWritesReadyAt)))
    .run();
  const app = `${serviceName(row.toolkit)} (${row.label})`;
  const teams = bar.teams === 1 ? '1 team' : `${bar.teams} teams`;
  await activity.tryEmit({
    id,
    actorType: 'system',
    actorLabel: 'DorkOS',
    category: 'permissions',
    eventType: TEAM_WRITES_READY_EVENT,
    resourceType: 'connection',
    resourceId: connectionId,
    resourceLabel: app,
    summary: `${app} looked clean on ${bar.linkedIssues} issues with linked pull requests and ${teams}, so agents’ issue and comment changes can now be allowed without asking`,
    linkPath: everyAgentActivityLink(connectionId),
    metadata: { connectionId, linkedIssues: bar.linkedIssues, teams: bar.teams },
  });
}

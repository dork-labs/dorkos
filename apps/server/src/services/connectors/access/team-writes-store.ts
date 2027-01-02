/**
 * A person's choice, per connected app, that agents they made may create and edit issues and
 * comments there without asking, whatever the agent read. The rule that acts on it is
 * `core/prompts/team-issue-writes.ts`.
 *
 * It is a different choice from writes back (`writes-back-store.ts`) and has its own column: the
 * other switch never turns this one on. Only a person changes it: the one writer,
 * {@link setTeamWritesConfirmed}, takes a verified owner and is reached only from the
 * person-only capability `connectors.set_writes_back` (`owner-access/write-switches.ts`).
 *
 * ## Held until DorkOS can check the account
 *
 * The switch can be turned on, and is read as on, only while {@link TeamWritesReady} says yes for
 * that connection. With no such check wired, or one that throws, the answer is no.
 *
 * ## The offer
 *
 * Once it can be turned on, the owner is asked once, under Needs you ({@link readTeamWritesOffers}).
 * Either answer is remembered: turning the switch on counts as one, so turning it off later
 * doesn't ask again.
 *
 * ## Signing in again
 *
 * The yes is for the account the owner checked. A new sign-in can land the same connection
 * somewhere else in the app, so it ends the yes, the answer to the offer and everything the check
 * learned ({@link endTeamWritesAtSignIn}). The check then starts over, and a yes that ended leaves
 * one Activity line, so the owner can see why agents ask again.
 *
 * @module services/connectors/access/team-writes-store
 */
import {
  and,
  connections,
  connectorProviderInstances,
  connectorSyncResults,
  eq,
  isNull,
  type Db,
} from '@dorkos/db';
import type {
  ConnectorTeamWrites,
  ConnectorTeamWritesCheck,
  ConnectorTeamWritesChange,
  ConnectorTeamWritesDismiss,
  ConnectorTeamWritesState,
} from '@dorkos/shared/connector-exclusion-schemas';
import type { ConnectorTeamWritesOffer } from '@dorkos/shared/connector-resource-schemas';
import { logger } from '../../../lib/logger.js';
import type { ConnectorOwnerAuthority } from '../../core/connections-lease/index.js';
import {
  everyAgentActivityLink,
  serviceName,
  type EveryAgentActivitySink,
} from '../every-agent-activity.js';
import { readAccessLevels } from '../execution/access-levels.js';
import { teamIssueWritesSupported } from './team-writes/write-rules.js';
import { readSyncBar, type SyncBar } from './team-writes/sync-bar.js';
import {
  ownedRow,
  ownerColumns,
  writesBackStore,
  WritesBackUnsupportedAppError,
  type WritesBackConnection,
  type WritesBackStore,
} from './writes-back-store.js';

/** Event type for team writes turned on or off for one connected app. */
export const TEAM_WRITES_CHANGED_EVENT = 'connectors.team_writes_changed';

/** Turning team writes on for an account DorkOS can't check yet. */
export class TeamWritesNotReadyError extends Error {
  /** The stable refusal code the owner’s door answers with. */
  readonly code = 'team_writes_not_ready';

  /** Construct the refusal. */
  constructor() {
    super('DorkOS can’t check this account yet, so agents keep asking.');
    this.name = 'TeamWritesNotReadyError';
  }
}

/**
 * Whether DorkOS can check one connection well enough for the switch to count. Answers from what
 * is saved, never by asking the app.
 */
export type TeamWritesReady = (connectionId: string) => boolean;

let readyPort: TeamWritesReady | undefined;

/**
 * Wire the per-connection ready check, once at boot. Unset, no connection is ready.
 *
 * @param next - The check, or `undefined` to drop it.
 */
export function setTeamWritesReady(next: TeamWritesReady | undefined): void {
  readyPort = next;
}

function isReady(connectionId: string): boolean {
  try {
    return readyPort?.(connectionId) === true;
  } catch (err) {
    logger.warn('[connectors] could not tell whether team writes are ready; asking as usual', {
      connectionId,
      err: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

function readTeamWrites(
  db: Db,
  owner: ConnectorOwnerAuthority,
  connectionId: string
): ConnectorTeamWrites {
  const row = ownedRow(db, owner, connectionId);
  return {
    connectionId: row.id,
    teamWritesUnasked: row.teamWritesConfirmedAt !== null,
    teamWritesConfirmedAt: row.teamWritesConfirmedAt,
    supported: teamIssueWritesSupported(row.toolkit),
    ready: isReady(row.id),
  };
}

/** What the connection's saved answers add up to, or `undefined` when they can't be read. */
function barOf(db: Db, connectionId: string): SyncBar | undefined {
  try {
    return readSyncBar(db, connectionId);
  } catch (err) {
    logger.warn('[connectors] could not read how far the team writes check has got', {
      connectionId,
      err: err instanceof Error ? err.message : String(err),
    });
    return undefined;
  }
}

/** What the check needs next. Only an agent with a Read level can ask, and only as it is used. */
function waitingFor(
  db: Db,
  connectionId: string,
  bar: SyncBar
): ConnectorTeamWritesCheck['waitingFor'] {
  if (readAccessLevels(db, connectionId).length === 0) return 'agent-with-read';
  return bar.started ? 'answers' : 'agent-use';
}

/** The owner's live accounts, with their app in lower case. */
function liveAccounts(db: Db, owner: ConnectorOwnerAuthority) {
  const { ownerKind, ownerId } = ownerColumns(owner);
  return db
    .select({
      id: connections.id,
      toolkit: connections.toolkit,
      confirmedAt: connections.teamWritesConfirmedAt,
      dismissedAt: connections.teamWritesDismissedAt,
    })
    .from(connections)
    .innerJoin(
      connectorProviderInstances,
      eq(connectorProviderInstances.id, connections.providerInstanceId)
    )
    .where(
      and(
        isNull(connections.removedAt),
        eq(connections.lifecycleState, 'connected'),
        eq(connectorProviderInstances.ownerKind, ownerKind),
        eq(connectorProviderInstances.ownerId, ownerId)
      )
    )
    .all()
    .map((row) => ({ ...row, toolkit: row.toolkit.toLowerCase() }));
}

/** Whether the owner has another account of this app connected. */
function severalOf(accounts: ReturnType<typeof liveAccounts>, toolkit: string): boolean {
  return accounts.filter((row) => row.toolkit === toolkit.toLowerCase()).length > 1;
}

/**
 * The switch as the owner's settings show it, with how far the check has got while it is held. A
 * check that can't be read is said to be unreadable, never shown as counts.
 */
function readTeamWritesState(
  db: Db,
  owner: ConnectorOwnerAuthority,
  connectionId: string
): ConnectorTeamWritesState {
  const now = readTeamWrites(db, owner, connectionId);
  const { toolkit } = ownedRow(db, owner, connectionId);
  const held = now.supported && !now.ready;
  const bar = held ? barOf(db, connectionId) : undefined;
  return {
    ...now,
    severalAccounts: severalOf(liveAccounts(db, owner), toolkit),
    check: bar
      ? {
          linkedIssues: bar.linkedIssues,
          linkedIssuesNeeded: bar.linkedIssuesNeeded,
          cleanTeams: bar.cleanTeams,
          teams: bar.teams,
          unanswered: bar.unanswered,
          waitingFor: waitingFor(db, connectionId, bar),
          synced: bar.synced,
          syncedWith: [...bar.syncedWith],
        }
      : null,
    checkUnreadable: held && !bar,
  };
}

/**
 * Which of the owner's accounts wait for an answer on turning team writes on: those it is offered
 * for, that can be turned on right now, and that the owner has not answered for. Worked out on
 * every read, so one that stops being ready stops waiting.
 *
 * @param db - The connector database.
 * @param owner - The verified connection owner.
 * @returns The offer by connection id.
 */
export function readTeamWritesOffers(
  db: Db,
  owner: ConnectorOwnerAuthority
): ReadonlyMap<string, ConnectorTeamWritesOffer> {
  const offers = new Map<string, ConnectorTeamWritesOffer>();
  for (const { id, toolkit, confirmedAt, dismissedAt } of liveAccounts(db, owner)) {
    if (confirmedAt !== null || dismissedAt !== null || !teamIssueWritesSupported(toolkit)) {
      continue;
    }
    const bar = isReady(id) ? barOf(db, id) : undefined;
    if (!bar?.met) continue;
    offers.set(id, {
      linkedIssues: bar.linkedIssues,
      teams: bar.teams,
    });
  }
  return offers;
}

/**
 * Remember that the owner answered the offer with "Not now". It turns nothing on or off, and an
 * earlier answer keeps its time.
 *
 * Only the person-only capability calls this. Never call it from anything an agent can reach.
 *
 * @param db - The connector database.
 * @param owner - The verified connection owner, as the owner’s door resolved it.
 * @param connectionId - The connection.
 * @param now - The time to stamp.
 * @throws {WritesBackConnectionNotFoundError} When the owner has no such live connection.
 * @throws {WritesBackUnsupportedAppError} For an app the switch is never offered for.
 * @internal Exported for testing.
 */
export function dismissTeamWritesOffer(
  db: Db,
  owner: ConnectorOwnerAuthority,
  connectionId: string,
  now: Date
): ConnectorTeamWritesDismiss {
  return db.transaction((tx) => {
    const row = ownedRow(tx, owner, connectionId);
    if (!teamIssueWritesSupported(row.toolkit)) throw new WritesBackUnsupportedAppError();
    const teamWritesDismissedAt = row.teamWritesDismissedAt ?? now.toISOString();
    const changed = row.teamWritesDismissedAt === null;
    if (changed) {
      tx.update(connections).set({ teamWritesDismissedAt }).where(eq(connections.id, row.id)).run();
    }
    return { connectionId: row.id, teamWritesDismissedAt, changed };
  });
}

/** Refuse to turn it on for a connection it would do nothing for. */
function assertCanTurnOn(row: { id: string; toolkit: string }): void {
  if (!teamIssueWritesSupported(row.toolkit)) throw new WritesBackUnsupportedAppError();
  if (!isReady(row.id)) throw new TeamWritesNotReadyError();
}

/**
 * Turn team writes on or off for one of the owner's connected apps. Turning it on stamps when the
 * person confirmed; turning it off clears the stamp and always works. Setting the state it already
 * has changes nothing, so an earlier confirmation keeps its time.
 *
 * Only the person-only capability calls this. Never call it from anything an agent can reach.
 *
 * @param db - The connector database.
 * @param owner - The verified connection owner, as the owner’s door resolved it.
 * @param connectionId - The connection.
 * @param on - The person's choice.
 * @param now - The time to stamp.
 * @returns What the change did, and the connection it was made on.
 * @throws {WritesBackConnectionNotFoundError} When the owner has no such live connection.
 * @throws {WritesBackUnsupportedAppError} When turning it on for an app the rule doesn't cover.
 * @throws {TeamWritesNotReadyError} When turning it on for an account that isn't ready.
 * @internal Exported for testing.
 */
export function setTeamWritesConfirmed(
  db: Db,
  owner: ConnectorOwnerAuthority,
  connectionId: string,
  on: boolean,
  now: Date
): { change: ConnectorTeamWritesChange; connection: WritesBackConnection } {
  return db.transaction((tx) => {
    const row = ownedRow(tx, owner, connectionId);
    if (on) assertCanTurnOn(row);
    const changed = (row.teamWritesConfirmedAt !== null) !== on;
    const teamWritesConfirmedAt = !on ? null : (row.teamWritesConfirmedAt ?? now.toISOString());
    if (changed) {
      // Turning it on answers the offer too, so turning it off later doesn't bring that back.
      const answered = on
        ? { teamWritesDismissedAt: row.teamWritesDismissedAt ?? now.toISOString() }
        : {};
      tx.update(connections)
        .set({ teamWritesConfirmedAt, ...answered })
        .where(eq(connections.id, row.id))
        .run();
    }
    return {
      connection: { id: row.id, toolkit: row.toolkit, label: row.label },
      change: {
        connectionId: row.id,
        teamWritesUnasked: on,
        teamWritesConfirmedAt,
        supported: teamIssueWritesSupported(row.toolkit),
        ready: isReady(row.id),
        changed,
      },
    };
  });
}

let activity: EveryAgentActivitySink | undefined;

/**
 * Wire where a yes that a sign-in ended is recorded, once at boot.
 *
 * @param next - The Activity writer, or `undefined` to drop it.
 */
export function setTeamWritesActivity(next: EveryAgentActivitySink | undefined): void {
  activity = next;
}

/** The one line for a yes a sign-in ended. Never throws: the sign-in goes on whatever happens. */
function recordEndedAtSignIn(connection: WritesBackConnection): void {
  const app = `${serviceName(connection.toolkit)} (${connection.label})`;
  const failed = (err: unknown) =>
    logger.warn('[connectors] could not record that a sign-in turned team writes off', {
      connectionId: connection.id,
      err: err instanceof Error ? err.message : String(err),
    });
  try {
    const written = activity?.emit({
      actorType: 'system',
      actorLabel: 'DorkOS',
      category: 'permissions',
      eventType: TEAM_WRITES_CHANGED_EVENT,
      resourceType: 'connection',
      resourceId: connection.id,
      resourceLabel: app,
      summary: `Agents you made ask again before changing issues and comments in ${app}, because it was signed in to again`,
      linkPath: everyAgentActivityLink(connection.id),
      metadata: {
        connectionId: connection.id,
        teamWritesUnasked: false,
        reason: 'signed_in_again',
      },
    });
    void Promise.resolve(written).catch(failed);
  } catch (err) {
    failed(err);
  }
}

/**
 * Forget the owner's yes, their answer to the offer, and every saved sync answer of a connection
 * that is being signed in to again. It only takes power away. A token refresh is not a sign-in.
 *
 * @param db - The connector database.
 * @param connectionId - The connection the sign-in landed on.
 */
export function endTeamWritesAtSignIn(db: Db, connectionId: string): void {
  const ended = db.transaction((tx) => {
    const row = tx.select().from(connections).where(eq(connections.id, connectionId)).get();
    tx.update(connections)
      .set({ teamWritesConfirmedAt: null, teamWritesDismissedAt: null })
      .where(eq(connections.id, connectionId))
      .run();
    tx.delete(connectorSyncResults)
      .where(eq(connectorSyncResults.connectionId, connectionId))
      .run();
    return row?.teamWritesConfirmedAt ? row : undefined;
  });
  if (ended) recordEndedAtSignIn(ended);
}

/** Both of a person's per-app switches about unasked writes: what the owner’s door calls. */
export interface ConnectionWriteSwitches extends WritesBackStore {
  /** Throw what {@link setTeamWritesConfirmed} would for turning it on, and change nothing. */
  assertTeamWritesCanTurnOn(owner: ConnectorOwnerAuthority, connectionId: string): void;
  /** The switch, with what holds it and how far the check has got: what the settings show. */
  readTeamWritesState(
    owner: ConnectorOwnerAuthority,
    connectionId: string
  ): ConnectorTeamWritesState;
  /** {@link dismissTeamWritesOffer}: "Not now", from the person-only capability. */
  dismissTeamWritesOffer(
    owner: ConnectorOwnerAuthority,
    connectionId: string,
    now: Date
  ): ConnectorTeamWritesDismiss;
  /** {@link setTeamWritesConfirmed}: the switch's one writer. */
  setTeamWritesConfirmed(
    owner: ConnectorOwnerAuthority,
    connectionId: string,
    on: boolean,
    now: Date
  ): ReturnType<typeof setTeamWritesConfirmed>;
}

/**
 * Bind both switches to the connector database, so the owner’s door never holds it.
 *
 * @param db - The connector database.
 * @returns The store the owner’s door calls.
 */
export function connectionWriteSwitches(db: Db): ConnectionWriteSwitches {
  return {
    ...writesBackStore(db),
    assertTeamWritesCanTurnOn: (owner, connectionId) =>
      assertCanTurnOn(ownedRow(db, owner, connectionId)),
    readTeamWritesState: (owner, connectionId) => readTeamWritesState(db, owner, connectionId),
    dismissTeamWritesOffer: (owner, connectionId, now) =>
      dismissTeamWritesOffer(db, owner, connectionId, now),
    setTeamWritesConfirmed: (owner, connectionId, on, now) =>
      setTeamWritesConfirmed(db, owner, connectionId, on, now),
  };
}

/**
 * The app a connection belongs to, lower-case, removed ones included, or `undefined` when there is
 * no such connection.
 *
 * @param db - The connector database.
 * @param connectionId - The connection.
 */
export function appOfConnection(db: Db, connectionId: string): string | undefined {
  return db
    .select({ toolkit: connections.toolkit })
    .from(connections)
    .where(eq(connections.id, connectionId))
    .get()
    ?.toolkit.toLowerCase();
}

/**
 * Whether a connection's switch is held: not ready, whatever the person confirmed before. While it
 * is, DorkOS keeps learning about the account (`team-writes/quiet-checks.ts`), so one that stopped
 * being ready can become ready again. What can't be read reads as held.
 *
 * @param connectionId - The connection.
 */
export function teamWritesHeld(connectionId: string): boolean {
  return !isReady(connectionId);
}

/**
 * Whether team writes count as on for a connection, as the connector preflight reads it for a call
 * it has already authorized. Fails closed: an app the rule doesn't cover, a connection that isn't
 * ready, a removed or missing one, or a failed read answers `false`, so the write asks.
 *
 * @param db - The connector database.
 * @param connectionId - The connection the preflight just checked.
 */
export function teamWritesConfirmedFor(db: Db, connectionId: string): boolean {
  try {
    const row = db
      .select({ at: connections.teamWritesConfirmedAt, toolkit: connections.toolkit })
      .from(connections)
      .where(and(eq(connections.id, connectionId), isNull(connections.removedAt)))
      .get();
    if (!row || row.at === null || !teamIssueWritesSupported(row.toolkit)) return false;
    return isReady(connectionId);
  } catch (err) {
    logger.warn('[connectors] could not read whether team writes are on; asking as usual', {
      connectionId,
      err: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

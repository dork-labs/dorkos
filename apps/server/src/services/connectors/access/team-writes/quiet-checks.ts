/**
 * Learns by itself whether a connection's issues are synced elsewhere, while the owner's team-writes
 * switch is held there. After an agent's own call on Linear succeeded, it asks Linear once about the
 * issue, and after a write about the team too, and saves the answer (`sync-results-store.ts`). The
 * saved answers say when the switch stops being held (`sync-bar.ts`); the first time, that is
 * recorded from here. Once it isn't held, nothing more is asked.
 *
 * - **It can't touch the call.** `note` runs after the call was answered, does a few small database
 *   reads and writes, and returns. The asking happens later, a failure ends in a saved code, and
 *   nothing here marks a turn, asks a person or reaches a model.
 * - **A write always leaves a row.** Its rows are saved as unanswered before anything is asked, so a
 *   crash, a stop or a full queue still shows as missing.
 * - **Each issue and team once.** One already answered is not asked about again. One that can't tell
 *   is tried again when its connection is next used, after a pause. One that was never sent, as when
 *   the agent's turn ended first, stays waiting: the next call asks it, under its own access.
 * - **Only an agent with Read asks.** A check needs the calling agent's own Read level. One without
 *   it asks nothing: its read leaves no row, and its write's row waits for an agent that can.
 * - **It stays small.** One check at a time per connection, a few in all, a bounded queue that drops
 *   the newest work, and no timer that keeps the process alive.
 *
 * @module services/connectors/access/team-writes/quiet-checks
 */
import { connectorOperationRevisions, eq } from '@dorkos/db';
import { logger } from '../../../../lib/logger.js';
import {
  LACKS_READ_CODES,
  type LinearQueryAuthorization,
} from '../../execution/linear-query/linear-query-authorization.js';
import { teamWritesHeld } from '../team-writes-store.js';
import { savedIdOf, subjectsOfCall } from './call-subjects.js';
import { recordSyncBarMet, type SyncBarRecordDeps } from './sync-bar.js';
import { linearIdOf, type SyncResult, type SyncSubject } from './sync-answers.js';
import { readSyncResult, type SyncCheckCaller, type SyncCheckDeps } from './sync-check.js';
import { syncResultStore } from './sync-results-store.js';
import type { QuietSyncChecks } from './team-write-run.js';

/** How much the checks may do, and how fast. */
export interface QuietCheckBounds {
  /** Checks waiting, over all connections. One more is dropped. */
  readonly queued: number;
  /** Connections asked at once. Each is asked one thing at a time. */
  readonly atOnce: number;
  /** The rest between two checks on one connection. */
  readonly gapMs: number;
  /** The wait before each further attempt after a timeout or a lost connection. */
  readonly retryWaitsMs: readonly number[];
  /** How long a row that can't tell rests before it is tried again. */
  readonly restMs: number;
  /** How many resting rows one call may bring back. */
  readonly triedAgain: number;
}

const BOUNDS: QuietCheckBounds = {
  queued: 100,
  atOnce: 3,
  gapMs: 2_000,
  retryWaitsMs: [5_000, 20_000],
  restMs: 60 * 60_000,
  triedAgain: 3,
};

/** How many short names are remembered with the id Linear gave for them. */
const MAX_NAMES = 1_000;

/** The codes that say no answer came, rather than that one said no: worth a quick second try. */
const NO_ANSWER_CODES: ReadonlySet<string> = new Set([
  'TIMED_OUT',
  'PROVIDER_PRECHECK_FAILED',
  'PROVIDER_OUTCOME_UNKNOWN',
  'PROVIDER_TRANSPORT_OUTCOME_UNKNOWN',
  'MANAGED_EXECUTION_OUTCOME_UNKNOWN',
]);

/** The codes that say the caller's turn or access changed before anything was sent to Linear. */
const NOT_SENT_CODES: ReadonlySet<string> = new Set([
  'CONNECTOR_PRINCIPAL_CHANGED',
  'CONNECTOR_AUTHORITY_CHANGED',
  'AUTHORITY_CHANGED_BEFORE_DISPATCH',
]);

/** What the quiet checks run through. */
export interface QuietCheckDeps extends SyncCheckDeps, SyncBarRecordDeps {
  /** As for any check, and says beforehand when the caller holds no Read level. */
  readonly authorization: SyncCheckDeps['authorization'] &
    Pick<LinearQueryAuthorization, 'lacksRead'>;
}

/** One thing waiting to be asked about, or being asked about now. */
interface Check {
  readonly caller: SyncCheckCaller;
  readonly subject: SyncSubject;
  /**
   * Whether the issue's own team is checked too. Only a read's first check leaves it out: a row that
   * was there before may be a write's, and nothing on it says so.
   */
  withTeam: boolean;
}

const keyOf = (connectionId: string, { kind, id }: SyncSubject) => `${connectionId} ${kind} ${id}`;

/**
 * The quiet checks over one connector database.
 *
 * @param deps - The query authorization, the broker, the database and the Activity trail.
 * @param over - Bounds to use instead of the usual ones, for tests.
 */
export function quietSyncChecks(
  deps: QuietCheckDeps,
  over: Partial<QuietCheckBounds> = {}
): QuietSyncChecks {
  const bounds = { ...BOUNDS, ...over };
  const store = syncResultStore(deps.db);
  const queue: Check[] = [];
  /** Every check that is waiting or running, by {@link keyOf}. */
  const open = new Map<string, Check>();
  /** The connections being asked, or resting after it. */
  const busy = new Set<string>();
  /** The id Linear gave for a short name or key, by {@link keyOf}. */
  const ownIds = new Map<string, string>();
  const timers = new Set<NodeJS.Timeout>();
  let running = 0;
  let stopped = false;

  const say = (code: string, connectionId: string) =>
    logger.info('[connectors] a quiet sync check left something out', { connectionId, code });

  /** Run one step that touches the database; a failure is a code in the log and `undefined`. */
  function attempt<T>(code: string, connectionId: string, step: () => T): T | undefined {
    try {
      return step();
    } catch {
      say(code, connectionId);
      return undefined;
    }
  }

  function later(ms: number, run: () => void): void {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timer.unref();
    timers.add(timer);
  }

  /** The subject by Linear's own id, when it is known, so it is never asked about twice. */
  function byOwnId(connectionId: string, { kind, id }: SyncSubject): SyncSubject {
    const saved = savedIdOf(kind, id) ?? id;
    return { kind, id: ownIds.get(keyOf(connectionId, { kind, id: saved })) ?? saved };
  }

  function remember(connectionId: string, subject: SyncSubject, own: string | undefined): void {
    if (!own || linearIdOf(subject.id)) return;
    const [oldest] = ownIds.keys();
    if (ownIds.size >= MAX_NAMES && oldest !== undefined) ownIds.delete(oldest);
    ownIds.set(keyOf(connectionId, subject), own);
  }

  function enqueue(caller: SyncCheckCaller, subject: SyncSubject, withTeam: boolean): void {
    const key = keyOf(caller.connectionId, subject);
    const already = open.get(key);
    if (already) {
      already.withTeam ||= withTeam;
      return;
    }
    // It could only fail, and the failure would make the row rest for an agent that can ask.
    if (deps.authorization.lacksRead(caller.principal, caller.connectionId)) return;
    if (queue.length >= bounds.queued) return say('QUEUE_FULL', caller.connectionId);
    const check = { caller, subject, withTeam };
    open.set(key, check);
    queue.push(check);
  }

  /** Ask about one thing unless it is answered already, saving a write's row first. */
  function want(caller: SyncCheckCaller, named: SyncSubject, write: boolean): void {
    const { connectionId } = caller;
    const subject = byOwnId(connectionId, named);
    const row = attempt('ROW_NOT_READ', connectionId, () => store.find(connectionId, subject));
    if (row && row.state !== 'cant-tell') {
      // Nothing left to ask about the issue, but a write still counts for the team it is in.
      if (write && row.teamId) want(caller, { kind: 'team', id: row.teamId }, write);
      return;
    }
    if (write) attempt('ROW_NOT_SAVED', connectionId, () => store.pending(connectionId, subject));
    const restedAt = row?.checkedAt ? Date.parse(row.checkedAt) + bounds.restMs : 0;
    // One still being asked about is not asked again, but it learns that a write is waiting on it.
    if (restedAt <= Date.now() || open.has(keyOf(connectionId, subject))) {
      enqueue(caller, subject, write || row !== undefined);
    }
  }

  /** Bring back a few rows that can't tell and have rested long enough. */
  function tryAgain(caller: SyncCheckCaller): void {
    const { connectionId } = caller;
    const before = new Date(Date.now() - bounds.restMs).toISOString();
    // Rows already waiting here are found too, so as many more are read.
    const rows = attempt('ROWS_NOT_READ', connectionId, () =>
      store.unanswered(connectionId, before, bounds.triedAgain + open.size)
    );
    const subjects = (rows ?? []).map(({ kind, subjectId }) => ({ kind, id: subjectId }));
    subjects
      .filter((subject) => !open.has(keyOf(connectionId, subject)))
      .slice(0, bounds.triedAgain)
      .forEach((subject) => enqueue(caller, subject, true));
  }

  /** Record that the bar was met, if it is and nobody did yet. A failure is tried again later. */
  function recordIfMet(connectionId: string): void {
    recordSyncBarMet(deps, connectionId).catch(() => say('READY_NOT_RECORDED', connectionId));
  }

  /** Save one answer. The team's row comes first, so a write's team is never lost in between. */
  function settle({ caller, subject, withTeam }: Check, result: SyncResult): void {
    const { connectionId } = caller;
    const { id, teamId } = result;
    // A row already waiting under Linear's own id may be a write's, left by an agent without Read.
    const waiting = () =>
      id !== undefined &&
      id !== subject.id &&
      attempt('ROW_NOT_READ', connectionId, () => store.find(connectionId, { ...subject, id }))
        ?.state === 'cant-tell';
    if (teamId && (withTeam || waiting())) want(caller, { kind: 'team', id: teamId }, true);
    attempt('ANSWER_NOT_SAVED', connectionId, () => {
      if (store.save(connectionId, subject, result)) remember(connectionId, subject, result.id);
    });
    recordIfMet(connectionId);
  }

  /**
   * Ask about one thing, again after a while when no answer came, and save each answer.
   *
   * @returns Whether the last try got as far as Linear.
   */
  async function run(check: Check): Promise<boolean> {
    const { caller, subject } = check;
    for (const wait of [...bounds.retryWaitsMs, undefined]) {
      const result = await readSyncResult(deps, caller, subject);
      if (stopped) return true;
      const code = result.answer.state === 'cant-tell' ? result.answer.code : '';
      if (NOT_SENT_CODES.has(code)) {
        // Nothing was asked, so the row neither changes nor rests; a new one only shows as waiting.
        attempt('ROW_NOT_SAVED', caller.connectionId, () =>
          store.pending(caller.connectionId, subject)
        );
        return false;
      }
      // Read was taken away since it was queued. A write's row is there already; a read leaves none.
      // Asked again, so the same code from the app itself is an answer like any other.
      if (
        LACKS_READ_CODES.has(code) &&
        deps.authorization.lacksRead(caller.principal, caller.connectionId)
      ) {
        return false;
      }
      settle(check, result);
      if (!NO_ANSWER_CODES.has(code) || wait === undefined) return true;
      await new Promise<void>((resolve) => later(wait, resolve));
    }
    return true;
  }

  function startWaiting(): void {
    while (!stopped && running < bounds.atOnce) {
      const next = queue.findIndex(({ caller }) => !busy.has(caller.connectionId));
      if (next === -1) return;
      const [check] = queue.splice(next, 1);
      if (!check) return;
      const { connectionId } = check.caller;
      // The answer before this one may have been the last one needed.
      if (teamWritesHeld(connectionId)) start(check);
      else open.delete(keyOf(connectionId, check.subject));
    }
  }

  function start(check: Check): void {
    const { connectionId } = check.caller;
    busy.add(connectionId);
    running += 1;
    const done = (sent: boolean) => {
      open.delete(keyOf(connectionId, check.subject));
      running -= 1;
      if (stopped) return;
      // The rest spares Linear, so a check that never left takes none.
      later(sent ? bounds.gapMs : 0, () => {
        busy.delete(connectionId);
        startWaiting();
      });
      startWaiting();
    };
    run(check).then(done, () => {
      say('NOT_FINISHED', connectionId);
      done(true);
    });
  }

  return {
    note({ connectionId, operationRevisionId, principal, data, arguments: sent }) {
      if (stopped) return;
      const { toolkit, operationSlug } = connectorOperationRevisions;
      const ran = deps.db
        .select({ toolkit, slug: operationSlug })
        .from(connectorOperationRevisions)
        .where(eq(connectorOperationRevisions.id, operationRevisionId))
        .get();
      const about = ran && subjectsOfCall({ ...ran, arguments: sent, data });
      if (!about) return;
      // Nothing left to learn, but the record of getting there may still be missing.
      if (!teamWritesHeld(connectionId)) return later(0, () => recordIfMet(connectionId));
      const caller = { principal, connectionId };
      if (about.unnamed) say('NOT_NAMED', connectionId);
      for (const subject of about.subjects) want(caller, subject, about.write);
      later(0, () => {
        tryAgain(caller);
        startWaiting();
      });
    },
    stop() {
      stopped = true;
      queue.length = 0;
      open.clear();
      timers.forEach(clearTimeout);
      timers.clear();
    },
  };
}

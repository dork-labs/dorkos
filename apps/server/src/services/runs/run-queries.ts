/**
 * The run store's plain reads of the `turn_runs` table, kept out of
 * `run-store.ts`, which stays under the size rule. Each takes the database and
 * whatever the store would have read from its own options; none writes. The
 * turn usage ledger's grouped read joins its rows to the runs here, the one
 * place besides `turn-usage/turn-usage-store.ts` that reads `turn_usage`.
 *
 * @module services/runs/run-queries
 */
import {
  and,
  desc,
  eq,
  extensionStartIntents,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  ne,
  sessionStartedBy,
  sql,
  turnRuns,
  turnUsage,
  LIVE_TURN_RUN_STATUSES,
  type Db,
  type SQL,
} from '@dorkos/db';
import type { TurnUsageGroup, TurnUsageGrouping, TurnUsageQuery } from '@dorkos/shared/turn-port';
import { toRun } from './run-rows.js';
import type { RunStoreOptions, TurnRun } from './run-types.js';

/** Only one chat's rows, when a chat is given. */
const inChat = (chatKey: string | undefined) =>
  chatKey !== undefined ? [eq(turnRuns.sessionId, chatKey)] : [];

/** Whether any attempt occupies the exact chat key in the supplied transaction. */
export function hasRunForKey(tx: Pick<Db, 'select'>, chatKey: string): boolean {
  return !!tx
    .select({ id: turnRuns.id })
    .from(turnRuns)
    .where(eq(turnRuns.sessionId, chatKey))
    .get();
}

/** A chat's stored rows in sequence order, using exactly the given key. */
export function selectRunsForChat(db: Db, chatKey: string): TurnRun[] {
  return db
    .select()
    .from(turnRuns)
    .where(eq(turnRuns.sessionId, chatKey))
    .orderBy(turnRuns.chatSeq)
    .all()
    .map(toRun);
}

/** What every device is shown of a chat (§4.6). */
export interface ShownRuns {
  /** Its waiting and live runs, oldest first. */
  open: TurnRun[];
  /** The run that ended last. */
  lastEnded?: TurnRun;
  /** Whether a later run continues that one. */
  continued: boolean;
  /** Its newest run, when that run was cancelled before it started. */
  lastCancelled?: TurnRun;
}

/**
 * What every device is shown of a chat, using exactly the given key.
 *
 * @param db - The database.
 * @param chatKey - The chat's canonical key.
 */
export function selectShownRuns(db: Db, chatKey: string): ShownRuns {
  const newest = (...where: SQL[]) =>
    db
      .select()
      .from(turnRuns)
      .where(and(eq(turnRuns.sessionId, chatKey), ...where))
      .orderBy(desc(turnRuns.chatSeq))
      .limit(1)
      .get();
  const open = db
    .select()
    .from(turnRuns)
    .where(
      and(
        eq(turnRuns.sessionId, chatKey),
        inArray(turnRuns.status, ['queued', ...LIVE_TURN_RUN_STATUSES])
      )
    )
    .orderBy(turnRuns.chatSeq)
    .all()
    .map(toRun);
  const last = newest();
  const lastCancelled = last?.status === 'cancelled' ? { lastCancelled: toRun(last) } : {};
  const ended = newest(inArray(turnRuns.status, ['ended', 'settled']));
  if (!ended) return { open, continued: false, ...lastCancelled };
  const next = db
    .select({ id: turnRuns.id })
    .from(turnRuns)
    .where(eq(turnRuns.continuesRunId, ended.id))
    .get();
  return { open, lastEnded: toRun(ended), continued: next !== undefined, ...lastCancelled };
}

/** Every run that waits to start (`queued`), oldest first. */
export function selectWaitingRuns(db: Db): TurnRun[] {
  return db
    .select()
    .from(turnRuns)
    .where(eq(turnRuns.status, 'queued'))
    .orderBy(turnRuns.createdAt)
    .all()
    .map(toRun);
}

/** Read the owned original start and title by the scope/chat index. */
export function selectOpeningStart(db: Db, spaceId: string, sessionId: string) {
  return db
    .select({ runId: extensionStartIntents.runId, title: sessionStartedBy.title })
    .from(extensionStartIntents)
    .leftJoin(
      sessionStartedBy,
      and(
        eq(sessionStartedBy.sessionId, extensionStartIntents.sessionId),
        eq(sessionStartedBy.extensionId, extensionStartIntents.extensionId),
        eq(sessionStartedBy.kind, 'extension'),
        eq(sessionStartedBy.carried, false)
      )
    )
    .where(
      and(
        eq(extensionStartIntents.spaceId, spaceId),
        eq(extensionStartIntents.sessionId, sessionId),
        sql`${extensionStartIntents.state} <> 'revoked'`
      )
    )
    .get();
}

/** A scoped miss permits legacy handling only if this exact run has no saved intent. */
export function selectStartOwner(
  db: Db,
  read: RunStoreOptions['extensionStarts'],
  run: Pick<TurnRun, 'id' | 'origin'>
) {
  if (run.origin?.kind !== 'extension-start') return undefined;
  const source = read?.();
  const original = source?.get(run.id);
  if (source && original) return { source, original };
  // Check existence by primary key only. Never load another space's offer.
  const kept = db
    .select({ id: extensionStartIntents.runId })
    .from(extensionStartIntents)
    .where(eq(extensionStartIntents.runId, run.id))
    .get();
  return kept ? ('unowned' as const) : undefined;
}

/** Read an ended original directly from this space's two pending intent indexes. */
export function selectEndedPendingExtensionStop(db: Db, spaceId: string, chatKey: string) {
  const ownPending = (pending: SQL) =>
    db
      .select({ run: turnRuns })
      .from(extensionStartIntents)
      .innerJoin(turnRuns, eq(turnRuns.id, extensionStartIntents.runId))
      .where(
        and(
          eq(extensionStartIntents.spaceId, spaceId),
          pending,
          eq(turnRuns.sessionId, chatKey),
          eq(turnRuns.openedBy, 'caller'),
          eq(turnRuns.attempt, extensionStartIntents.attempt),
          isNull(turnRuns.continuesRunId),
          inArray(turnRuns.status, ['ended', 'settled'])
        )
      )
      .orderBy(desc(turnRuns.chatSeq))
      .limit(1)
      .get()?.run;
  const retiring = ownPending(eq(extensionStartIntents.state, 'retiring'));
  const stopping = ownPending(isNotNull(extensionStartIntents.pendingStopAt));
  const latest =
    stopping && (!retiring || stopping.chatSeq > retiring.chatSeq) ? stopping : retiring;
  return latest ? toRun(latest) : undefined;
}

/** This boot's live runs, for a single chat or all chats. */
export function selectOwnLiveRuns(db: Db, epoch: string, chatKey?: string): TurnRun[] {
  return db
    .select()
    .from(turnRuns)
    .where(
      and(
        inArray(turnRuns.status, [...LIVE_TURN_RUN_STATUSES]),
        eq(turnRuns.ownerEpoch, epoch),
        ...inChat(chatKey)
      )
    )
    .all()
    .map(toRun);
}

/**
 * Every chat's live run, oldest first.
 *
 * @param db - The database.
 */
export function selectLiveRuns(db: Db): TurnRun[] {
  return db
    .select()
    .from(turnRuns)
    .where(inArray(turnRuns.status, [...LIVE_TURN_RUN_STATUSES]))
    .orderBy(turnRuns.createdAt)
    .all()
    .map(toRun);
}

/**
 * Rowless `queued` runs with no open start: handed over through the turn
 * port, the space side holds their words (§4.7), so with no open start they
 * are stranded. The store then drops the ones this process still holds.
 *
 * @param db - The database.
 * @param chatKey - Only this chat's, when given.
 */
export function selectRowlessWithoutStart(db: Db, chatKey?: string): TurnRun[] {
  return db
    .select()
    .from(turnRuns)
    .where(
      and(
        eq(turnRuns.status, 'queued'),
        isNull(turnRuns.queueMessageId),
        sql`NOT EXISTS (SELECT 1 FROM "turn_effects" AS "start" WHERE "start"."run_id" =
          ${turnRuns.id} AND "start"."kind" = 'start_turn' AND "start"."state" IN ('pending', 'leased'))`,
        ...inChat(chatKey)
      )
    )
    .all()
    .map(toRun);
}

/**
 * Live runs another boot of this home owned whose lease has run out (§7.1).
 * A run another computer owns (`host:`) is never one: its lease is counted on
 * the home's steady clock and lost contact ends it (`space-computer-contract`
 * §6.5), so a home restart never ends it as `process_died`.
 *
 * @param db - The database.
 * @param epoch - This boot's epoch.
 * @param now - Now, epoch ms.
 * @param chatKey - Only this chat's, when given.
 */
export function selectForeignExpired(
  db: Db,
  epoch: string,
  now: number,
  chatKey?: string
): TurnRun[] {
  return db
    .select()
    .from(turnRuns)
    .where(
      and(
        inArray(turnRuns.status, [...LIVE_TURN_RUN_STATUSES]),
        ne(turnRuns.ownerEpoch, epoch),
        sql`${turnRuns.ownerEpoch} NOT LIKE 'host:%'`,
        lt(turnRuns.leaseUntil, now),
        ...inChat(chatKey)
      )
    )
    .all()
    .map(toRun);
}

/**
 * This boot's runs that are `started` or `running`.
 *
 * @param db - The database.
 * @param epoch - This boot's epoch.
 */
export function selectOwnTurnsRunning(db: Db, epoch: string): TurnRun[] {
  return db
    .select()
    .from(turnRuns)
    .where(
      and(
        eq(turnRuns.ownerEpoch, epoch),
        inArray(turnRuns.status, ['started', 'running']),
        isNotNull(turnRuns.ownerEpoch)
      )
    )
    .all()
    .map(toRun);
}

/** The turn usage columns a group totals. */
type UsageTotal =
  | 'inputTokens'
  | 'outputTokens'
  | 'cacheReadTokens'
  | 'cacheCreationTokens'
  | 'costUsd'
  | 'durationMs'
  | 'toolCalls';

/** The SQL that names a turn row's agent: the run's own, else its folder's. */
const usageAgent = sql<string | null>`coalesce(${turnRuns.agentId}, ${turnRuns.folderAgentId})`;

/**
 * The SQL that names a turn usage row's group, by grouping. A day is cut on
 * the reader's clock: `utcOffsetMinutes` is added to UTC first.
 */
function usageGroupKey(groupBy: TurnUsageGrouping, utcOffsetMinutes = 0): SQL<string | null> {
  switch (groupBy) {
    case 'agent':
      return usageAgent;
    case 'chat':
      return sql<string | null>`${turnRuns.sessionId}`;
    case 'model':
      return sql<string | null>`${turnUsage.model}`;
    case 'runtime':
      return sql<string | null>`${turnUsage.runtime}`;
    case 'day': {
      // A whole number of minutes, so the modifier is never built from caller text.
      const shift = `${Math.trunc(utcOffsetMinutes) >= 0 ? '+' : ''}${Math.trunc(utcOffsetMinutes)} minutes`;
      return sql<string | null>`strftime('%Y-%m-%d', ${turnUsage.createdAt}, ${shift})`;
    }
  }
}

/**
 * The turn usage rows a read counts: in its window, in its chats when it
 * names some, and of its agent and model when it names them.
 */
function usageWindow(
  query: Pick<TurnUsageQuery, 'from' | 'to' | 'onlyChats' | 'agentId' | 'model'>
): SQL | undefined {
  return and(
    gte(turnUsage.createdAt, query.from),
    lt(turnUsage.createdAt, query.to),
    // One bound value however many chats: an IN list of one per chat could pass SQLite's cap.
    ...(query.onlyChats
      ? [
          sql`${turnRuns.sessionId} IN (SELECT value FROM json_each(${JSON.stringify([...query.onlyChats])}))`,
        ]
      : []),
    ...(query.agentId !== undefined ? [sql`${usageAgent} = ${query.agentId}`] : []),
    ...(query.model !== undefined ? [eq(turnUsage.model, query.model)] : [])
  );
}

/**
 * The turn usage ledger's turns in a window, grouped and totalled, biggest
 * cost first (DOR-5015). The one place `turn_usage` meets `turn_runs`: the
 * agent and the chat are read from the run row, never copied into the ledger.
 *
 * @param db - The database.
 * @param query - The grouping, the window, for an agent caller its chats, and the page.
 */
export function selectTurnUsageGroups(
  db: Db,
  query: TurnUsageQuery
): (Omit<TurnUsageGroup, 'name' | 'removed' | 'agentName'> & { agentId: string | null })[] {
  if (query.onlyChats?.size === 0) return [];
  const key = usageGroupKey(query.groupBy, query.utcOffsetMinutes);
  const sum = (column: (typeof turnUsage)[UsageTotal]) =>
    sql<number>`coalesce(sum(${column}), 0)`.mapWith(Number);
  // No limit asked is every group: SQLite takes no OFFSET without a LIMIT.
  const limit = query.limit ?? Number.MAX_SAFE_INTEGER;
  return db
    .select({
      key,
      turns: sql<number>`count(*)`.mapWith(Number),
      unpricedTurns:
        sql<number>`coalesce(sum(case when ${turnUsage.costUsd} is null then 1 else 0 end), 0)`.mapWith(
          Number
        ),
      inputTokens: sum(turnUsage.inputTokens),
      outputTokens: sum(turnUsage.outputTokens),
      cacheReadTokens: sum(turnUsage.cacheReadTokens),
      cacheCreationTokens: sum(turnUsage.cacheCreationTokens),
      costUsd: sum(turnUsage.costUsd),
      durationMs: sum(turnUsage.durationMs),
      toolCalls: sum(turnUsage.toolCalls),
      // A chat's agent and its first turn, so a chat with no title can still be told apart.
      agentId: query.groupBy === 'chat' ? sql<string | null>`max(${usageAgent})` : sql<null>`null`,
      startedAt:
        query.groupBy === 'chat'
          ? sql<
              string | null
            >`(select min(r2.created_at) from turn_runs r2 where r2.session_id = ${turnRuns.sessionId})`
          : sql<null>`null`,
    })
    .from(turnUsage)
    .leftJoin(turnRuns, eq(turnRuns.id, turnUsage.runId))
    .where(usageWindow(query))
    .groupBy(key)
    .orderBy(desc(sql`coalesce(sum(${turnUsage.costUsd}), 0)`), key)
    .limit(limit)
    .offset(query.offset ?? 0)
    .all();
}

/**
 * The chats with turns in the ledger in a window, for a caller's visibility check.
 *
 * @param db - The database.
 * @param from - ISO 8601, inclusive.
 * @param to - ISO 8601, exclusive.
 */
export function selectTurnUsageChats(db: Db, from: string, to: string): string[] {
  return db
    .selectDistinct({ chat: turnRuns.sessionId })
    .from(turnUsage)
    .innerJoin(turnRuns, eq(turnRuns.id, turnUsage.runId))
    .where(usageWindow({ from, to }))
    .all()
    .map((row) => row.chat);
}

/** A run's frozen level and marks, its starting mark, and its helpers' metering (C11-3). */
interface FrozenRunColumns {
  /** The starting mark its origin gave it (`marks`), JSON, or NULL. */
  readonly startMarks: string | null;
  /** The level its turn ended at, JSON, or NULL before it ended or when none was recorded. */
  readonly frozenLevel: string | null;
  /** The union of its marks at its end, JSON, or NULL as `frozenLevel`. */
  readonly frozenMarks: string | null;
  /** When those two were written. */
  readonly frozenAt: string | null;
  /** How many DorkOS tool calls its helpers made after it ended. */
  readonly backgroundCalls: number;
  /** How long after it ended its latest helper call came, in ms. */
  readonly backgroundElapsedMs: number;
}

/** The reads and the only writes of a run's frozen columns, for the run store (C11-3). */
export interface FrozenRunQueries {
  /** A run's frozen columns, or `undefined` when there is no such run. */
  of(runId: string): FrozenRunColumns | undefined;
  /** Write the frozen level and marks once; a run already frozen keeps its first. */
  freeze(runId: string, values: { level: string; marks: string; at: string }): boolean;
  /** Count one helper call after the run ended, and its elapsed time when known. */
  countBackgroundCall(runId: string, elapsedMs: number | undefined): boolean;
  /**
   * Add the outsider mark to the run's starting marks (`marks`), keeping every other key; a mark
   * is never taken away (W12). Kept on the store's query facet because `run-store.ts` is at its
   * line cap.
   */
  addOutsiderMark(runId: string): boolean;
  /**
   * The ids of the runs not yet ended (`queued` to `running`) whose words wait at one source
   * kind, a `source_ref` of `<kind>:<id>`: how a direct send counts a caller's open runs
   * (`send-to-an-agent` §10.4). On this facet for the same line cap.
   */
  openRunIdsFromSource(kind: string): string[];
  /**
   * A run on another computer's own columns (W17): what its start held it to
   * (`permission_ceiling`), its marks, owner and ending, raw.
   */
  remoteOf(runId: string): RemoteRunColumns | undefined;
  /** Write what a run's start held it to, once; a run that has it keeps the first. */
  keepBounds(runId: string, bounds: string): void;
  /** Write a run's marks, which its caller only ever adds to. */
  setMarks(runId: string, marks: string): void;
  /** Whether any run is owned by this owner: a boot the home has heard. */
  ownerSeen(ownerEpoch: string): boolean;
}

/** A run on another computer's own columns, raw (W17). */
interface RemoteRunColumns {
  readonly bounds: string | null;
  /** The version of its last signed rules copy; 0 when none was signed. */
  readonly rulesVersion: number;
  readonly marks: string | null;
  readonly ownerEpoch: string | null;
  readonly ending: string | null;
  readonly endingDetail: string | null;
}

/**
 * The frozen-column queries over the machine store.
 *
 * @param db - The machine store.
 */
export function frozenRunQueries(db: Db): FrozenRunQueries {
  const byId = (runId: string) => eq(turnRuns.id, runId);
  return {
    of: (runId) =>
      db
        .select({
          startMarks: turnRuns.marks,
          frozenLevel: turnRuns.frozenLevel,
          frozenMarks: turnRuns.frozenMarks,
          frozenAt: turnRuns.frozenAt,
          backgroundCalls: turnRuns.backgroundCalls,
          backgroundElapsedMs: turnRuns.backgroundElapsedMs,
        })
        .from(turnRuns)
        .where(byId(runId))
        .get(),
    freeze: (runId, { level, marks, at }) =>
      db
        .update(turnRuns)
        .set({ frozenLevel: level, frozenMarks: marks, frozenAt: at })
        // Only an ended run, once: an early call can never pre-empt the freeze at its end.
        .where(
          and(
            byId(runId),
            eq(turnRuns.status, 'ended'),
            isNull(turnRuns.frozenLevel),
            isNull(turnRuns.frozenMarks)
          )
        )
        .run().changes > 0,
    countBackgroundCall: (runId, elapsedMs) =>
      db
        .update(turnRuns)
        .set({
          backgroundCalls: sql`${turnRuns.backgroundCalls} + 1`,
          ...(elapsedMs !== undefined
            ? { backgroundElapsedMs: sql`max(${turnRuns.backgroundElapsedMs}, ${elapsedMs})` }
            : {}),
        })
        .where(byId(runId))
        .run().changes > 0,
    remoteOf: (runId) =>
      db
        .select({
          bounds: turnRuns.permissionCeiling,
          rulesVersion: turnRuns.rulesVersion,
          marks: turnRuns.marks,
          ownerEpoch: turnRuns.ownerEpoch,
          ending: turnRuns.ending,
          endingDetail: turnRuns.endingDetail,
        })
        .from(turnRuns)
        .where(byId(runId))
        .get(),
    keepBounds: (runId, bounds) => {
      db.update(turnRuns)
        .set({ permissionCeiling: bounds })
        .where(and(byId(runId), isNull(turnRuns.permissionCeiling)))
        .run();
    },
    setMarks: (runId, marks) => {
      db.update(turnRuns).set({ marks }).where(byId(runId)).run();
    },
    ownerSeen: (ownerEpoch) =>
      db
        .select({ id: turnRuns.id })
        .from(turnRuns)
        .where(eq(turnRuns.ownerEpoch, ownerEpoch))
        .get() !== undefined,
    addOutsiderMark: (runId) =>
      db
        .update(turnRuns)
        .set({
          marks: sql`json_set(coalesce(${turnRuns.marks}, '{}'), '$.outsider', json('true'))`,
        })
        .where(byId(runId))
        .run().changes > 0,
    openRunIdsFromSource: (kind) =>
      db
        .select({ id: turnRuns.id })
        .from(turnRuns)
        .where(
          and(
            inArray(turnRuns.status, ['queued', ...LIVE_TURN_RUN_STATUSES]),
            like(turnRuns.sourceRef, `${kind}:%`)
          )
        )
        .all()
        .map((row) => row.id),
  };
}

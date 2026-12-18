/**
 * The turn usage ledger on this computer's store (DOR-5015): the local
 * {@link TurnUsageStore}, which passes `turnUsageConformance`. The space
 * store's half is its own ticket.
 *
 * A `usage` fact is kept only for a run this store knows, sent by the
 * computer that owns the run (`turn_runs.owner_epoch`), and only once: the
 * table's primary key is the run, so a second fact for it is refused, never
 * written over. Old rows go a batch at a time, so a prune never holds the
 * store for long.
 *
 * Only this file writes `turn_usage`; the grouped read joins it to the run
 * rows in the run store, which alone reads them.
 *
 * @module services/runs/turn-usage/turn-usage-store
 */
import { agents, eq, inArray, lt, sql, turnUsage, type Db, type TurnUsageDbRow } from '@dorkos/db';
import {
  TurnToolKindCountsSchema,
  type TurnToolKindCounts,
  type TurnUsageRecordResult,
  type TurnUsageRow,
  type TurnUsageStore,
  UsageRunFactSchema,
  type UsageRunFact,
} from '@dorkos/shared/turn-port';
import { isUniqueViolation, type RunStore } from '../run-store.js';

/**
 * How many rows one prune step deletes.
 *
 * @internal Exported for testing.
 */
export const TURN_USAGE_PRUNE_BATCH = 500;

/** A kept row's per-kind counts; a row that no longer reads is counted as none. */
function readKinds(json: string): TurnToolKindCounts {
  try {
    const parsed = TurnToolKindCountsSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

/** A stored row, as the contract gives it back. */
function toRow(row: TurnUsageDbRow): TurnUsageRow {
  return {
    runId: row.runId,
    runtime: row.runtime as TurnUsageRow['runtime'],
    ...(row.model !== null ? { model: row.model } : {}),
    ...(row.inputTokens !== null ? { inputTokens: row.inputTokens } : {}),
    ...(row.outputTokens !== null ? { outputTokens: row.outputTokens } : {}),
    ...(row.cacheReadTokens !== null ? { cacheReadTokens: row.cacheReadTokens } : {}),
    ...(row.cacheCreationTokens !== null ? { cacheCreationTokens: row.cacheCreationTokens } : {}),
    ...(row.costUsd !== null ? { costUsd: row.costUsd } : {}),
    durationMs: row.durationMs,
    toolCalls: row.toolCalls,
    toolCallsByKind: readKinds(row.toolCallsByKind),
    createdAt: row.createdAt,
  };
}

/**
 * Open the turn usage ledger over the machine store.
 *
 * @param db - The machine store.
 * @param runs - The run record, for who owns each run.
 */
export function createTurnUsageStore(db: Db, runs: RunStore): TurnUsageStore {
  /** Delete one batch of rows kept before `before`; how many went. */
  const pruneBatch = (before: string): number =>
    db
      .delete(turnUsage)
      .where(
        sql`${turnUsage.runId} IN (SELECT ${turnUsage.runId} FROM ${turnUsage} WHERE ${lt(
          turnUsage.createdAt,
          before
        )} LIMIT ${TURN_USAGE_PRUNE_BATCH})`
      )
      .run().changes;

  return {
    record(arrived, reporter): TurnUsageRecordResult {
      const parsed = UsageRunFactSchema.safeParse(arrived);
      if (!parsed.success) return 'invalid';
      const fact: UsageRunFact = parsed.data;
      return runs.transaction((): TurnUsageRecordResult => {
        const run = runs.get(fact.runId);
        if (!run) return 'no_run';
        if (run.ownerEpoch === null || run.ownerEpoch !== reporter) return 'not_owner';
        try {
          db.insert(turnUsage)
            .values({
              runId: fact.runId,
              runtime: fact.runtime,
              model: fact.model ?? null,
              inputTokens: fact.inputTokens ?? null,
              outputTokens: fact.outputTokens ?? null,
              cacheReadTokens: fact.cacheReadTokens ?? null,
              cacheCreationTokens: fact.cacheCreationTokens ?? null,
              costUsd: fact.costUsd ?? null,
              durationMs: fact.durationMs,
              toolCalls: fact.toolCalls,
              toolCallsByKind: JSON.stringify(fact.toolCallsByKind),
              createdAt: runs.stamp(),
            })
            .run();
          return 'recorded';
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          return 'duplicate';
        }
      });
    },

    get(runId) {
      const row = db.select().from(turnUsage).where(eq(turnUsage.runId, runId)).get();
      return row ? toRow(row) : undefined;
    },

    chatsIn: (from, to) => runs.usageChats(from, to),

    summarize(query) {
      const groups = runs.usageGroups(query);
      const names = query.groupBy === 'agent' ? agentNames(groups.map((group) => group.key)) : null;
      const chatAgents =
        query.groupBy === 'chat' ? agentNames(groups.map((group) => group.agentId)) : null;
      return groups.map(({ agentId, ...group }) => {
        const name = names && group.key !== null ? names.get(group.key) : undefined;
        return {
          ...group,
          name: name ?? null,
          // An agent the space no longer knows: shown as removed, never by an old name.
          removed: names !== null && group.key !== null && name === undefined,
          agentName: (chatAgents && agentId !== null ? chatAgents.get(agentId) : undefined) ?? null,
        };
      });
    },

    firstAt() {
      const row = db
        .select({ at: sql<string | null>`min(${turnUsage.createdAt})` })
        .from(turnUsage)
        .get();
      return row?.at ?? null;
    },

    prune: (before) => pruneAll(before),

    // Every row, a batch at a time like a prune: no ISO time sorts after this.
    clear: () => pruneAll(CLEAR_ALL_BEFORE),
  };

  /** The agents' names today, by id; an id missing from the map is an agent that was removed. */
  function agentNames(ids: readonly (string | null)[]): Map<string, string> {
    const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
    if (wanted.length === 0) return new Map();
    const rows = db
      .select({ id: agents.id, name: agents.name, displayName: agents.displayName })
      .from(agents)
      .where(inArray(agents.id, wanted))
      .all();
    return new Map(rows.map((row) => [row.id, row.displayName || row.name]));
  }

  /** Delete every row kept before `before`, each batch its own short write. */
  function pruneAll(before: string): number {
    let total = 0;
    // A turn's own writes slip in between the batches.
    for (let went = pruneBatch(before); went > 0; went = pruneBatch(before)) total += went;
    return total;
  }
}

/** A time after every ISO 8601 stamp the ledger keeps. */
const CLEAR_ALL_BEFORE = '9999-12-31T23:59:59.999Z';

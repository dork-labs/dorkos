/**
 * How a session's binding row is written: its settings as an UPSERT patch, the
 * NULL-filling claim of a seed, and what started it. Lifted out of
 * `runtime-registry.ts`, which writes the row, so that file stays small.
 *
 * @module services/core/runtime-seam/session-metadata-columns
 */
import type { SessionSettings } from '@dorkos/shared/types';
import { and, eq, inArray, isNull, sessionMetadata, sql, type Db, type SQL } from '@dorkos/db';
import { EffortLevelSchema } from '@dorkos/shared/schemas';
import type { PermissionModeDescriptor } from '@dorkos/shared/agent-runtime';
import { strictestTrustModeId } from '@dorkos/shared/permission-semantics';
import { logger } from '../../../lib/logger.js';
import type { TurnOrigin } from '../../session/origin/turn-origin.js';
import { primaryOf } from '../../session/resolution/session-key-registry.js';
import { mergedHolds, mergedSpinOffStart, mergedTeammates } from '@dorkos/shared/merged-holds';

/** Reduce `SessionSettings` to only the explicitly-provided keys for an UPSERT patch. */
export function pickSettings(
  settings: SessionSettings
): Partial<typeof sessionMetadata.$inferInsert> {
  const patch: Partial<typeof sessionMetadata.$inferInsert> = {};
  if (settings.permissionMode !== undefined) patch.permissionMode = settings.permissionMode;
  if (settings.model !== undefined) patch.model = settings.model;
  if (settings.effort !== undefined) patch.effort = settings.effort;
  if (settings.fastMode !== undefined) patch.fastMode = settings.fastMode;
  return patch;
}

/** The settings columns, as UPDATE expressions rather than plain values. */
export type SettingsUpdate = { [K in keyof SessionSettings & string]?: SQL };

/**
 * Turn a seed into an UPDATE that fills only the columns still holding NULL.
 *
 * The UPSERT's INSERT branch gets "an explicit value wins" for free by ordering
 * (`...seed, ...patch`). Its UPDATE branch cannot: the value it must not
 * overwrite is already in the row, not in this statement. `coalesce(<column>,
 * <seed>)` is that same rule expressed against the stored row — which is what
 * lets a binding write seed a session whose settings were chosen before it
 * started, without touching one of those choices.
 *
 * **The model and the effort, and deliberately no other column.**
 * `permissionMode` needs more than filling — a stored mode has to be checked
 * against what the runtime being bound declares, so it has its own expression
 * (`RuntimeRegistry.claimedPermissionMode`). `fastMode` is never seeded:
 * `resolveSessionDefaults` has no tier for it, and it is also the one
 * BOOLEAN here — better-sqlite3 refuses to bind a JS boolean as a raw parameter
 * ("can only bind numbers, strings, bigints, buffers, and null"), so a seed that
 * ever grew a `fastMode` would throw here rather than quietly do nothing. Add it
 * with a driver-encoded value, not by extending this list.
 *
 * @param seed - The columns a newly-created row would have carried.
 */
export function fillNullsWith(seed: Partial<typeof sessionMetadata.$inferInsert>): SettingsUpdate {
  const update: SettingsUpdate = {};
  for (const key of ['model', 'effort'] as const) {
    const value = seed[key];
    if (value !== undefined) update[key] = sql`coalesce(${sessionMetadata[key]}, ${value})`;
  }
  return update;
}

/**
 * What started the session and, for an agent's launch, who chose its place
 * (DOR-3644), as the binding write's columns. Server-held and never
 * overwritten: `claim` fills only what the row does not hold yet, the way the
 * UPDATE branch of a first-write-wins binding must.
 *
 * @param origin - What is starting the session.
 * @param claim - Write them as the claim of a row that already exists.
 */
export function launchColumns(
  origin: TurnOrigin,
  claim?: 'claim'
): { launchOrigin: string | SQL; launchedBy?: string | SQL; spinOffStart?: 'clean' | SQL } {
  const launchedBy = origin.kind === 'agent-launch' ? origin.launchedBy : undefined;
  // An agent's launch bound with no start written (an API call with an agent's identity, a
  // prepared start, a `session_start` whose own write failed) had no person clear it: `clean`.
  // Bound once, so a value emptied after the binding still reads as not known (`spin-off-start.ts`).
  const agentLaunch = origin.kind === 'agent-launch';
  if (!claim)
    return {
      launchOrigin: origin.kind,
      ...(launchedBy ? { launchedBy } : {}),
      ...(agentLaunch ? { spinOffStart: 'clean' as const } : {}),
    };
  return {
    launchOrigin: sql`coalesce(${sessionMetadata.launchOrigin}, ${origin.kind})`,
    ...(launchedBy
      ? { launchedBy: sql`coalesce(${sessionMetadata.launchedBy}, ${launchedBy})` }
      : {}),
    ...(agentLaunch
      ? { spinOffStart: sql`coalesce(${sessionMetadata.spinOffStart}, 'clean')` }
      : {}),
  };
}

/**
 * The claim's `agentPath` write: only when the caller names an agent, and only
 * into an empty column. A recorded agent never changes once recorded, not even
 * by the claim (DOR-3706, R3 in Security's DOR-3640 write-up).
 *
 * A chat a schedule already started is left as it is: its row names the agent
 * its runs may use, and names none for a run its changed file capped.
 *
 * @param agentPath - The agent the binding write names, if any.
 */
export function keepRecordedAgent(agentPath: string | undefined): { agentPath?: SQL } {
  return agentPath === undefined
    ? {}
    : {
        agentPath: sql`case when ${sessionMetadata.launchOrigin} = 'schedule' then ${sessionMetadata.agentPath} else coalesce(${sessionMetadata.agentPath}, ${agentPath}) end`,
      };
}

/**
 * Whether a re-key must be refused because it would merge two rows that each
 * record a different agent. The same rule as {@link keepRecordedAgent}: a
 * recorded agent never changes, so the move leaves both rows as they are and
 * says so in the log. A row with no agent recorded merges as before.
 *
 * @param fromId - The id the row is stored under today.
 * @param toId - The id the move would put it under.
 * @param fromAgent - The agent the source row records, if any.
 * @param toAgent - The agent the destination row records, if any.
 */
export function refuseAgentChange(
  fromId: string,
  toId: string,
  fromAgent: string | null | undefined,
  toAgent: string | null | undefined
): boolean {
  if (!fromAgent || !toAgent || fromAgent === toAgent) return false;
  logger.warn('[RuntimeRegistry] refused a re-key between two agents', { fromId, toId });
  return true;
}

/** Columns read from `session_metadata` for the settings projection. */
export type SettingsRow = {
  permissionMode: string | null;
  model: string | null;
  effort: string | null;
  fastMode: boolean | null;
};

/**
 * Map a settings DB row (NULLs) to a `SessionSettings` object (omitted keys).
 *
 * `effort` is the one column parsed rather than cast. It is a free-form TEXT
 * column, so what comes back is whatever was written — including a rung that a
 * later release removed from the ladder, or anything a person put there by hand.
 * A cast made that string travel as an `EffortLevel` all the way into an adapter,
 * where claude-code's own mapper drops it (harmless) and codex's
 * `EFFORT_TO_REASONING` lookup yields `undefined` and sends
 * `modelReasoningEffort: undefined` into the SDK. An unreadable value means "no
 * preference" — the same thing NULL means — so it is dropped here, once, rather
 * than at three adapter edges.
 *
 * @param row - The settings columns of one `session_metadata` row.
 */
export function rowToSettings(row: SettingsRow): SessionSettings {
  const settings: SessionSettings = {};
  if (row.permissionMode != null) settings.permissionMode = row.permissionMode;
  if (row.model != null) settings.model = row.model;
  if (row.effort != null) {
    const effort = EffortLevelSchema.safeParse(row.effort);
    if (effort.success) settings.effort = effort.data;
    else
      logger.warn('[RuntimeRegistry] ignoring an unreadable stored effort level', {
        stored: row.effort,
      });
  }
  if (row.fastMode != null) settings.fastMode = row.fastMode;
  return settings;
}

/**
 * The stored `permission_mode` a claim keeps: as it is when the runtime being
 * bound declares it, else that runtime's strictest trust-axis mode, never left
 * NULL for the seed, which is the configured stop or the agent's level
 * (DOR-4411). A row with no mode stays NULL, so the seed still fills it.
 *
 * A runtime that declares no modes at all declares this one no more than any
 * other, so the stored value cannot survive: `sql`null`` rather than an empty
 * `in ()`, which drizzle refuses to build.
 *
 * @param declared - The modes the runtime being bound declares.
 */
export function keptPermissionMode(declared: readonly PermissionModeDescriptor[]): SQL {
  const strictest = strictestTrustModeId({ values: declared });
  if (declared.length === 0 || strictest === undefined) return sql`null`;
  const ids = declared.map((descriptor) => descriptor.id);
  const stored = sessionMetadata.permissionMode;
  return sql`case when ${inArray(stored, ids)} then ${stored} when ${stored} is not null then ${strictest} end`;
}

type SessionRow = typeof sessionMetadata.$inferSelect;

/**
 * What a canonical rename keeps when both ids have a row: the destination's settings and binding
 * win, the source's fill the gaps, and the holds join, held if either was and a stranger's if
 * either was or is not known (DOR-4593), so a rename never loosens a chat.
 *
 * @param destination - The row under the id the session is renamed to.
 * @param source - The row under the id it is renamed from.
 */
export function mergedSessionRow(
  destination: SessionRow,
  source: SessionRow
): Partial<typeof sessionMetadata.$inferInsert> {
  const inheritsPersonMode =
    destination.permissionMode === null &&
    source.permissionMode !== null &&
    source.permissionModeByPerson === true;
  return {
    runtime: destination.runtime ?? source.runtime,
    permissionMode: destination.permissionMode ?? source.permissionMode,
    ...(inheritsPersonMode && { permissionModeByPerson: true }),
    model: destination.model ?? source.model,
    effort: destination.effort ?? source.effort,
    fastMode: destination.fastMode ?? source.fastMode,
    agentPath: destination.agentPath ?? source.agentPath,
    launchOrigin: destination.launchOrigin ?? source.launchOrigin,
    launchedBy: destination.launchedBy ?? source.launchedBy,
    spinOffStart: mergedSpinOffStart(destination.spinOffStart, source.spinOffStart),
    lastAutoResumeFor: destination.lastAutoResumeFor ?? source.lastAutoResumeFor,
    ...mergedHolds(destination, source),
    lastTurnTeammates: mergedTeammates(destination.lastTurnTeammates, source.lastTurnTeammates),
  };
}

/** Read the small stored settings projection without defaults or side effects. */
export function readSettingsRow(db: Db, sessionId: string) {
  return db
    .select({
      runtime: sessionMetadata.runtime,
      permissionMode: sessionMetadata.permissionMode,
      model: sessionMetadata.model,
      effort: sessionMetadata.effort,
      fastMode: sessionMetadata.fastMode,
    })
    .from(sessionMetadata)
    .where(eq(sessionMetadata.sessionId, sessionId))
    .get();
}

/** Read persisted settings, projecting SQL NULL settings as absent fields. */
export function readSessionSettings(db: Db, sessionId: string): SessionSettings | null {
  const row = readSettingsRow(db, sessionId);
  return row ? rowToSettings(row) : null;
}

/** Settings and launch evidence belong to the primary id, never a rekeyed alias. */
export function isPrimaryMetadataId(id: string): boolean {
  return primaryOf(id) === id;
}

/** Capture the owner and saved choice before a runtime awaits its model list. */
export function captureRuntimeModel(
  db: Db,
  sessionId: string,
  runtime: 'codex' | 'opencode' | 'claude-code' | 'doe'
) {
  const key = eq(sessionMetadata.sessionId, sessionId);
  const row = db
    .select({
      runtime: sessionMetadata.runtime,
      model: sessionMetadata.model,
      state: sessionMetadata.modelLaunchState,
      required: sessionMetadata.requiredLaunchId,
      createdAt: sessionMetadata.createdAt,
      agentPath: sessionMetadata.agentPath,
    })
    .from(sessionMetadata)
    .where(key)
    .get();
  if (!row || (row.runtime !== null && row.runtime !== runtime)) return;
  const boundOnly = runtime === 'claude-code' || runtime === 'doe';
  if (boundOnly && (row.runtime === null || row.required !== null)) return;
  const owner =
    row.runtime === null
      ? isNull(sessionMetadata.runtime)
      : eq(sessionMetadata.runtime, row.runtime);
  let expected = row.model;
  const initial = row.runtime === runtime && row.required === null ? row.state : null;
  let state = initial === 'pending-v1' || initial === 'attempted-v1' ? initial : undefined;
  // A bound chat can save a replacement after its first response.
  // Its saved model still belongs to the same primary row and lifecycle.
  const predicate = (before: typeof state) => {
    const constrainsLifecycle = before !== undefined || boundOnly;
    if (constrainsLifecycle && !isPrimaryMetadataId(sessionId)) return;
    const model =
      expected === null ? isNull(sessionMetadata.model) : eq(sessionMetadata.model, expected);
    const expectedState = before ?? row.state;
    const lifecycle = constrainsLifecycle
      ? and(
          eq(sessionMetadata.createdAt, row.createdAt),
          row.agentPath === null
            ? isNull(sessionMetadata.agentPath)
            : eq(sessionMetadata.agentPath, row.agentPath),
          isNull(sessionMetadata.requiredLaunchId),
          expectedState === null
            ? isNull(sessionMetadata.modelLaunchState)
            : eq(sessionMetadata.modelLaunchState, expectedState)
        )
      : undefined;
    return and(key, owner, model, lifecycle);
  };
  const update = (
    before: typeof state,
    patch:
      { model: string } | { modelLaunchState: 'attempted-v1' | 'established-v1'; model?: string }
  ) => {
    const current = predicate(before);
    if (!current) return false;
    return db.update(sessionMetadata).set(patch).where(current).run().changes === 1;
  };
  return {
    model: row.model,
    ...(boundOnly && {
      isCurrent() {
        const current = predicate(state);
        if (!current) return false;
        return (
          db
            .select({ id: sessionMetadata.sessionId })
            .from(sessionMetadata)
            .where(current)
            .get() !== undefined
        );
      },
    }),
    replaceIfCurrent(replacement: string) {
      const saved = update(state, { model: replacement });
      if (saved && (state || boundOnly)) expected = replacement;
      return saved;
    },
    ...(state && {
      attempt(replacement?: string) {
        // A failed handoff write must leave the previous choice available for retry.
        const patch = replacement === undefined ? {} : { model: replacement };
        if (!update(state, { modelLaunchState: 'attempted-v1', ...patch })) return;
        if (replacement !== undefined) expected = replacement;
        // Keep the original owner predicate for Doe after a summary and
        // for Claude after an SDK resume that needs another launch.
        if (boundOnly) state = 'attempted-v1';
        return () => {
          update('attempted-v1', { modelLaunchState: 'established-v1' });
        };
      },
    }),
  };
}

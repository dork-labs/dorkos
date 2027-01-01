/**
 * The HTTP DTOs the `/api/permissions` routes speak (spec `agent-permissions`
 * D10). Kept apart from `permission-schemas.ts` on purpose: `config-schema.ts`
 * imports the stored shapes, and it may never reach a module that exports a
 * schema the OpenAPI registry registers (see
 * `__tests__/aliased-module-imports.test.ts`).
 *
 * @module shared/permissions/permission-api-schemas
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from '../zod-openapi.js';
import { CAPABILITY_TIERS } from '../capabilities.js';
import { ProblemSchema } from '../problem.js';
import { nextCursorOutput, pageCursorInput, pageLimitInput, retiredPageParam } from '../paging.js';
import { AppRowsSchema } from './app-rows-api-schemas.js';
import {
  AgentPermissionsSchema,
  PermissionAreaIdSchema,
  PermissionAttributionSchema,
  PermissionChangeSchema,
  PermissionChangedMetadataSchema,
  PermissionOverridesSchema,
  PermissionPresetSchema,
  PermissionStateSchema,
  PermissionStopSchema,
  PermissionSurfaceSchema,
  ResolvedPermissionSchema,
} from './permission-schemas.js';

extendZodWithOpenApiOnce();

/** A state to set, or `null` to remove the change and fall back a layer. */
const NullableStateSchema = PermissionStateSchema.nullable();

/**
 * The most recent recorded change to the setting a state came from: who made
 * it, when, and where. What every "why?" line ends with. Absent when no change
 * to that setting is in the recent history (a preset's own value, or a change
 * older than the history the page reads).
 */
export const PermissionLastChangeSchema = z
  .object({
    /** The `permission.changed` event, so a surface can point at its history row. */
    eventId: z.string(),
    occurredAt: z.string(),
    /** Who made it, by the honesty rule ("Someone on this computer" with login off). */
    actorLabel: z.string(),
    attribution: PermissionAttributionSchema,
    surface: PermissionSurfaceSchema,
  })
  .openapi('PermissionLastChange');

/** The most recent recorded change to a setting. */
export type PermissionLastChange = z.infer<typeof PermissionLastChangeSchema>;

/** One action inside an area, as the permissions pages list it. */
export const PermissionActionEntrySchema = z
  .object({
    id: z.string(),
    title: z.string(),
    tier: z.enum(CAPABILITY_TIERS),
    /**
     * Asks whatever its area says, because its card shows the change it would make.
     * Only a person setting this exact action to Allowed lifts that.
     */
    alwaysAsks: z.literal(true).optional(),
    /** Asks whatever is saved, so it offers Blocked and Ask only. */
    neverAllowed: z.literal(true).optional(),
    /** A read that asks for some calls, so Ask means something for it. */
    readMayAsk: z.literal(true).optional(),
    /** What this action resolves to at the layer being viewed. */
    resolved: ResolvedPermissionSchema,
    /** The last change to the setting `resolved.source` names. */
    lastChange: PermissionLastChangeSchema.optional(),
    /**
     * The running extension this action came from (DOR-2685), so its row can
     * name the extension. Absent on DorkOS's own actions.
     */
    source: z.object({ kind: z.literal('extension'), id: z.string(), name: z.string() }).optional(),
  })
  .openapi('PermissionActionEntry');

/** One action inside an area, as the permissions pages list it. */
export type PermissionActionEntry = z.infer<typeof PermissionActionEntrySchema>;

/** One area as the permissions pages list it. */
export const PermissionAreaEntrySchema = z
  .object({
    id: PermissionAreaIdSchema,
    label: z.string(),
    description: z.string(),
    floor: z.boolean(),
    kind: z.enum(['state', 'trust-stop']),
    actions: z.array(PermissionActionEntrySchema),
    /** What the area as a whole resolves to at the layer being viewed. */
    resolved: ResolvedPermissionSchema.pick({ state: true, source: true, layer: true }),
    /** The last change to the setting `resolved.source` names. */
    lastChange: PermissionLastChangeSchema.optional(),
  })
  .openapi('PermissionAreaEntry');

/** One area as the permissions pages list it. */
export type PermissionAreaEntry = z.infer<typeof PermissionAreaEntrySchema>;

/** An agent whose own setting differs from the default. */
export const PermissionExceptionSchema = z
  .object({
    agentId: z.string(),
    agentName: z.string(),
    area: PermissionAreaIdSchema,
    action: z.string().optional(),
    state: PermissionStateSchema,
    /** The last change to this agent's own setting. */
    lastChange: PermissionLastChangeSchema.optional(),
  })
  .openapi('PermissionException');

/** An agent that differs from the default. */
export type PermissionException = z.infer<typeof PermissionExceptionSchema>;

/** Where a Files & commands stop came from (`resolveFilesAndCommands`). */
export const FilesAndCommandsSourceSchema = z
  .enum(['agent', 'runtime', 'default', 'runtime-own'])
  .openapi('FilesAndCommandsSource');

/** A resolved Files & commands stop: the stop, or `null` for the runtime's own behaviour. */
export const ResolvedFilesAndCommandsSchema = z
  .object({
    stop: PermissionStopSchema.nullable(),
    source: FilesAndCommandsSourceSchema,
    /** The last change to the stop `source` names. */
    lastChange: PermissionLastChangeSchema.optional(),
  })
  .openapi('ResolvedFilesAndCommands');

/** The Files & commands row at the default layer. */
export const DefaultFilesAndCommandsSchema = z
  .object({
    /** `runtimes.defaultTrustStop`: where a new session starts for everyone. */
    stop: PermissionStopSchema.nullable(),
    /** The stop the preset sets (Trusted's while no preset is chosen). */
    presetStop: PermissionStopSchema,
    /** Per-runtime stops that are set, which beat the global one for that runtime. */
    runtimes: z.array(z.object({ runtime: z.string(), stop: PermissionStopSchema })),
    /** Agents with a Files & commands stop of their own. */
    exceptions: z.array(
      z.object({
        agentId: z.string(),
        agentName: z.string(),
        stop: PermissionStopSchema,
        /** The last change to this agent's own stop. */
        lastChange: PermissionLastChangeSchema.optional(),
      })
    ),
    /**
     * The agents that follow the global stop: no stop of their own, and no stop
     * set for their runtime. What a change to it (or to the preset) reaches.
     */
    followingAgentIds: z.array(z.string()),
    /** The last change to the global stop. */
    lastChange: PermissionLastChangeSchema.optional(),
  })
  .openapi('DefaultFilesAndCommands');

/** `GET /api/permissions`: the default layer, every area, and who differs. */
export const PermissionsResponseSchema = z
  .object({
    preset: PermissionPresetSchema.nullable(),
    /** The last change of preset. */
    presetLastChange: PermissionLastChangeSchema.optional(),
    defaults: PermissionOverridesSchema,
    /**
     * How many changes sit on top of the preset ("Full power, 2 changes"): the
     * default changes, plus the global Files & commands stop and each
     * per-runtime stop that differs from the preset's.
     */
    changeCount: z.number().int().min(0),
    /** The Files & commands row: the stored stops, and who differs. */
    filesAndCommands: DefaultFilesAndCommandsSchema,
    areas: z.array(PermissionAreaEntrySchema),
    exceptions: z.array(PermissionExceptionSchema),
    /** How many registered agents the defaults reach. */
    agentCount: z.number().int().min(0),
    /**
     * Set when DorkOS cannot read or save its record of which new agents it has
     * screened: until it can, every agent's own settings count only where they
     * are stricter than the defaults.
     */
    newAgentRecordUnreadable: z.literal(true).optional(),
    /** The connected-app rows; absent from a server that has none. */
    apps: AppRowsSchema.optional(),
  })
  .openapi('PermissionsResponse');

/** `GET /api/permissions` response. */
export type PermissionsResponse = z.infer<typeof PermissionsResponseSchema>;

/** `GET /api/agents/:agentId/permissions`: one agent's resolved state, with its source. */
export const AgentPermissionsResponseSchema = z
  .object({
    agentId: z.string(),
    agentName: z.string(),
    overrides: AgentPermissionsSchema,
    areas: z.array(
      PermissionAreaEntrySchema.extend({
        /** What the area would be with no override for this agent. */
        inherited: ResolvedPermissionSchema.pick({ state: true, source: true, layer: true }),
        /**
         * When this area's most recent change was an edit to the agent's
         * settings file that DorkOS noticed rather than made; `null` when the
         * most recent change came through DorkOS, or there was none.
         */
        changedOutsideAt: z.string().nullable(),
      })
    ),
    /** The agent's Files & commands stop, resolved, and what it would inherit. */
    filesAndCommands: ResolvedFilesAndCommandsSchema.extend({
      inherited: ResolvedFilesAndCommandsSchema,
    }),
    /** The connected-app rows, as they stand for this agent. */
    apps: AppRowsSchema.optional(),
  })
  .openapi('AgentPermissionsResponse');

/** `GET /api/agents/:agentId/permissions` response. */
export type AgentPermissionsResponse = z.infer<typeof AgentPermissionsResponseSchema>;

/**
 * `GET /api/agents/:agentId/level`: the level a new chat of this agent actually
 * starts at, before any per-chat limit. Read-only; there is no write path.
 */
export const AgentLevelResponseSchema = z
  .object({
    /** The stop a launch resolves for this agent, or `null` for the runtime's own default. */
    effective: PermissionStopSchema.nullable(),
    /** That stop as the agent's runtime names its mode, or `null` when the runtime decides. */
    effectiveMode: z.string().nullable(),
    /** The stop this runtime's agents get with nothing set for this one, or `null` for none. */
    declared: PermissionStopSchema.nullable(),
    /** True when what a person set for this agent holds it below `declared`. */
    cappedByPerson: z.boolean(),
  })
  .openapi('AgentLevelResponse');

/** `GET /api/agents/:agentId/level` response. */
export type AgentLevelResponse = z.infer<typeof AgentLevelResponseSchema>;

/** `PUT /api/permissions/preset` body. */
export const SetPermissionPresetBodySchema = z
  .object({
    preset: PermissionPresetSchema,
    applyToAgents: z.array(z.string().min(1)).max(500).optional(),
    surface: PermissionSurfaceSchema,
  })
  .openapi('SetPermissionPresetBody');

/** `PUT /api/permissions/preset` body. */
export type SetPermissionPresetBody = z.infer<typeof SetPermissionPresetBodySchema>;

/** `PATCH /api/permissions/defaults` body. `null` removes a change. */
export const PatchPermissionDefaultsBodySchema = z
  .object({
    areas: z.record(z.string(), NullableStateSchema).optional(),
    actions: z.record(z.string(), NullableStateSchema).optional(),
    applyToAgents: z.array(z.string().min(1)).max(500).optional(),
    surface: PermissionSurfaceSchema,
  })
  .openapi('PatchPermissionDefaultsBody');

/** `PATCH /api/permissions/defaults` body. */
export type PatchPermissionDefaultsBody = z.infer<typeof PatchPermissionDefaultsBodySchema>;

/** `PATCH /api/agents/:agentId/permissions` body. `null` = back to the default. */
export const PatchAgentPermissionsBodySchema = z
  .object({
    areas: z.record(z.string(), NullableStateSchema).optional(),
    actions: z.record(z.string(), NullableStateSchema).optional(),
    /** This agent's own Files & commands stop; `null` = back to the default. */
    filesAndCommands: PermissionStopSchema.nullable().optional(),
    surface: PermissionSurfaceSchema,
  })
  .openapi('PatchAgentPermissionsBody');

/** `PATCH /api/agents/:agentId/permissions` body. */
export type PatchAgentPermissionsBody = z.infer<typeof PatchAgentPermissionsBodySchema>;

/** `GET /api/permissions/history` query: an optional agent, and the page. */
export const PermissionHistoryQuerySchema = z
  .object({
    agentId: z
      .string()
      .min(1)
      .optional()
      .describe('Only the changes that touched this agent, bulk changes included.'),
    cursor: pageCursorInput,
    before: retiredPageParam('before'),
    limit: pageLimitInput(),
  })
  .openapi('PermissionHistoryQuery');

/** `GET /api/permissions/history` query. */
export type PermissionHistoryQuery = z.infer<typeof PermissionHistoryQuerySchema>;

/** One row of the permission history. */
export const PermissionHistoryEntrySchema = z
  .object({
    id: z.string(),
    occurredAt: z.string(),
    actorLabel: z.string(),
    /** An extra honesty line (login off: DorkOS can't confirm who). */
    actorDetail: z.string().nullable(),
    summary: z.string(),
    metadata: PermissionChangedMetadataSchema,
    /**
     * Whether this line has an Undo: a permission change, or a "Not now" on
     * the Always allow suggestion. An answer on a request card, an Undo of a
     * "Not now", and a notice do not.
     */
    undoable: z.boolean(),
    /**
     * Whether this line is undone now: an Undo of it exists that has not
     * itself been undone. Decided on the server across the whole history, so
     * an undone Undo puts the line back in effect.
     */
    undone: z.boolean(),
  })
  .openapi('PermissionHistoryEntry');

/** One row of the permission history. */
export type PermissionHistoryEntry = z.infer<typeof PermissionHistoryEntrySchema>;

/** `GET /api/permissions/history` response. */
export const PermissionHistoryResponseSchema = z
  .object({
    entries: z.array(PermissionHistoryEntrySchema),
    nextCursor: nextCursorOutput,
  })
  .openapi('PermissionHistoryResponse');

/** `GET /api/permissions/history` response. */
export type PermissionHistoryResponse = z.infer<typeof PermissionHistoryResponseSchema>;

// === Undo (spec `agent-permissions` D14) ===

/** `POST /api/permissions/history/:eventId/reversal` body. */
export const UndoPermissionChangeBodySchema = z
  .object({
    /**
     * Set a key back even when it changed since the recorded change. Without it,
     * a key that moved on is a conflict: refused (412 `precondition_failed`, with `conflicts`) for a
     * change to one agent or to the defaults alone, or left alone and reported
     * for a change that reached several.
     */
    force: z.boolean().optional(),
  })
  .openapi('UndoPermissionChangeBody');

/** `POST /api/permissions/history/:eventId/reversal` body. */
export type UndoPermissionChangeBody = z.infer<typeof UndoPermissionChangeBodySchema>;

/**
 * Why an Undo left one recorded change alone.
 *
 * - `changed-since` — the setting holds something other than what the change
 *   wrote, so setting it back would undo a later change too.
 * - `floor` — setting it back would make a locked area Allowed, which nothing
 *   may do, or an action that asks by default, which only a person may do.
 * - `gone` — the agent (or runtime) it was about no longer exists.
 */
export const PermissionUndoSkipReasonSchema = z
  .enum(['changed-since', 'floor', 'gone'])
  .openapi('PermissionUndoSkipReason');

/** One recorded change an Undo did not set back, and why. */
export const PermissionUndoSkipSchema = z
  .object({
    /** The recorded change: its target, key, and the values it moved between. */
    change: PermissionChangeSchema,
    /** What the setting holds now (`null` = not set); `null` too when it is gone. */
    current: z.string().nullable(),
    reason: PermissionUndoSkipReasonSchema,
  })
  .openapi('PermissionUndoSkip');

/** One recorded change an Undo did not set back, and why. */
export type PermissionUndoSkip = z.infer<typeof PermissionUndoSkipSchema>;

/** `POST /api/permissions/history/:eventId/reversal` response. */
export const UndoPermissionChangeResponseSchema = z
  .object({
    /** Every change the Undo made, recorded as one new `permission.changed` event. */
    changes: z.array(PermissionChangeSchema),
    /** The recorded changes it left alone. */
    skipped: z.array(PermissionUndoSkipSchema),
    /** Set when the Undo was of a "Not now": the suggestion can come back. */
    suggestionRestored: z.literal(true).optional(),
  })
  .openapi('UndoPermissionChangeResponse');

/** `POST /api/permissions/history/:eventId/reversal` response. */
export type UndoPermissionChangeResponse = z.infer<typeof UndoPermissionChangeResponseSchema>;

/**
 * The 412 `precondition_failed` problem a refused Undo carries: the problem's
 * own members and `conflicts`, what changed since, so the person can decide.
 */
export const UndoConflictResponseSchema = ProblemSchema.extend({
  code: z.literal('precondition_failed'),
  conflicts: z.array(PermissionUndoSkipSchema),
}).openapi('UndoConflictResponse');

/** The 412 problem a refused Undo carries. */
export type UndoConflictResponse = z.infer<typeof UndoConflictResponseSchema>;

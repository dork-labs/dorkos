/**
 * The vocabulary of the agent permission model: the three states, the area and
 * preset ids, the stored override shapes, the agent-manifest field, the
 * `permission.changed` audit metadata (spec `agent-permissions` D4, D14). The
 * HTTP DTOs live in `permission-api-schemas.ts`.
 *
 * Stored and HTTP shapes may use `z.record`; nothing here is ever an in-session
 * MCP tool input schema (claude-agent-sdk >= 0.3.257 with zod >= 4.5.3 empties
 * `tools/list` when a tool schema carries a record).
 *
 * @module shared/permissions/permission-schemas
 */
import { z } from 'zod';
import { extendZodWithOpenApiOnce } from '../zod-openapi.js';
import { PERMISSION_STOPS } from '../permission-semantics.js';
import {
  CHOOSABLE_PERMISSION_PRESETS,
  PERMISSION_ACTION_ID_PATTERN,
  PERMISSION_AREA_IDS,
  PERMISSION_PRESETS,
  PERMISSION_STATES,
  RENAMED_PERMISSION_ACTIONS,
  renameRetiredActionIds,
} from './permission-ids.js';
import { TrustedSourceSchema } from './trusted-source-shape.js';
import { OUTSIDE_TEXT_STOPS } from './outside-text.js';

extendZodWithOpenApiOnce();

export {
  PERMISSION_STATES,
  PERMISSION_AREA_IDS,
  PERMISSION_PRESETS,
  CHOOSABLE_PERMISSION_PRESETS,
  PERMISSION_ACTION_ID_PATTERN,
  RENAMED_PERMISSION_ACTIONS,
  renameRetiredActionIds,
};

/** One of {@link PERMISSION_STATES}. */
export const PermissionStateSchema = z.enum(PERMISSION_STATES).openapi('PermissionState');

/** A permission state: Blocked, Ask, or Allowed. */
export type PermissionState = z.infer<typeof PermissionStateSchema>;

/** One of {@link PERMISSION_AREA_IDS}. */
export const PermissionAreaIdSchema = z.enum(PERMISSION_AREA_IDS).openapi('PermissionAreaId');

/** The id of an area that takes a permission state. */
export type PermissionAreaId = z.infer<typeof PermissionAreaIdSchema>;

/** One of {@link PERMISSION_PRESETS}. */
export const PermissionPresetSchema = z.enum(PERMISSION_PRESETS).openapi('PermissionPreset');

/** A preset id. */
export type PermissionPreset = z.infer<typeof PermissionPresetSchema>;

/** A capability id (`domain.verb`) or a hand-registered tool name (no dot). */
export const PermissionActionIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(PERMISSION_ACTION_ID_PATTERN);

/**
 * Stored overrides. Keyed by plain string ON PURPOSE, not by the enum: a manifest
 * written by a newer build that knows an extra area must still parse on an older
 * one (the `workspace` precedent in mesh-schemas.ts: refusing the parse makes the
 * agent vanish from the fleet). Known-id and floor checks run on WRITE and the
 * resolver ignores unknown keys.
 */
export const PermissionOverridesSchema = z
  .object({
    areas: z.record(z.string(), PermissionStateSchema).default({}),
    actions: z.record(PermissionActionIdSchema, PermissionStateSchema).default({}),
  })
  .openapi('PermissionOverrides');

/** The changes a person made on top of the preset, per area and per action. */
export type PermissionOverrides = z.infer<typeof PermissionOverridesSchema>;

/** An "Outside text" stop (spec `fewer-asks` §7.1). */
export const OutsideTextStopSchema = z.enum(OUTSIDE_TEXT_STOPS).openapi('OutsideTextStop');

/** The per-agent trust stop, the "Files & commands" row. */
export const PermissionStopSchema = z.enum(PERMISSION_STOPS).openapi('PermissionStop');

/**
 * The `permissions` field of an agent manifest. Absent means the agent inherits
 * everything from the defaults. Deliberately NOT `.catch(undefined)`: a security
 * control that cannot be parsed must be loud (the `tierCeiling` precedent in
 * mesh-schemas.ts). Forward compatibility comes from the string keys instead.
 */
export const AgentPermissionsSchema = z
  .object({
    areas: z.record(z.string(), PermissionStateSchema).optional(),
    actions: z.record(PermissionActionIdSchema, PermissionStateSchema).optional(),
    /** Per-agent trust stop, the "Files & commands" row. Absent = inherit. */
    filesAndCommands: PermissionStopSchema.optional(),
    /**
     * Per-agent "Outside text" stop (spec `fewer-asks` §7.1). Absent = inherit. Read through the
     * person-set floor, so the agent's own file can only tighten it.
     */
    outsideText: OutsideTextStopSchema.optional(),
  })
  .openapi('AgentPermissions');

/** One agent's stored permission overrides. */
export type AgentPermissions = z.infer<typeof AgentPermissionsSchema>;

/** Where every "why is it this way?" answer starts: which layer decided. */
export const PERMISSION_SOURCES = [
  'agent-action',
  'agent-area',
  'default-action',
  'default-area',
  'preset',
  'floor',
  'inactive',
  /** A stored Allowed on an action whose card shows what changes, kept at Ask. */
  'always-asks',
] as const;

/** One of {@link PERMISSION_SOURCES}. */
export const PermissionSourceSchema = z.enum(PERMISSION_SOURCES).openapi('PermissionSource');

/** Which layer of the model produced a resolved state. */
export type PermissionSource = z.infer<typeof PermissionSourceSchema>;

/** The coarse layer a resolved state came from. */
export const PermissionLayerSchema = z.enum(['agent', 'default', 'floor']);

/** A resolved permission, as the API reports it. */
export const ResolvedPermissionSchema = z
  .object({
    area: PermissionAreaIdSchema,
    state: PermissionStateSchema,
    source: PermissionSourceSchema,
    layer: PermissionLayerSchema,
    destructiveAsk: z.literal(true).optional(),
  })
  .openapi('ResolvedPermission');

// === Audit (`permission.changed`) ===

/** The surface a permission write came from. Recorded on every audit event. */
export const PERMISSION_SURFACES = [
  'settings',
  'agent-page',
  'control-center',
  'request-card',
  'first-run',
  'agent-request',
  'api',
  'cli',
  'upgrade',
  'undo',
  /** An edit to the agent's settings file that DorkOS noticed rather than made. */
  'file-edit',
] as const;

/** One of {@link PERMISSION_SURFACES}. */
export const PermissionSurfaceSchema = z.enum(PERMISSION_SURFACES).openapi('PermissionSurface');

/** The surface a permission write came from. */
export type PermissionSurface = z.infer<typeof PermissionSurfaceSchema>;

/**
 * How sure DorkOS is about who made a change. `local-trust` means login was off,
 * so the change came from "someone on this computer", never a confirmed "you".
 * `outside` means the agent's settings file changed without DorkOS writing it,
 * so nobody can be named at all. `agent` means an agent made the change itself,
 * because its Permissions area let it, with no card.
 */
export const PermissionAttributionSchema = z
  .enum(['signed-in', 'local-trust', 'agent-request-approved', 'agent', 'upgrade', 'outside'])
  .openapi('PermissionAttribution');

/** How sure DorkOS is about who made a permission change. */
export type PermissionAttribution = z.infer<typeof PermissionAttributionSchema>;

/** Which layer a recorded change landed in. */
export const PermissionChangeTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('default') }),
  z.object({
    kind: z.literal('agent'),
    agentId: z.string(),
    agentPath: z.string(),
    agentName: z.string(),
  }),
]);

/** What a recorded change changed. */
export const PermissionChangeKeySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('preset') }),
  z.object({ kind: z.literal('area'), area: PermissionAreaIdSchema }),
  z.object({ kind: z.literal('action'), action: z.string(), area: PermissionAreaIdSchema }),
  z.object({
    kind: z.literal('files'),
    /** The runtime whose own stop changed; absent for the global one. */
    runtime: z.string().optional(),
  }),
  /**
   * One chat's Files & commands mode, as its runtime names it (`before` and
   * `after` are mode ids). Recorded under the chat's agent; only the one-time
   * raise of existing chats writes it (DOR-3107), and its Undo sets each chat back.
   */
  z.object({ kind: z.literal('chat'), sessionId: z.string() }),
  /**
   * Whether one Claude account is kept out of automatic moves (its
   * `noAutoMove` flag): `before` and `after` are `'on'` (kept out) or `null`
   * (may be picked). Recorded for everyone, by the upgrade that keeps an
   * account out and by the Settings switch (`PUT /api/runtimes/claude-code/
   * accounts/:id/no-auto-move`); its Undo flips the flag back.
   */
  z.object({
    kind: z.literal('account'),
    accountId: z.string(),
    /** What the person calls the account, for the history's sentence. */
    accountName: z.string(),
  }),
  /**
   * A person's mark on whether they made one agent (spec `fewer-asks` §7.3):
   * `before` and `after` are `'marked'`, `'unmarked'` or `null` (no mark, so
   * the creation record decides). Recorded under the agent; only the
   * person-only owner-made routes write it, and its Undo sets the mark back.
   * `'moved'` is a mark whose agent has left the folder it was tied to, so it
   * no longer counts; `fromFolder` names that folder, so an Undo puts the mark
   * back there and it stops counting again.
   */
  z.object({ kind: z.literal('owner-made'), fromFolder: z.string().optional() }),
  /**
   * One trusted source (spec `fewer-asks` §7.2): `before` and `after` are `'trusted'` (on the
   * list) or `null` (not on it). The entry is kept whole, so the Undo of a removal puts the same
   * entry back.
   */
  z.object({ kind: z.literal('trusted-source'), entry: TrustedSourceSchema }),
  /**
   * The "Outside text" stop (spec `fewer-asks` §7.1), for everyone or one agent: `before` and
   * `after` are stops, `null` for an agent's inherited one.
   */
  z.object({ kind: z.literal('outside-text') }),
]);

/** One change inside a `permission.changed` event. */
export const PermissionChangeSchema = z.object({
  target: PermissionChangeTargetSchema,
  key: PermissionChangeKeySchema,
  /** State, stop, or preset before the write; `null` = inherited / not set. */
  before: z.string().nullable(),
  /** State, stop, or preset after the write; `null` = inherited / not set. */
  after: z.string().nullable(),
});

/** One change inside a `permission.changed` event. */
export type PermissionChange = z.infer<typeof PermissionChangeSchema>;

/**
 * The metadata every `permission.changed` Activity event carries. One event per
 * write, a bulk write included: the default change and every agent it touched
 * are all rows of `changes`.
 */
export const PermissionChangedMetadataSchema = z.object({
  changes: z.array(PermissionChangeSchema),
  surface: PermissionSurfaceSchema,
  attribution: PermissionAttributionSchema,
  approvalId: z.string().optional(),
  undoOf: z.string().optional(),
  /**
   * What made the change, when it was not a write anyone asked for:
   * `arrival-screen` is DorkOS declining the settings a new agent's own folder
   * brought. `extension-removed` is DorkOS clearing the tool settings of an
   * extension that was uninstalled (DOR-2685). Such a line has no Undo.
   */
  origin: z.enum(['arrival-screen', 'extension-removed']).optional(),
  /**
   * One plain sentence the history shows beside the change, when the change
   * alone would mislead: an upgrade that Blocked every area of an agent that
   * used to be limited to reading says the conversation verbs still work.
   */
  note: z.string().max(500).optional(),
  /**
   * The chats a level change raised, by id (DOR-3175), for the history's list
   * of them. Never shown as text; the summary names them in plain text.
   */
  roseChats: z.array(z.string()).optional(),
  /** What the preset, the defaults and the trust stop were BEFORE a preset write. */
  presetSnapshot: z
    .object({
      preset: z.string().nullable(),
      defaults: PermissionOverridesSchema,
      trustStop: z.string().nullable(),
    })
    .optional(),
});

/** The metadata of a `permission.changed` Activity event. */
export type PermissionChangedMetadata = z.infer<typeof PermissionChangedMetadataSchema>;

/** The Activity event type every permission write lands as. */
export const PERMISSION_CHANGED_EVENT = 'permission.changed';

// === Audit (`permission.answered`) ===

/** The three answers a request card takes (spec `agent-permissions` D7). */
export const PERMISSION_ANSWERS = ['once', 'always', 'deny'] as const;

/** One of {@link PERMISSION_ANSWERS}. */
export type PermissionAnswer = (typeof PERMISSION_ANSWERS)[number];

/**
 * The metadata every `permission.answered` Activity event carries: one event per
 * answer on a request card, replacing the decide route's older
 * `approval.granted` / `approval.denied` lines (spec `agent-permissions` D14).
 * An Always allow ALSO records the `permission.changed` event for the setting it
 * created; this one records the answer itself.
 */
export const PermissionAnsweredMetadataSchema = z.object({
  /** Server-derived display fingerprint, shared with the request and confirmation. */
  requestCode: z.string().optional(),
  /** The stored device and route the answer came from. */
  answeringFrom: z.string().optional(),
  /** How this request's fresh confirmation was proved. */
  confirmedWith: z.literal('password').optional(),
  /** The agent that asked, when DorkOS knows it. */
  agentId: z.string().optional(),
  /** The agent's project directory, when the gate recorded one. */
  agentPath: z.string().optional(),
  /** The capability id or hand-registered tool name that was asked about. */
  action: z.string(),
  /** The action's permission area, or `null` for an action with no area. */
  area: PermissionAreaIdSchema.nullable(),
  /** What the person answered. */
  answer: z.enum(PERMISSION_ANSWERS),
  /** The approval that was answered. */
  approvalId: z.string(),
  /** Whether the agent asked past a Blocked permission with `request_permission`. */
  blockedRequest: z.boolean(),
  /** The decision posture the person bars reported: login on or off. */
  posture: z.enum(['signed-in-operator', 'local-trust']),
});

/** The metadata of a `permission.answered` Activity event. */
export type PermissionAnsweredMetadata = z.infer<typeof PermissionAnsweredMetadataSchema>;

/** The Activity event type every request-card answer lands as. */
export const PERMISSION_ANSWERED_EVENT = 'permission.answered';

// === The gentle suggestion (`permission.suggestion_dismissed`) ===

/**
 * The metadata a `permission.suggestion_dismissed` Activity event carries: a
 * person tapped "Not now" on a request card that was suggesting Always allow
 * (spec `agent-permissions`, User Experience). The suggestion never comes back
 * for that agent and action.
 */
export const PermissionSuggestionDismissedMetadataSchema = z.object({
  /** The agent the card was for, when DorkOS knows its id. */
  agentId: z.string().optional(),
  /** The agent's project directory: the key the suggestion is matched on. */
  agentPath: z.string(),
  /** The capability id or hand-registered tool name. */
  action: z.string(),
  /** The approval whose card was dismissed. */
  approvalId: z.string(),
});

/** The metadata of a `permission.suggestion_dismissed` Activity event. */
export type PermissionSuggestionDismissedMetadata = z.infer<
  typeof PermissionSuggestionDismissedMetadataSchema
>;

/** The Activity event type a dismissed Always allow suggestion lands as. */
export const PERMISSION_SUGGESTION_DISMISSED_EVENT = 'permission.suggestion_dismissed';

/**
 * The metadata a `permission.suggestion_restored` Activity event carries: an
 * Undo of a "Not now", so the suggestion can come back for that agent and
 * action. The latest of the two events for an agent and action decides.
 */
export const PermissionSuggestionRestoredMetadataSchema =
  PermissionSuggestionDismissedMetadataSchema.extend({
    /** The `permission.suggestion_dismissed` event this undid. */
    undoOf: z.string(),
  });

/** The metadata of a `permission.suggestion_restored` Activity event. */
export type PermissionSuggestionRestoredMetadata = z.infer<
  typeof PermissionSuggestionRestoredMetadataSchema
>;

/** The Activity event type an undone "Not now" lands as. */
export const PERMISSION_SUGGESTION_RESTORED_EVENT = 'permission.suggestion_restored';

/**
 * How many one-time Allows for the same agent and action, inside
 * {@link ALWAYS_SUGGESTION_WINDOW_MS}, make the next card suggest Always allow.
 */
export const ALWAYS_SUGGESTION_THRESHOLD = 3;

/** The window the one-time Allows are counted in: seven days. */
export const ALWAYS_SUGGESTION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** How Claude Code's chat modes read in the history; other runtimes' ids read as named. */
const CHAT_MODE_WORD: Record<string, string> = {
  default: 'Ask first',
  plan: 'Plan',
  acceptEdits: 'Act',
  auto: 'Auto',
  dontAsk: 'Never ask',
  bypassPermissions: 'Full autonomy',
};

/**
 * A chat's mode id as the permission history says it: "Ask first", "Full autonomy".
 *
 * @param modeId - The mode id a `chat` change recorded, or `null` for the runtime's own default.
 */
export function chatModeWord(modeId: string | null): string {
  if (modeId === null) return 'the default';
  return CHAT_MODE_WORD[modeId] ?? modeId;
}

/** The value an `account` change records for an account kept out of automatic moves. */
export const KEPT_FROM_AUTO_MOVES = 'on';

/**
 * An `account` change's value as the permission history says it.
 *
 * @param value - `'on'` for kept out of automatic moves, `null` for not.
 */
export function autoMoveWord(value: string | null): string {
  return value === KEPT_FROM_AUTO_MOVES
    ? 'Move agents here automatically turned off'
    : 'Move agents here automatically turned on';
}

/**
 * An `owner-made` change's value as the permission history says it.
 *
 * @param value - `'marked'`, `'unmarked'`, `'moved'` (a mark that stopped counting when its
 *   agent moved), or `null` for no mark.
 */
export function ownerMadeWord(value: string | null): string {
  if (value === 'marked') return 'marked as made by you';
  if (value === 'moved') return 'moved, so your mark stopped counting';
  if (value === 'unmarked') return 'marked as not made by you';
  return 'mark cleared';
}

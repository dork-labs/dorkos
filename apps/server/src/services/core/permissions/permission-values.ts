/**
 * The small pieces every permission write shares: the refusal type, the Full
 * autonomy sentence, and the reads and writes of stored override maps that
 * never reach the prototype. Kept apart from the service so the Undo
 * (`permission-undo.ts`) and the service can both use them without importing
 * each other.
 *
 * @module services/core/permissions/permission-values
 */
import {
  PERMISSION_STATES,
  isFloorArea,
  type AgentPermissions,
  type PermissionChangedMetadata,
  type PermissionState,
} from '@dorkos/shared/permissions';

import type { PermissionStop } from '@dorkos/shared/agent-runtime';
import type { PermissionWriter } from './permission-history.js';
import type { PermissionActionInfo } from './permission-service-deps.js';

/** Why the permission service refused a write or a read. */
export type PermissionErrorCode =
  | 'UNKNOWN_AREA'
  | 'INVALID_STATE'
  | 'FLOOR_NEVER_ALLOWED'
  | 'UNKNOWN_ACTION'
  | 'ACTION_HAS_NO_AREA'
  | 'ALWAYS_ASKS'
  | 'INVALID_STOP'
  | 'UNKNOWN_AGENT'
  | 'UNKNOWN_EVENT'
  | 'NOT_UNDOABLE'
  | 'PERMISSIONS_CHANGED'
  | 'UNDO_CONFLICT'
  | 'OWNER_MADE_LOCKED'
  | 'OWNER_MADE_UNAVAILABLE'
  | 'UNKNOWN_TRUSTED_SOURCE'
  | 'TOO_MANY_TRUSTED_SOURCES'
  | 'TRUSTED_SOURCE_NEVER_MATCHES'
  | 'TRUSTED_SOURCE_BAD_SCOPE'
  | 'MCP_SERVER_UNBOUND';

/** A permission write the service refused, with the HTTP status that fits it. */
export class PermissionError extends Error {
  /** Marks this class across module instances. */
  override readonly name = 'PermissionError';

  /**
   * Construct the refusal.
   *
   * @param code - Machine-readable refusal code.
   * @param message - One plain sentence a person can act on.
   * @param status - The HTTP status the route answers with.
   * @param details - Extra fields the route adds to the body (an Undo's conflicts).
   */
  constructor(
    readonly code: PermissionErrorCode,
    message: string,
    readonly status: number = 400,
    readonly details?: Record<string, unknown>
  ) {
    super(message);
  }
}

/**
 * True for a real state value.
 *
 * @param value - Anything read off a stored map.
 */
export function isState(value: unknown): value is PermissionState {
  return typeof value === 'string' && (PERMISSION_STATES as readonly string[]).includes(value);
}

/**
 * What the pages are told about how an action asks.
 *
 * @param action - The action's catalog entry.
 */
export function askFlags(
  action: Pick<PermissionActionInfo, 'alwaysAsks' | 'neverAllowed' | 'readMayAsk'>
): Pick<PermissionActionInfo, 'alwaysAsks' | 'neverAllowed' | 'readMayAsk'> {
  return {
    ...(action.alwaysAsks ? { alwaysAsks: true } : {}),
    ...(action.neverAllowed ? { neverAllowed: true } : {}),
    ...(action.readMayAsk ? { readMayAsk: true } : {}),
  };
}

/**
 * Whether this writer may not set an action to Allowed. An action that asks by default (one that
 * always asks, or one in a floor area) is a person's to allow. One that is never Allowed is nobody's.
 *
 * @param action - The action's catalog entry.
 * @param writer - Who is making the change.
 */
export function mayNotAllow(
  action: Pick<PermissionActionInfo, 'area' | 'alwaysAsks' | 'neverAllowed'>,
  writer: Pick<PermissionWriter, 'actorType'>
): boolean {
  if (action.neverAllowed) return true;
  if (writer.actorType === 'user') return false;
  return action.alwaysAsks === true || (action.area !== null && isFloorArea(action.area));
}

/**
 * Drop empty maps so an agent with no overrides writes no `permissions` at all.
 *
 * @param permissions - The agent's overrides.
 * @returns The same overrides without empty maps, or `undefined` for none.
 */
export function compact(permissions: AgentPermissions): AgentPermissions | undefined {
  const areas = permissions.areas && Object.keys(permissions.areas).length > 0;
  const actions = permissions.actions && Object.keys(permissions.actions).length > 0;
  const next: AgentPermissions = {
    ...(areas ? { areas: permissions.areas } : {}),
    ...(actions ? { actions: permissions.actions } : {}),
    ...(permissions.filesAndCommands ? { filesAndCommands: permissions.filesAndCommands } : {}),
    ...(permissions.outsideText ? { outsideText: permissions.outsideText } : {}),
  };
  return Object.keys(next).length === 0 ? undefined : next;
}

/**
 * An own-key read that never reaches the prototype.
 *
 * @param record - A stored map of states.
 * @param key - The area or action id.
 * @returns The state, or `null` for not set (or not a state).
 */
export function ownState(
  record: Record<string, unknown> | undefined,
  key: string
): PermissionState | null {
  if (!record || !Object.hasOwn(record, key)) return null;
  const value = record[key];
  return isState(value) ? value : null;
}

/** Who a setting DorkOS declined on arrival is recorded under. */
export const ARRIVAL_WRITER: PermissionWriter = {
  attribution: 'outside',
  actorType: 'system',
  actorLabel: 'DorkOS',
};

/** Who clears an uninstalled extension's tool settings: DorkOS itself. */
export const EXTENSION_REMOVAL_WRITER: PermissionWriter = {
  attribution: 'upgrade',
  actorType: 'system',
  actorLabel: 'DorkOS',
};

/**
 * The line an uninstalled extension's cleared tool settings carry (DOR-2685).
 *
 * @param extensionName - The extension's display name.
 */
export function extensionRemovedNote(extensionName: string): string {
  const name =
    extensionName
      .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60) || 'An extension';
  return `${name} was removed, so its tool settings were cleared.`;
}

/** The line a declined-on-arrival event carries. */
export const ARRIVAL_NOTE =
  "Permissions in this folder's settings file that were not stricter than everyone's " +
  'defaults were not applied. Set them in DorkOS.';

/** The line an arrival whose file could not be written back carries. */
export const ARRIVAL_WRITE_FAILED_NOTE =
  "DorkOS couldn't apply this folder's settings file, so this agent follows everyone's " +
  'defaults except where its file is stricter. Set its permissions in DorkOS.';

/**
 * The two notes the arrival screen wrote before its lines carried `origin`
 * (the release that first shipped the screen). FROZEN: they identify lines
 * already in people's histories, so they must never change, even when the
 * live notes above are reworded. Only {@link isArrivalScreenLine} reads them.
 */
const PRE_MARKER_ARRIVAL_NOTES: ReadonlySet<string> = new Set([
  "Permissions in this folder's settings file that were not stricter than everyone's " +
    'defaults were not applied. Set them in DorkOS.',
  "DorkOS couldn't apply this folder's settings file, so this agent follows everyone's " +
    'defaults except where its file is stricter. Set its permissions in DorkOS.',
]);

/**
 * Whether a history line records DorkOS clearing an uninstalled extension's
 * tool settings (DOR-2685). Such a line has no Undo: putting the settings back
 * would re-grant tools of an id that may now hold different code.
 *
 * @param metadata - The line's `permission.changed` metadata.
 */
export function isExtensionRemovalLine(
  metadata: Pick<PermissionChangedMetadata, 'origin'>
): boolean {
  return metadata.origin === 'extension-removed';
}

/**
 * Whether a history line records the arrival screen declining settings a new
 * agent's own folder brought. Such a line has no Undo: undoing it would put
 * back, in one tap, settings nobody ever chose in DorkOS, past the check that
 * refused them. A person sets them one by one on the agent's page instead.
 *
 * - `origin: 'arrival-screen'` decides it.
 * - A line with no `origin` is one of the screen's only when its note is one
 *   of the frozen notes the screen wrote before the marker existed: a release
 *   could ship the screen before the marker, and those lines must not become
 *   undoable.
 * - A line with any other `origin` is an ordinary change, whatever its note.
 *
 * @param metadata - The line's `permission.changed` metadata.
 */
export function isArrivalScreenLine(
  metadata: Pick<PermissionChangedMetadata, 'origin' | 'note'>
): boolean {
  if (metadata.origin !== undefined) return metadata.origin === 'arrival-screen';
  return metadata.note !== undefined && PRE_MARKER_ARRIVAL_NOTES.has(metadata.note);
}

/** A per-key request: a state to set, or `null` to remove the change. */
export type PermissionPatch = {
  areas?: Record<string, PermissionState | null>;
  actions?: Record<string, PermissionState | null>;
  /** An agent's own Files & commands stop; `null` = back to the default. */
  filesAndCommands?: PermissionStop | null;
};

/**
 * The patch with every action key dropped whose stored value is no longer the
 * expected one (see `setAgent`'s `expectActions`).
 *
 * @param stored - The agent's stored permissions.
 * @param patch - The requested patch.
 * @param expected - The value each action key was expected to hold.
 */
export function unchanged(
  stored: AgentPermissions,
  patch: PermissionPatch,
  expected: Record<string, PermissionState | null>
): PermissionPatch {
  const actions: Record<string, PermissionState | null> = {};
  for (const [key, value] of Object.entries(patch.actions ?? {})) {
    const matches =
      !Object.hasOwn(expected, key) || ownState(stored.actions, key) === expected[key];
    if (matches) actions[key] = value;
  }
  return { ...(patch.areas ? { areas: patch.areas } : {}), actions };
}

/**
 * The install-wide changes a move to `preset` keeps: on a move INTO Careful
 * from another preset, every area and action a person set to Blocked (Careful
 * is the way back to being asked and must never loosen anything, DOR-2739); on
 * any other move, including choosing Careful again to reset it, none.
 *
 * @param preset - The preset being chosen.
 * @param from - The preset the install is on now.
 * @param defaults - The changes on top of the old preset.
 * @returns The changes that survive the move.
 */
export function keptOnPresetMove(
  preset: string,
  from: string | null,
  defaults: { areas: Record<string, string>; actions: Record<string, string> }
): { areas: Record<string, PermissionState>; actions: Record<string, PermissionState> } {
  const intoCareful = preset === 'careful' && from !== 'careful';
  const keep = (map: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(map).filter(([, state]) => intoCareful && state === 'blocked')
    ) as Record<string, PermissionState>;
  return { areas: keep(defaults.areas), actions: keep(defaults.actions) };
}

/** The changes on top of the preset, as stored. */
type StoredDefaults = { areas: Record<string, string>; actions: Record<string, string> };

/**
 * Refuse a preset move judged against a preset or changes that differ now: what the move
 * keeps depends on them, so a raise could pass as a lowering (DOR-4355).
 *
 * @param expect - What the caller judged the move against, when it says.
 * @param config - The preset and changes as stored now.
 * @throws {PermissionError} `PERMISSIONS_CHANGED` when they differ, which every door answers
 *   `412 precondition_failed` (`routes/permission-refusals.ts`).
 */
export function refuseStalePresetMove(
  expect: { preset: string | null; defaults: unknown } | undefined,
  config: { preset: string | null; defaults: StoredDefaults }
): void {
  if (!expect) return;
  if (
    expect.preset === config.preset &&
    JSON.stringify(expect.defaults) === JSON.stringify(config.defaults)
  )
    return;
  throw new PermissionError(
    'PERMISSIONS_CHANGED',
    'Permissions changed while you were choosing. Look again and choose once more.',
    409
  );
}

/**
 * Whether moving to `preset` changes the stored settings at all.
 *
 * @param config - The preset and changes as stored now.
 * @param preset - The preset being chosen.
 * @param kept - The changes the move keeps.
 */
export function presetMoveChangesConfig(
  config: { preset: string | null; defaults: StoredDefaults },
  preset: string,
  kept: StoredDefaults
): boolean {
  return (
    config.preset !== preset ||
    Object.keys(config.defaults.areas).length > Object.keys(kept.areas).length ||
    Object.keys(config.defaults.actions).length > Object.keys(kept.actions).length
  );
}

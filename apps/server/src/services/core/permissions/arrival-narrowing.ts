/**
 * What an arriving agent's own settings may keep (spec `agent-permissions`,
 * review D1): only what is STRICTLY stricter than the defaults it would
 * otherwise follow. An entry equal to the default is dropped too, so the agent
 * inherits that setting and follows it when the default moves. Pure, so the
 * screen that writes the file back and the reader that stands in until it has
 * decide identically.
 *
 * @module services/core/permissions/arrival-narrowing
 */
import {
  PERMISSION_AREA_IDS,
  isAppRowEntry,
  resolvePermission,
  stricterOutsideText,
  type AgentPermissions,
  type PermissionAreaId,
  type PermissionChange,
  type PermissionConfigInput,
  type PermissionState,
} from '@dorkos/shared/permissions';
import type { PermissionStop } from '@dorkos/shared/agent-runtime';
import type { ActionConsent, CapabilityTier } from '@dorkos/shared/capabilities';

import { ownState } from './permission-values.js';

/** What the narrowing needs to know about one action. */
export interface NarrowingAction {
  tier: CapabilityTier;
  area: PermissionAreaId | null;
  alwaysAsks?: true;
  consent?: ActionConsent;
}

/** The defaults an arriving agent's settings are compared with. */
export interface NarrowingContext {
  config: PermissionConfigInput;
  /** Every action by id. */
  actions: ReadonlyMap<string, NarrowingAction>;
  /** The Files & commands stop everyone has, or `null` when none is set. */
  globalStop: PermissionStop | null;
  /**
   * Every per-runtime Files & commands stop that is set (DOR-3107). An agent's
   * own stop beats all of them, so an agent's file may only keep a stop no
   * looser than the strictest of these and the global one.
   */
  runtimeStops?: readonly PermissionStop[];
}

/** One dropped setting, before it is given a target. */
export type DroppedKey = Pick<PermissionChange, 'key' | 'before'>;

/** How strict a permission state is: a higher rank asks more, or refuses. */
export const STATE_RANK: Readonly<Record<PermissionState, number>> = {
  allowed: 0,
  ask: 1,
  blocked: 2,
};
/** How strict a Files & commands stop is: a higher rank asks more often. */
export const STOP_RANK: Readonly<Record<PermissionStop, number>> = { autonomy: 0, act: 1, ask: 2 };

/**
 * How many action entries of an agent's own file are read in full, far above
 * the number of actions there are. Past it an entry still tightens the agent
 * (Ask and Blocked count) and an Allowed counts as not set.
 */
const MAX_FILE_ACTIONS = 5_000;

/**
 * Narrow an arriving agent's settings to what is strictly stricter than the
 * defaults.
 *
 * @param stored - The settings its folder's file holds.
 * @param context - The defaults and the action catalog.
 * @returns What it keeps (`undefined` for nothing) and every key it dropped.
 *   An unknown action's entry is kept unless it is Allowed, since dropping a
 *   stricter one could only widen the agent.
 */
export function narrowArrivedPermissions(
  stored: AgentPermissions | undefined,
  context: NarrowingContext
): { kept: AgentPermissions | undefined; dropped: DroppedKey[]; droppedUnknown: boolean } {
  const kept: AgentPermissions = {};
  const dropped: DroppedKey[] = [];
  let droppedUnknown = false;
  if (!stored) return { kept: undefined, dropped, droppedUnknown };
  const { config } = context;
  const areas = new Map<string, PermissionState>();
  const actions = new Map<string, PermissionState>();
  const keeps = (state: PermissionState, baseline: PermissionState): boolean =>
    STATE_RANK[state] > STATE_RANK[baseline];

  for (const [area, state] of Object.entries(stored.areas ?? {})) {
    if (!(PERMISSION_AREA_IDS as readonly string[]).includes(area)) continue;
    const areaId = area as PermissionAreaId;
    const baseline = resolvePermission({ area: areaId, tier: 'act', config }).state;
    if (keeps(state, baseline)) areas.set(areaId, state);
    else {
      dropped.push({ key: { kind: 'area', area: areaId }, before: state });
    }
  }

  for (const [id, state] of Object.entries(stored.actions ?? {})) {
    const info = context.actions.get(id);
    if (!info?.area) {
      if (state === 'allowed' || widensAppRow(id, state)) droppedUnknown = true;
      else actions.set(id, state);
      continue;
    }
    const baseline = resolvePermission({
      area: info.area,
      actionId: id,
      tier: info.tier,
      config,
      ...(info.alwaysAsks ? { alwaysAsks: true } : {}),
      // Everyone's Allowed on this action runs it, so an Ask in the file is stricter and stays.
      liftsAlwaysAsks: true,
    }).state;
    if (keeps(state, baseline)) actions.set(id, state);
    else {
      dropped.push({ key: { kind: 'action', action: id, area: info.area }, before: state });
    }
  }

  if (areas.size > 0) kept.areas = Object.fromEntries(areas);
  if (actions.size > 0) kept.actions = Object.fromEntries(actions);

  if (stored.filesAndCommands) {
    const stop = stored.filesAndCommands;
    // With no stop set for everyone the runtime decides, so only Ask first is
    // certainly stricter than whatever that is.
    const stricter = context.globalStop
      ? STOP_RANK[stop] > STOP_RANK[context.globalStop]
      : stop === 'ask';
    // It beats every runtime's own stop too, so it may be no looser than any of them.
    const strictest = (context.runtimeStops ?? []).every((s) => STOP_RANK[stop] >= STOP_RANK[s]);
    if (stricter && strictest) kept.filesAndCommands = stored.filesAndCommands;
    else dropped.push({ key: { kind: 'files' }, before: stored.filesAndCommands });
  }

  // Ask is the strictest Outside text stop, so it is the only one an arriving file may keep: any
  // other could loosen an agent that inherits Ask (spec `fewer-asks` §7.3).
  if (stored.outsideText === 'ask') kept.outsideText = 'ask';
  else if (stored.outsideText)
    dropped.push({ key: { kind: 'outside-text' }, before: stored.outsideText });

  const held = holdActions(kept, undefined, context);
  const empty = !held.areas && !held.actions && !held.filesAndCommands && !held.outsideText;
  return { kept: empty ? undefined : held, dropped, droppedUnknown };
}

/**
 * Whether a folder's own entry on a connected-app row could widen the agent. Its rows come before
 * everyone's, so an Ask there would answer where everyone's says Blocked; only Blocked can't.
 */
function widensAppRow(id: string, state: PermissionState): boolean {
  return state !== 'blocked' && isAppRowEntry(id);
}

/** The stricter of two states. */
function stricterState(a: PermissionState, b: PermissionState): PermissionState {
  return STATE_RANK[a] >= STATE_RANK[b] ? a : b;
}

/**
 * Hold every action at least as strict as the reference settings answer it.
 *
 * Settings are combined key by key, but what a person reads is the answer for
 * one action, so that answer is what gets compared and, where needed, pinned.
 *
 * @param settings - The combined settings so far.
 * @param reference - What a person set, or `undefined` for the defaults.
 * @param context - The defaults and the action catalog.
 */
export function holdActions(
  settings: AgentPermissions,
  reference: AgentPermissions | undefined,
  context: NarrowingContext
): AgentPermissions {
  if (!settings.areas && !settings.actions && !reference?.areas && !reference?.actions) {
    return settings;
  }
  const pins = new Map<string, PermissionState>();
  for (const [id, info] of context.actions) {
    if (!info.area) continue;
    const { area, tier } = info;
    // Both kinds of turn, since a stranger's reads an area's Allowed as Ask.
    for (const strangerTurn of [false, true]) {
      const answer = (agent: AgentPermissions | undefined): PermissionState =>
        resolvePermission({
          area,
          actionId: id,
          tier,
          config: context.config,
          agent,
          strangerTurn,
          consent: info.consent,
          ...(info.alwaysAsks ? { alwaysAsks: true } : {}),
          liftsAlwaysAsks: true,
        }).state;
      const least = answer(reference);
      if (STATE_RANK[answer(settings)] < STATE_RANK[least]) {
        pins.set(id, stricterState(pins.get(id) ?? least, least));
      }
    }
  }
  if (pins.size === 0) return settings;
  return { ...settings, actions: { ...settings.actions, ...Object.fromEntries(pins) } };
}

/**
 * Key by key, the STRICTER of an agent's own settings file and what a person
 * last set for it (DOR-3107). A key either side leaves out stands at its
 * default. The file can tighten the agent, never loosen it past the person's
 * value: an agent that writes Full autonomy into its own file still runs at
 * whatever a person chose.
 *
 * A result equal to the default is left out unless one side set it outright,
 * so the agent keeps following a default it never overrode. Allowed counts only
 * where a person set it, and no action ends up looser than a person's settings
 * answer it ({@link holdActions}).
 *
 * @param file - The settings the agent's folder holds.
 * @param floor - What a person last set, or `undefined` for the defaults.
 * @param context - The defaults and the action catalog.
 * @returns The settings every reader acts on, or `undefined` for none.
 */
export function stricterPermissions(
  file: AgentPermissions | undefined,
  floor: AgentPermissions | undefined,
  context: NarrowingContext
): AgentPermissions | undefined {
  const out: AgentPermissions = {};
  const { config } = context;

  const areas = new Map<string, PermissionState>();
  for (const area of PERMISSION_AREA_IDS) {
    const a = ownState(file?.areas, area);
    const b = ownState(floor?.areas, area);
    if (!a && !b) continue;
    const base = resolvePermission({ area, tier: 'act', config }).state;
    const result = stricterState(a ?? base, b ?? base);
    if (result === b || (result === a && a !== 'allowed')) areas.set(area, result);
  }
  if (areas.size > 0) out.areas = Object.fromEntries(areas);

  const actions = new Map<string, PermissionState>();
  // The file's own entries come first, so the position counts them.
  const ids = new Set([...Object.keys(file?.actions ?? {}), ...Object.keys(floor?.actions ?? {})]);
  let position = 0;
  for (const id of ids) {
    position += 1;
    const own = ownState(file?.actions, id);
    const a = own === 'allowed' && position > MAX_FILE_ACTIONS ? null : own;
    const b = ownState(floor?.actions, id);
    const info = context.actions.get(id);
    let result: PermissionState | null;
    if (info?.area) {
      const base = resolvePermission({
        area: info.area,
        actionId: id,
        tier: info.tier,
        config,
        ...(info.alwaysAsks ? { alwaysAsks: true } : {}),
      }).state;
      result = stricterState(a ?? base, b ?? base);
    } else if (a && b) {
      result = stricterState(a, b);
    } else {
      // An action the catalog does not know has no default to compare with:
      // keep a one-sided entry only when it cannot widen the agent.
      const only = a ?? b;
      result = only === 'allowed' || (a && widensAppRow(id, a)) ? null : only;
    }
    if (result && (result === b || (result === a && a !== 'allowed'))) actions.set(id, result);
  }
  if (actions.size > 0) out.actions = Object.fromEntries(actions);

  const a = file?.filesAndCommands;
  const b = floor?.filesAndCommands;
  let files: PermissionStop | undefined;
  if (a && b) files = STOP_RANK[a] >= STOP_RANK[b] ? a : b;
  // What a person set always stands: an agent deleting it never loosens it.
  else if (b) files = b;
  // The agent's own value, with no person's beside it, beats every server
  // stop, so it stands only when it is no looser than the strictest of them.
  // With none set at all the runtime decides, and only Ask first is surely no
  // looser than whatever that is.
  else if (a) {
    const stops = [
      ...(context.globalStop ? [context.globalStop] : []),
      ...(context.runtimeStops ?? []),
    ];
    const strictest = stops.reduce<PermissionStop | null>(
      (acc, stop) => (acc === null || STOP_RANK[stop] > STOP_RANK[acc] ? stop : acc),
      null
    );
    files = strictest
      ? STOP_RANK[a] >= STOP_RANK[strictest]
        ? a
        : undefined
      : a === 'ask'
        ? a
        : undefined;
  }
  if (files) out.filesAndCommands = files;

  // Outside text (spec `fewer-asks` §7.1): what a person set stands, and the file can only tighten
  // it. The file's own value alone stands only at Ask, the one stop surely no looser than what
  // the agent inherits.
  const ownText = file?.outsideText;
  const personText = floor?.outsideText;
  const text =
    ownText && personText
      ? stricterOutsideText(ownText, personText)
      : (personText ?? (ownText === 'ask' ? ownText : undefined));
  if (text) out.outsideText = text;

  const held = holdActions(out, floor, context);
  const empty = !held.areas && !held.actions && !held.filesAndCommands && !held.outsideText;
  return empty ? undefined : held;
}

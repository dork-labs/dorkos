/**
 * The one resolution rule of the permission model: given an action, its area
 * and tier, the install's defaults and (optionally) the calling agent's own
 * overrides, what state applies and why (spec `agent-permissions` D4).
 *
 * Pure and I/O-free on purpose: the server gate, the tool-list builders and the
 * client's permissions pages all call the same function, so the switch a person
 * reads can never disagree with what the gate enforces.
 *
 * @module shared/permissions/resolve-permission
 */
import type { ActionConsent, CapabilityTier } from '../capabilities.js';
import type { PermissionStop } from '../agent-runtime.js';
import { isFloorArea } from './permission-areas.js';
import { presetTableFor } from './permission-presets.js';
import {
  PERMISSION_STATES,
  type AgentPermissions,
  type PermissionAreaId,
  type PermissionOverrides,
  type PermissionPreset,
  type PermissionSource,
  type PermissionState,
} from './permission-schemas.js';

/** The answer the resolver gives: a state, and where it came from. */
export interface ResolvedPermission {
  /** The area the action belongs to. */
  area: PermissionAreaId;
  /** The state that applies. */
  state: PermissionState;
  /** The layer that decided (after the post-rules). */
  source: PermissionSource;
  /** The coarse answer every "why?" line starts from. */
  layer: 'agent' | 'default' | 'floor';
  /**
   * True when the third-party-code rule, or the rule for an unidentified caller
   * or a stranger's turn, turned an area-level Allowed on a destructive action
   * into Ask; or the standing-grant rule turned one on any action into Ask
   * (DOR-3703). Either way, only a setting for the action itself allows it.
   */
  destructiveAsk?: true;
  /**
   * True when a setting for the action itself decided, not its area's: an
   * agent's or the install's action entry, or the preset's own entry for the
   * action (which also reports `source: 'preset'`). Absent for an area-level one.
   */
  actionLevel?: true;
}

/** The install-wide half of the model: the preset and the changes on top of it. */
export interface PermissionConfigInput {
  /** The chosen preset, or `null` for not chosen yet (resolves as Trusted). */
  preset: PermissionPreset | null;
  /** The changes a person made on top of the preset. */
  defaults: PermissionOverrides;
}

/** Input to {@link resolvePermission}. */
export interface ResolvePermissionInput {
  /** The action's declared area. */
  area: PermissionAreaId;
  /**
   * The capability id or hand-registered tool name. Absent asks the area-level
   * question only: how an area another action's input reaches is set, where
   * that action's own entries, which belong to its own area, do not apply.
   */
  actionId?: string;
  /** The action's declared tier. */
  tier: CapabilityTier;
  /** The install's permission config. */
  config: PermissionConfigInput;
  /** The calling agent's overrides; absent for an unidentified caller. */
  agent?: AgentPermissions;
  /** A revoked or expired identity: always Blocked. */
  inactive?: boolean;
  /**
   * An action that asks by default whatever its area says, such as one whose
   * card shows the change it would make, old → new (DOR-2328). A stored Allowed
   * resolves to Ask, source `always-asks`, except one saved on this exact action
   * where {@link liftsAlwaysAsks} is set.
   */
  alwaysAsks?: boolean;
  /**
   * Honour an Allowed saved on this exact action over {@link alwaysAsks} and over
   * a floor area: an agent's or everyone's action entry, never an area's or a
   * preset's. Off unless a caller says so, and it does nothing for an
   * unidentified caller or a stranger's turn.
   */
  liftsAlwaysAsks?: boolean;
  /**
   * What the action's consent is about. `'third-party-code'` marks an action
   * that puts code someone else wrote where DorkOS will run it; an area-level
   * Allowed on such a destructive action still asks. `'standing-grant'` marks
   * one that arms work nobody will be watching (DOR-3703); an area-level
   * Allowed on it still asks, whatever its tier.
   */
  consent?: ActionConsent;
  /**
   * The caller presented no agent identity and is not a trusted one. An
   * area-level Allowed on a destructive action still asks: trusted by default
   * is for our own agents (ADR 261006-225605), and DorkOS cannot place this
   * caller among them. So does a change to permissions, which an unidentified
   * caller could otherwise turn on itself or on any agent.
   */
  unidentified?: boolean;
  /**
   * The calling turn read words from outside the owner's circle: a stranger's
   * message, or one DorkOS could not vouch for (spec `trusted-by-default-flip`
   * §4.7). Held to the same two rules as {@link unidentified}: a destructive
   * action and a change to permissions still ask, because trust never extends
   * to strangers.
   */
  strangerTurn?: boolean;
}

const AGENT_SOURCES: ReadonlySet<PermissionSource> = new Set(['agent-action', 'agent-area']);
const AREA_LEVEL_SOURCES: ReadonlySet<PermissionSource> = new Set([
  'agent-area',
  'default-area',
  'preset',
]);
const SAVED_ACTION_SOURCES: ReadonlySet<PermissionSource> = new Set([
  'agent-action',
  'default-action',
]);

/** True when `value` is one of the three states (guards a hand-edited file). */
function isState(value: unknown): value is PermissionState {
  return typeof value === 'string' && (PERMISSION_STATES as readonly string[]).includes(value);
}

/**
 * One saved state by its key, or `undefined` when there is none or it isn't a state. An own-property
 * read, so an id like `__proto__` never reaches the prototype.
 *
 * @param record - The saved entries.
 * @param key - The action's or area's id.
 */
export function ownState(
  record: Readonly<Record<string, PermissionState>> | undefined,
  key: string | undefined
): PermissionState | undefined {
  if (!record || key === undefined || !Object.prototype.hasOwnProperty.call(record, key)) {
    return undefined;
  }
  const value = record[key];
  return isState(value) ? value : undefined;
}

/** The layer-6 answer: the preset table (Trusted while none is chosen). */
function fromPreset(input: ResolvePermissionInput): {
  state: PermissionState;
  source: PermissionSource;
  actionLevel: boolean;
} {
  const table = presetTableFor(input.config.preset);
  const actionState = ownState(table.actions, input.actionId);
  if (actionState) return { state: actionState, source: 'preset', actionLevel: true };
  return { state: table.areas[input.area], source: 'preset', actionLevel: false };
}

/**
 * Resolve the permission state for one action.
 *
 * Precedence, first match wins: inactive identity, the agent's action entry,
 * the agent's area entry, the default action entry, the default area entry,
 * then the preset. Then the post-rules: an area-level Allowed on a destructive
 * action that runs third-party code, or that an unidentified caller or a
 * stranger's turn makes, becomes Ask, and so does one on any standing-grant
 * action; such a caller's Allowed on the
 * Permissions area becomes Ask; Allowed in a floor area
 * becomes Ask, and so does Allowed on an action that always asks, unless either
 * was saved on that exact action and the caller honours it (`liftsAlwaysAsks`).
 *
 * @param input - The action, its area and tier, the config and the agent.
 */
export function resolvePermission(input: ResolvePermissionInput): ResolvedPermission {
  const { area, actionId, agent, config } = input;
  if (input.inactive) {
    return { area, state: 'blocked', source: 'inactive', layer: 'agent' };
  }

  let state: PermissionState;
  let source: PermissionSource;
  let actionLevel: boolean;

  const agentAction = ownState(agent?.actions, actionId);
  const agentArea = ownState(agent?.areas, area);
  const defaultAction = ownState(config.defaults.actions, actionId);
  const defaultArea = ownState(config.defaults.areas, area);
  if (agentAction) {
    [state, source, actionLevel] = [agentAction, 'agent-action', true];
  } else if (agentArea) {
    [state, source, actionLevel] = [agentArea, 'agent-area', false];
  } else if (defaultAction) {
    [state, source, actionLevel] = [defaultAction, 'default-action', true];
  } else if (defaultArea) {
    [state, source, actionLevel] = [defaultArea, 'default-area', false];
  } else {
    ({ state, source, actionLevel } = fromPreset(input));
  }

  const untrusted = input.unidentified === true || input.strangerTurn === true;
  let destructiveAsk: true | undefined;
  if (
    ((input.tier === 'destructive' && (input.consent === 'third-party-code' || untrusted)) ||
      input.consent === 'standing-grant') &&
    state === 'allowed' &&
    !actionLevel &&
    AREA_LEVEL_SOURCES.has(source)
  ) {
    state = 'ask';
    destructiveAsk = true;
  }

  // Only a choice on this exact action lifts a built-in Ask, and never for a caller DorkOS can't trust.
  const lifted = input.liftsAlwaysAsks === true && !untrusted && SAVED_ACTION_SOURCES.has(source);
  if (
    state === 'allowed' &&
    ((isFloorArea(area) && !lifted) || (untrusted && area === 'permissions'))
  ) {
    return { area, state: 'ask', source: 'floor', layer: 'floor' };
  }
  if (state === 'allowed' && input.alwaysAsks && !lifted) {
    return { area, state: 'ask', source: 'always-asks', layer: 'floor' };
  }

  const layer = AGENT_SOURCES.has(source) ? 'agent' : 'default';
  return {
    area,
    state,
    source,
    layer,
    ...(destructiveAsk ? { destructiveAsk } : {}),
    ...(actionLevel ? { actionLevel: true as const } : {}),
  };
}

/** Where a Files & commands stop came from. */
export type FilesAndCommandsSource = 'agent' | 'runtime' | 'default' | 'runtime-own';

/**
 * Resolve the Files & commands trust stop for one agent: the agent's own stop,
 * then the per-runtime default, then the global default, then the runtime's
 * own behaviour (`stop: null`).
 *
 * @param input - The agent's stop and the two stored defaults.
 */
export function resolveFilesAndCommands(input: {
  agent?: { filesAndCommands?: PermissionStop };
  perRuntime?: PermissionStop | null;
  global?: PermissionStop | null;
}): { stop: PermissionStop | null; source: FilesAndCommandsSource } {
  if (input.agent?.filesAndCommands) return { stop: input.agent.filesAndCommands, source: 'agent' };
  if (input.perRuntime) return { stop: input.perRuntime, source: 'runtime' };
  if (input.global) return { stop: input.global, source: 'default' };
  return { stop: null, source: 'runtime-own' };
}

/**
 * What stays of the choices a person made for an agent when nobody is choosing
 * now: the agent left, arrived, or is held at the defaults.
 *
 * One rule covers every key: the result is never looser than the defaults, and,
 * wherever a person chose something other than the loosest value, never looser
 * than that choice either. A choice that cannot be compared for certain becomes
 * the strictest value instead of going away, since a missing key would let the
 * agent follow a looser setting.
 *
 * @module services/core/permissions/person-set/keep-stricter
 */
import {
  PERMISSION_AREA_IDS,
  resolvePermission,
  type AgentPermissions,
  type PermissionAreaId,
  type PermissionState,
} from '@dorkos/shared/permissions';
import type { PermissionStop } from '@dorkos/shared/agent-runtime';
import { holdActions, STOP_RANK, type NarrowingContext } from '../arrival-narrowing.js';
import { compact } from '../permission-values.js';

/** An Ask becomes Blocked where the default is Blocked; Allowed is not kept. */
function keptState(state: PermissionState, base: PermissionState | null): PermissionState | null {
  if (state === 'allowed') return null;
  return base === 'blocked' ? 'blocked' : state;
}

/** Act stays only where it is no looser than every stop the agent could follow. */
function keptStop(stop: PermissionStop, context: NarrowingContext): PermissionStop | null {
  if (stop === 'autonomy') return null;
  const { globalStop, runtimeStops = [] } = context;
  // With no stop set for everyone the runtime decides, which cannot be compared.
  const certain =
    globalStop !== null &&
    [globalStop, ...runtimeStops].every((s) => STOP_RANK[stop] >= STOP_RANK[s]);
  return certain ? stop : 'ask';
}

/**
 * Narrow the settings a person chose for an agent, as described above.
 *
 * @param settings - What a person set, or `undefined` for nothing.
 * @param context - The defaults and the action catalog.
 * @returns What stays, or `undefined` for nothing.
 */
export function keepStricterChoices(
  settings: AgentPermissions | undefined,
  context: NarrowingContext
): AgentPermissions | undefined {
  if (!settings) return undefined;
  const { config } = context;

  const areas = new Map<string, PermissionState>();
  for (const [area, state] of Object.entries(settings.areas ?? {})) {
    // An area this version does not know has no default, so its Ask or Blocked stays.
    const base = (PERMISSION_AREA_IDS as readonly string[]).includes(area)
      ? resolvePermission({ area: area as PermissionAreaId, tier: 'act', config }).state
      : null;
    const kept = keptState(state, base);
    if (kept) areas.set(area, kept);
  }

  const actions = new Map<string, PermissionState>();
  for (const [id, state] of Object.entries(settings.actions ?? {})) {
    const info = context.actions.get(id);
    const base = info?.area
      ? resolvePermission({
          area: info.area,
          actionId: id,
          tier: info.tier,
          config,
          ...(info.alwaysAsks ? { alwaysAsks: true } : {}),
        }).state
      : null;
    const kept = keptState(state, base);
    if (kept) actions.set(id, kept);
  }

  const stop = settings.filesAndCommands && keptStop(settings.filesAndCommands, context);
  const { outsideText } = settings;
  const kept: AgentPermissions = {
    ...(areas.size > 0 ? { areas: Object.fromEntries(areas) } : {}),
    ...(actions.size > 0 ? { actions: Object.fromEntries(actions) } : {}),
    ...(stop ? { filesAndCommands: stop } : {}),
    // What everyone has for Outside text can move either way, so any limit becomes Ask.
    ...(outsideText && outsideText !== 'off' ? { outsideText: 'ask' as const } : {}),
  };
  // An area answers for its actions, so each action is held to both answers.
  return compact(holdActions(holdActions(kept, undefined, context), settings, context));
}

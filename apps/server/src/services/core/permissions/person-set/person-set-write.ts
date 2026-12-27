/**
 * What one write puts in the person-set record (DOR-3107), and the pure step
 * that applies it to one agent's settings.
 *
 * A write names the keys it chose, never the settings it was built from: those
 * combine the agent's own file, the defaults and the record itself, so a copy
 * of them would keep values nobody picked. The seed replays the permission
 * history through the same step ({@link applyChosenKey}), so a change reads the
 * same whether it is recorded as it happens or from the history.
 *
 * @module services/core/permissions/person-set/person-set-write
 */
import {
  OUTSIDE_TEXT_RANK,
  OutsideTextStopValueSchema,
  PERMISSION_AREA_IDS,
  resolvePermission,
  type AgentPermissions,
  type OutsideTextStop,
  type PermissionChange,
  type PermissionState,
} from '@dorkos/shared/permissions';
import type { PermissionStop } from '@dorkos/shared/agent-runtime';
import { PERMISSION_STOPS } from '@dorkos/shared/permission-semantics';
import { holdActions, STATE_RANK, STOP_RANK, type NarrowingContext } from '../arrival-narrowing.js';
import { compact, isState, ownState, type PermissionPatch } from '../permission-values.js';
import { keepStricterChoices } from './keep-stricter.js';

/** One key a write chose, and the value it chose: `null` is back to the default. */
export interface ChosenKey {
  /** The key, as the permission history names it; an unknown action needs no area. */
  key:
    PermissionChange['key'] | { kind: 'area'; area: string } | { kind: 'action'; action: string };
  after: string | null;
}

/** What one write to an agent's settings means for the person-set record. */
export type PersonSetWrite =
  /** These keys were chosen; every other key stays as it is. */
  | { kind: 'chose'; keys: readonly ChosenKey[] }
  /**
   * An Undo found these keys already back. The agent's own file may be all that
   * put them back, so each is saved where the agent gets no looser than what was
   * chosen last, and any other is not: the Undo has no history line to show it.
   */
  | { kind: 'set-back'; keys: readonly ChosenKey[] }
  /** The agent follows a preset: every area, action and Files & commands stop goes. */
  | { kind: 'follow-preset' }
  /** An extension's tools went: every action under `prefix`, but the states in `keep`. */
  | { kind: 'forget-extension'; prefix: string; keep: readonly PermissionState[] }
  /**
   * An agent arrived or left. Nobody chose anything, so what was chosen before
   * can only stay or get stricter ({@link keepStricterChoices}).
   */
  | { kind: 'keep-stricter' };

/**
 * The write for a patch: every key it names, whether or not its value moves. A
 * person who picks the value the agent's file already has chose it all the same.
 *
 * @param patch - The keys and their values, `null` for back to the default.
 */
export function chose(
  patch: PermissionPatch & { outsideText?: OutsideTextStop | null }
): Extract<PersonSetWrite, { kind: 'chose' }> {
  const keys: ChosenKey[] = [];
  for (const [area, after] of Object.entries(patch.areas ?? {})) {
    keys.push({ key: { kind: 'area', area }, after });
  }
  for (const [action, after] of Object.entries(patch.actions ?? {})) {
    keys.push({ key: { kind: 'action', action }, after });
  }
  if (patch.filesAndCommands !== undefined) {
    keys.push({ key: { kind: 'files' }, after: patch.filesAndCommands });
  }
  if (patch.outsideText !== undefined) {
    keys.push({ key: { kind: 'outside-text' }, after: patch.outsideText });
  }
  return { kind: 'chose', keys };
}

/** The map with one key set, or removed for anything that is not a state. */
function withState(
  states: Record<string, PermissionState> | undefined,
  key: string,
  after: string | null
): Record<string, PermissionState> {
  const next = new Map(Object.entries(states ?? {}));
  if (isState(after)) next.set(key, after);
  else next.delete(key);
  return Object.fromEntries(next);
}

/**
 * The settings with one chosen key applied. A key that is not one of an
 * agent's own settings (a chat's mode, a preset) changes nothing.
 *
 * @param settings - The settings so far.
 * @param chosen - The key and its value.
 */
export function applyChosenKey(settings: AgentPermissions, chosen: ChosenKey): AgentPermissions {
  const { key, after } = chosen;
  switch (key.kind) {
    case 'area':
      return { ...settings, areas: withState(settings.areas, key.area, after) };
    case 'action':
      return { ...settings, actions: withState(settings.actions, key.action, after) };
    case 'files': {
      const { filesAndCommands: _previous, ...rest } = settings;
      const stop = PERMISSION_STOPS.find((s): s is PermissionStop => s === after);
      return stop ? { ...rest, filesAndCommands: stop } : rest;
    }
    case 'outside-text': {
      const { outsideText: _previous, ...rest } = settings;
      const stop = OutsideTextStopValueSchema.safeParse(after);
      return stop.success ? { ...rest, outsideText: stop.data } : rest;
    }
    default:
      return settings;
  }
}

/** Where one key stands in the settings: how strict what is held and what is wanted are. */
function rankOf(settings: AgentPermissions, { key, after }: ChosenKey) {
  const of = (ranks: Readonly<Record<string, number>>, held: string | null | undefined) => ({
    held: held ? ranks[held]! : null,
    after: after === null ? null : (ranks[after] ?? -1),
  });
  switch (key.kind) {
    case 'area':
      return of(STATE_RANK, ownState(settings.areas, key.area));
    case 'action':
      return of(STATE_RANK, ownState(settings.actions, key.action));
    case 'files':
      return of(STOP_RANK, settings.filesAndCommands);
    case 'outside-text':
      return of(OUTSIDE_TEXT_RANK, settings.outsideText);
    default:
      return null;
  }
}

/** How strict an area or action is with nothing chosen for it, or `null` where nothing says. */
function defaultRank({ key }: ChosenKey, { config, actions }: NarrowingContext): number | null {
  if (key.kind === 'area') {
    const area = PERMISSION_AREA_IDS.find((id) => id === key.area);
    return area ? STATE_RANK[resolvePermission({ area, tier: 'act', config }).state] : null;
  }
  if (key.kind !== 'action') return null;
  // Its answer depends on its area too, so `holdActions` compares it.
  return actions.get(key.action)?.area ? Infinity : null;
}

/** Whether a key that is already back can be saved with the key itself getting no looser. */
function staysAsStrict(
  settings: AgentPermissions,
  chosen: ChosenKey,
  defaults: NarrowingContext
): boolean {
  const rank = rankOf(settings, chosen);
  if (!rank) return false;
  // Nothing chosen yet: anything but the loosest value is worth keeping.
  if (rank.held === null) return (rank.after ?? 0) > 0;
  return (rank.after ?? defaultRank(chosen, defaults) ?? 0) >= rank.held;
}

/**
 * The settings with the keys an Undo found already back, saved only where no
 * action's answer gets looser. They are tried together first, since one may be
 * safe only beside another, and then one by one.
 */
function setBack(
  before: AgentPermissions,
  keys: readonly ChosenKey[],
  defaults: NarrowingContext
): AgentPermissions {
  const save = (so: AgentPermissions, some: readonly ChosenKey[]): AgentPermissions | null => {
    if (!some.every((key) => staysAsStrict(so, key, defaults))) return null;
    const next = some.reduce(applyChosenKey, so);
    // The very same settings back means no action needed holding.
    return holdActions(next, so, defaults) === next ? next : null;
  };
  return save(before, keys) ?? keys.reduce((so, key) => save(so, [key]) ?? so, before);
}

/**
 * One agent's settings after a write.
 *
 * @param settings - Its settings before, or `undefined` for none.
 * @param write - What the write chose.
 * @param defaults - The live defaults, read only when the write is held to them.
 * @returns The settings after, or `undefined` when nothing is left.
 */
export function applyPersonSetWrite(
  settings: AgentPermissions | undefined,
  write: PersonSetWrite,
  defaults: () => NarrowingContext
): AgentPermissions | undefined {
  const before = settings ?? {};
  switch (write.kind) {
    case 'chose':
      return compact(write.keys.reduce(applyChosenKey, before));
    case 'set-back':
      return compact(setBack(before, write.keys, defaults()));
    case 'follow-preset':
      return compact({ outsideText: before.outsideText });
    case 'forget-extension': {
      const actions = Object.entries(before.actions ?? {}).filter(
        ([id, state]) => !id.startsWith(write.prefix) || write.keep.includes(state)
      );
      return compact({ ...before, actions: Object.fromEntries(actions) });
    }
    case 'keep-stricter':
      return keepStricterChoices(settings, defaults());
  }
}

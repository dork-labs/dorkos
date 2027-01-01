/**
 * Undo from the permission history (spec `agent-permissions` D14): set every
 * key a recorded `permission.changed` event moved back to its value before, as
 * one new audited change. Called by `PermissionService.undo`, which lends it
 * its dependencies and write helpers.
 *
 * @module services/core/permissions/permission-undo
 */
import {
  PERMISSION_ANSWERED_EVENT,
  PERMISSION_AREA_IDS,
  PERMISSION_CHANGED_EVENT,
  PERMISSION_SUGGESTION_DISMISSED_EVENT,
  PermissionChangedMetadataSchema,
  isFloorArea,
  type AgentPermissions,
  type PermissionAreaId,
  type PermissionChange,
  type PermissionPreset,
  type PermissionState,
  type PermissionUndoSkip,
  type UndoPermissionChangeResponse,
} from '@dorkos/shared/permissions';
import type { PermissionStop } from '@dorkos/shared/agent-runtime';
import { PERMISSION_STOPS } from '@dorkos/shared/permission-semantics';

import type { PermissionChangeRecord, PermissionWriter } from './permission-history.js';
import type {
  PermissionActionInfo,
  PermissionAgentRef,
  PermissionServiceDeps,
} from './permission-service.js';
import {
  PermissionError,
  mayNotAllow,
  compact,
  isArrivalScreenLine,
  isExtensionRemovalLine,
  isState,
  ownState,
} from './permission-values.js';
import { isGoneAppRow, mayNotSetRowBack } from './app-rows/forget-entries.js';
import { chatModeNow, setChatsBack } from './existing-chats-raise.js';
import { autoMoveFlagNow, setAutoMoveFlagsBack } from './kept-from-auto-moves.js';
import { ownerMadeNow, setOwnerMadeBack } from './owner-made-writes.js';
import { setTrustedSourcesBack, trustedSourceNow } from './trusted-source-writes.js';
import { outsideTextNow, setOutsideTextBack } from './outside-text-writes.js';
import type { ChosenKey } from './person-set/person-set-write.js';
import { undoSuggestionDismissal } from './undo/suggestion-undo.js';

/** What the service lends an Undo. */
export interface UndoContext {
  /** The service's dependencies: config, agents, Activity. */
  deps: PermissionServiceDeps;
  /** Every action by id, for areas and titles. */
  actions: ReadonlyMap<string, PermissionActionInfo>;
  /** The target a change to one agent records. */
  agentTarget: (agent: PermissionAgentRef) => PermissionChange['target'];
  /** Record the Undo as one `permission.changed` event. */
  record: (record: Omit<PermissionChangeRecord, 'actionTitle'>) => Promise<void>;
}

/**
 * Undo one recorded permission change (spec `agent-permissions` D14): write
 * each key back to its recorded `before`, as ONE new `permission.changed`
 * event with `surface: 'undo'` and `undoOf`, itself undoable.
 *
 * ## A key that moved on is a conflict, never silently overwritten
 *
 * For each recorded change, the key's value now is compared with the value
 * the change wrote (its `after`), the compare-and-set the request card's own
 * reversal uses. When it differs, setting it back would also undo whatever
 * changed it since:
 *
 * - a change to one target (the defaults, or one agent) is all or nothing:
 *   any conflict refuses the whole Undo with 409 `UNDO_CONFLICT`, listing
 *   each conflict, and writes nothing;
 * - a change that reached several targets (a default and the agents brought
 *   along with it) sets back every target that still matches and reports the
 *   rest as `skipped`; only when none still matches is it refused;
 * - `force` sets every key back regardless.
 *
 * A preset switch (an event with `presetSnapshot`) is one unit: its preset,
 * the default changes it cleared and its Files & commands stop go back
 * together or not at all. They go back from the recorded changes, which hold
 * exactly what the snapshot holds for every key the switch touched, so a
 * default changed since that the switch never touched is left as it is.
 *
 * ## What an Undo can never do
 *
 * - write Allowed in a locked area (Safety limits, Permissions, Reach &
 *   secrets): such a key is left alone and reported as `floor`, `force` or
 *   not. A change made outside DorkOS may have recorded such a value; putting
 *   it back would be a widening no door of DorkOS accepts;
 * - run for anyone but a person: the route clears the person bars first, so
 *   an agent cannot use Undo to widen its own permissions, and a change an
 *   agent's settings file made outside DorkOS can only be undone by a person.
 *
 * An answer on a request card is not a change (409 `NOT_UNDOABLE`): it
 * already happened. An Always allow's own `permission.changed` row is.
 *
 * @param ctx - The service's dependencies and the helpers it lends.
 * @param eventId - The `permission.changed` event to undo.
 * @param input - `force` to set back keys that changed since.
 * @param writer - Who is undoing it.
 * @returns What the Undo changed, and what it left alone.
 * @throws {PermissionError} `UNKNOWN_EVENT` (404), `NOT_UNDOABLE` (409),
 *   `UNDO_CONFLICT` (409, with `conflicts`).
 */
export async function undoPermissionChange(
  ctx: UndoContext,
  eventId: string,
  input: { force?: boolean },
  writer: PermissionWriter
): Promise<UndoPermissionChangeResponse> {
  const { deps, actions } = ctx;
  const event = deps.activity ? await deps.activity.get(eventId) : undefined;
  if (!event || event.category !== 'permissions') {
    throw new PermissionError(
      'UNKNOWN_EVENT',
      'That permission change is not in the history.',
      404
    );
  }
  if (event.eventType === PERMISSION_ANSWERED_EVENT) {
    throw new PermissionError(
      'NOT_UNDOABLE',
      'An answer on a request card already happened, so it can’t be undone. Change the setting instead.',
      409
    );
  }
  if (event.eventType === PERMISSION_SUGGESTION_DISMISSED_EVENT) {
    return undoSuggestionDismissal(deps, event, writer);
  }
  const parsed =
    event.eventType === PERMISSION_CHANGED_EVENT
      ? PermissionChangedMetadataSchema.safeParse(event.metadata)
      : undefined;
  if (!parsed?.success || parsed.data.changes.length === 0) {
    throw new PermissionError(
      'NOT_UNDOABLE',
      'This line in the history is not a change to undo.',
      409
    );
  }
  const metadata = parsed.data;
  if (isExtensionRemovalLine(metadata)) {
    throw new PermissionError(
      'NOT_UNDOABLE',
      "These settings went with an extension that was removed, so Undo can't put them back.",
      409
    );
  }
  if (isArrivalScreenLine(metadata)) {
    throw new PermissionError(
      'NOT_UNDOABLE',
      "DorkOS didn't apply these settings from the agent's own folder, so Undo can't put them back. Set any you want on the agent's page.",
      409
    );
  }
  const force = input.force === true;

  const config = deps.config.get();
  const stops = deps.config.trustStops();
  const agents = new Map(deps.agents.list().map((a) => [a.id, a]));
  const storedByAgent = new Map<string, AgentPermissions>();
  for (const change of metadata.changes) {
    if (change.target.kind !== 'agent' || storedByAgent.has(change.target.agentId)) continue;
    const agent = agents.get(change.target.agentId);
    if (!agent) continue;
    storedByAgent.set(agent.id, (await deps.agents.readPermissions(agent.projectPath)) ?? {});
  }

  /** The value a recorded key holds now, or `gone` when its target no longer exists. */
  const currentOf = (change: PermissionChange): string | null | 'gone' => {
    if (isGoneAppRow(change, actions)) return 'gone';
    if (change.key.kind === 'chat') return chatModeNow(change.key.sessionId);
    if (change.key.kind === 'account') return autoMoveFlagNow(change.key.accountId);
    if (change.key.kind === 'owner-made') {
      return change.target.kind === 'agent' ? ownerMadeNow(change.target.agentId) : 'gone';
    }
    if (change.key.kind === 'trusted-source') return trustedSourceNow(change.key.entry);
    if (change.key.kind === 'outside-text') return outsideTextNow(change);
    if (change.target.kind === 'default') {
      switch (change.key.kind) {
        case 'preset':
          return config.preset;
        case 'area':
          return ownState(config.defaults.areas, change.key.area);
        case 'action':
          return ownState(config.defaults.actions, change.key.action);
        case 'files':
          if (!change.key.runtime) return stops.global;
          return Object.hasOwn(stops.perRuntime, change.key.runtime)
            ? (stops.perRuntime[change.key.runtime] ?? null)
            : 'gone';
      }
    }
    const stored = storedByAgent.get(change.target.agentId);
    if (!stored) return 'gone';
    switch (change.key.kind) {
      case 'area':
        return ownState(stored.areas, change.key.area);
      case 'action':
        return ownState(stored.actions, change.key.action);
      case 'files':
        return stored.filesAndCommands ?? null;
      case 'preset':
        return 'gone';
    }
  };

  /**
   * Setting this key back would make a locked area Allowed, which may never be written, or make
   * an action that asks by default Allowed, which only a person may write.
   */
  const widensFloor = (change: PermissionChange): boolean => {
    if (mayNotSetRowBack(change, writer)) return true;
    if (change.before !== 'allowed') return false;
    if (change.key.kind === 'area') return isFloorArea(change.key.area);
    if (change.key.kind !== 'action') return false;
    const action = actions.get(change.key.action);
    return action !== undefined && mayNotAllow(action, writer);
  };

  // Group the recorded changes into units that are set back together: a
  // preset switch's default half is one; every other change is its own.
  const snapshot = metadata.presetSnapshot;
  const units: PermissionChange[][] = [];
  const presetUnit: PermissionChange[] = [];
  for (const change of metadata.changes) {
    if (snapshot && change.target.kind === 'default') presetUnit.push(change);
    else units.push([change]);
  }
  if (presetUnit.length > 0) units.unshift(presetUnit);
  const targets = new Set(
    metadata.changes.map((c) => (c.target.kind === 'agent' ? c.target.agentId : 'default'))
  );
  // Each chat a change moved is set back on its own: one a person changed since
  // is left as it is, never a reason to refuse the rest.
  const bulk = targets.size > 1 || metadata.changes.some((c) => c.key.kind === 'chat');

  const skipped: PermissionUndoSkip[] = [];
  const conflicts: PermissionUndoSkip[] = [];
  const ready: PermissionChange[][] = [];
  const alreadyBack: PermissionChange[] = [];
  for (const unit of units) {
    const usable: PermissionChange[] = [];
    let conflicted = false;
    for (const change of unit) {
      const current = currentOf(change);
      if (current === 'gone') {
        skipped.push({ change, current: null, reason: 'gone' });
        continue;
      }
      // Already back where the change found it (an earlier Undo of the same
      // change, or a later change that happened to put it back): nothing to
      // move, and nothing to ask about. What was chosen for an agent may
      // still be looser than its file reads, so the record is set back too.
      if (current === change.before) {
        if (change.target.kind === 'agent') alreadyBack.push(change);
        continue;
      }
      if (widensFloor(change)) {
        skipped.push({ change, current, reason: 'floor' });
        continue;
      }
      if (current !== change.after) {
        conflicts.push({ change, current, reason: 'changed-since' });
        conflicted = true;
      }
      usable.push(change);
    }
    if (conflicted && !force) continue;
    if (usable.length > 0) ready.push(usable);
  }
  if (conflicts.length > 0 && !force && (!bulk || ready.length === 0)) {
    throw new PermissionError('UNDO_CONFLICT', 'This has changed since. Set it back anyway?', 409, {
      conflicts,
    });
  }
  if (!force) skipped.push(...conflicts);

  // What the Undo writes, per target.
  const defaults = {
    areas: { ...config.defaults.areas },
    actions: { ...config.defaults.actions },
  };
  let preset = config.preset;
  let globalStop: PermissionStop | null | undefined;
  const runtimeStops = new Map<string, PermissionStop | null>();
  const agentNext = new Map<string, AgentPermissions>();
  const chatsBack: PermissionChange[] = [];
  const accountsBack: PermissionChange[] = [];
  const ownerMadeBack: PermissionChange[] = [];
  const trustedBack: PermissionChange[] = [];
  const outsideTextBack = alreadyBack.filter((c) => c.key.kind === 'outside-text');
  // The keys of each agent's own settings this Undo sets, and nothing beside them.
  const chosen = new Map<string, ChosenKey[]>();
  const setBack = new Map<string, ChosenKey[]>();
  const choose = (into: Map<string, ChosenKey[]>, change: PermissionChange): void => {
    if (change.target.kind !== 'agent') return;
    if (!['area', 'action', 'files'].includes(change.key.kind)) return;
    const { agentId } = change.target;
    into.set(agentId, [...(into.get(agentId) ?? []), { key: change.key, after: change.before }]);
  };
  for (const change of alreadyBack) choose(setBack, change);
  const setKey = (
    record: Record<string, PermissionState>,
    key: string,
    value: string | null
  ): void => {
    if (value === null || !isState(value)) delete record[key];
    else record[key] = value;
  };
  for (const unit of ready) {
    for (const change of unit) {
      if (change.key.kind === 'chat') {
        chatsBack.push(change);
        continue;
      }
      if (change.key.kind === 'account') {
        accountsBack.push(change);
        continue;
      }
      if (change.key.kind === 'owner-made') {
        ownerMadeBack.push(change);
        continue;
      }
      if (change.key.kind === 'trusted-source') {
        trustedBack.push(change);
        continue;
      }
      if (change.key.kind === 'outside-text') {
        outsideTextBack.push(change);
        continue;
      }
      if (change.target.kind === 'default') {
        if (change.key.kind === 'preset') {
          preset = (change.before as PermissionPreset | null) ?? null;
        } else if (change.key.kind === 'area') {
          setKey(defaults.areas, change.key.area, change.before);
        } else if (change.key.kind === 'action') {
          setKey(defaults.actions, change.key.action, change.before);
        } else if (change.key.runtime) {
          runtimeStops.set(change.key.runtime, (change.before as PermissionStop | null) ?? null);
        } else {
          globalStop = (change.before as PermissionStop | null) ?? null;
        }
        continue;
      }
      const id = change.target.agentId;
      const next = agentNext.get(id) ?? structuredClone(storedByAgent.get(id) ?? {});
      next.areas = { ...(next.areas ?? {}) };
      next.actions = { ...(next.actions ?? {}) };
      if (change.key.kind === 'area') setKey(next.areas, change.key.area, change.before);
      else if (change.key.kind === 'action') setKey(next.actions, change.key.action, change.before);
      else if (change.key.kind === 'files') {
        const stop = change.before as PermissionStop | null;
        if (stop && PERMISSION_STOPS.includes(stop)) next.filesAndCommands = stop;
        else delete next.filesAndCommands;
      }
      agentNext.set(id, next);
      choose(chosen, change);
    }
  }

  // The changes this Undo actually makes, current → restored.
  const changes: PermissionChange[] = [];
  const diffRecord = (
    target: PermissionChange['target'],
    before: Record<string, PermissionState> | undefined,
    after: Record<string, PermissionState> | undefined,
    key: (k: string) => PermissionChange['key'] | undefined
  ): void => {
    const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
    for (const k of keys) {
      const was = ownState(before, k);
      const now = ownState(after, k);
      const changeKey = key(k);
      if (was !== now && changeKey)
        changes.push({ target, key: changeKey, before: was, after: now });
    }
  };
  const actionArea = (id: string): PermissionAreaId | undefined => {
    const known = actions.get(id)?.area;
    if (known) return known;
    for (const c of metadata.changes) {
      if (c.key.kind === 'action' && c.key.action === id) return c.key.area;
    }
    return undefined;
  };
  const defaultTarget: PermissionChange['target'] = { kind: 'default' };
  if (preset !== config.preset) {
    changes.push({
      target: defaultTarget,
      key: { kind: 'preset' },
      before: config.preset,
      after: preset,
    });
  }
  diffRecord(defaultTarget, config.defaults.areas, defaults.areas, (k) =>
    (PERMISSION_AREA_IDS as readonly string[]).includes(k)
      ? { kind: 'area', area: k as PermissionAreaId }
      : undefined
  );
  diffRecord(defaultTarget, config.defaults.actions, defaults.actions, (k) => {
    const area = actionArea(k);
    return area ? { kind: 'action', action: k, area } : undefined;
  });
  if (globalStop !== undefined && globalStop !== stops.global) {
    changes.push({
      target: defaultTarget,
      key: { kind: 'files' },
      before: stops.global,
      after: globalStop,
    });
  }
  for (const [runtime, stop] of runtimeStops) {
    const was = stops.perRuntime[runtime] ?? null;
    if (was !== stop) {
      changes.push({
        target: defaultTarget,
        key: { kind: 'files', runtime },
        before: was,
        after: stop,
      });
    }
  }
  for (const [id, next] of agentNext) {
    const agent = agents.get(id)!;
    const was = storedByAgent.get(id) ?? {};
    const target = ctx.agentTarget(agent);
    diffRecord(target, was.areas, next.areas, (k) =>
      (PERMISSION_AREA_IDS as readonly string[]).includes(k)
        ? { kind: 'area', area: k as PermissionAreaId }
        : undefined
    );
    diffRecord(target, was.actions, next.actions, (k) => {
      const area = actionArea(k);
      return area ? { kind: 'action', action: k, area } : undefined;
    });
    if ((was.filesAndCommands ?? null) !== (next.filesAndCommands ?? null)) {
      changes.push({
        target,
        key: { kind: 'files' },
        before: was.filesAndCommands ?? null,
        after: next.filesAndCommands ?? null,
      });
    }
  }

  // Write: config, then stops, then each agent's manifest.
  const configMoved =
    preset !== config.preset ||
    changes.some(
      (c) => c.target.kind === 'default' && (c.key.kind === 'area' || c.key.kind === 'action')
    );
  if (configMoved) deps.config.set({ ...config, preset, defaults });
  if (globalStop !== undefined && globalStop !== stops.global) {
    deps.config.setGlobalTrustStop(globalStop);
  }
  for (const [runtime, stop] of runtimeStops) {
    if ((stops.perRuntime[runtime] ?? null) !== stop)
      deps.config.setRuntimeTrustStop(runtime, stop);
  }
  for (const [id, keys] of setBack) deps.agents.saveChoice(id, { kind: 'set-back', keys });
  for (const [id, keys] of chosen) {
    const was = compact(storedByAgent.get(id) ?? {});
    const next = agentNext.has(id) ? compact(agentNext.get(id)!) : was;
    const write = { kind: 'chose' as const, keys };
    if (JSON.stringify(was) === JSON.stringify(next)) deps.agents.saveChoice(id, write);
    else await deps.agents.writePermissions(id, next, write);
  }
  const chats = await setChatsBack(chatsBack);
  const flags = setAutoMoveFlagsBack(accountsBack);
  const marks = setOwnerMadeBack(ownerMadeBack, writer);
  const trusted = setTrustedSourcesBack(trustedBack);
  const text = await setOutsideTextBack(outsideTextBack);
  changes.push(...chats.made, ...flags.made, ...marks.made, ...trusted.made, ...text.made);
  skipped.push(
    ...chats.skipped,
    ...flags.skipped,
    ...marks.skipped,
    ...trusted.skipped,
    ...text.skipped
  );

  await ctx.record({
    changes,
    surface: 'undo',
    writer,
    undoOf: eventId,
    // Putting a preset back is itself a preset switch, so the Undo of this
    // Undo moves the same keys back together.
    ...(changes.some((c) => c.key.kind === 'preset')
      ? {
          presetSnapshot: {
            preset: config.preset,
            defaults: config.defaults,
            trustStop: stops.global,
          },
        }
      : {}),
  });
  return { changes, skipped };
}

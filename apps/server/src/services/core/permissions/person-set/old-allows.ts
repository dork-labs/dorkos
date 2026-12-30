/**
 * Saved Allows from before a person could set an action that asks by default to Allowed.
 *
 * Such an Allow could be stored (a hand edit, or a save from before the action always asked) and
 * did nothing: the action asked anyway. Now it would run, which nobody chose, so each one becomes
 * Ask once, on the first start that knows the new meaning. The change is made before the gate reads
 * either store. The person-set record holds the marker that says it is done, saved last, so a start
 * that stopped halfway does it again, and an Allow a person sets afterwards is never touched.
 *
 * An agent's own file needs no change: it can never loosen past the person-set record.
 *
 * @module services/core/permissions/person-set/old-allows
 */
import type {
  PermissionChange,
  PermissionConfigInput,
  PermissionState,
} from '@dorkos/shared/permissions';

/**
 * The actions that asked whatever was saved. Fixed: an action that starts asking by default later
 * is not one of them. A mini app's delete is not here, because its Allow was always refused.
 */
const ASKED_WHATEVER_WAS_SAVED: readonly string[] = [
  'marketplace.link',
  'operator.update_agent_boundaries',
  'operator.update_agent_execution',
  'shapes.apply',
  'work-queue.configure',
  'work-queue.read_agent',
];

/**
 * The same settings with every old Allow set to Ask.
 *
 * @param settings - An agent's settings, or everyone's defaults.
 * @returns The settings, and the actions that changed (none: the very same settings).
 */
export function askForOldAllows<T extends { actions?: Record<string, PermissionState> }>(
  settings: T
): { settings: T; asked: string[] } {
  const actions = settings.actions ?? {};
  const asked = ASKED_WHATEVER_WAS_SAVED.filter(
    (id) => Object.hasOwn(actions, id) && actions[id] === 'allowed'
  );
  if (asked.length === 0) return { settings, asked };
  const next = { ...actions, ...Object.fromEntries(asked.map((id) => [id, 'ask' as const])) };
  return { settings: { ...settings, actions: next }, asked };
}

/** What the change set to Ask: everyone's actions, and each agent's by its id. */
export interface OldAllowsAsked {
  everyone: readonly string[];
  agents: ReadonlyMap<string, readonly string[]>;
}

/**
 * Set everyone's old Allows to Ask, unless the record says that was done, then mark it done.
 *
 * @param config - The `permissions` config section.
 * @param record - The person-set record, which did the same for each agent as it was read.
 * @returns The actions set to Ask.
 */
export function askForOldDefaultAllows(
  config: { get: () => PermissionConfigInput; set: (next: PermissionConfigInput) => void },
  record: { oldAllows: () => { done: boolean }; finishOldAllows: () => void }
): string[] {
  if (record.oldAllows().done) return [];
  const section = config.get();
  const { settings, asked } = askForOldAllows(section.defaults);
  if (asked.length > 0) config.set({ ...section, defaults: settings });
  record.finishOldAllows();
  return asked;
}

/**
 * The history changes for what was set to Ask.
 *
 * @param asked - What {@link askForOldDefaultAllows} and the record set to Ask.
 * @param agentTarget - The history target for an agent id, or `undefined` for one that is gone.
 * @param areaOf - An action's area.
 */
export function oldAllowChanges(
  asked: OldAllowsAsked,
  agentTarget: (agentId: string) => PermissionChange['target'] | undefined,
  areaOf: (actionId: string) => Extract<PermissionChange['key'], { kind: 'action' }>['area']
): PermissionChange[] {
  const change = (target: PermissionChange['target'], action: string): PermissionChange => ({
    target,
    key: { kind: 'action', action, area: areaOf(action) },
    before: 'allowed',
    after: 'ask',
  });
  return [
    ...asked.everyone.map((action) => change({ kind: 'default' }, action)),
    ...[...asked.agents].flatMap(([agentId, actions]) => {
      const target = agentTarget(agentId);
      return target ? actions.map((action) => change(target, action)) : [];
    }),
  ];
}

/**
 * Clearing a group of saved entries whose subject is gone, for everyone and for each agent, and who
 * may change a connected-app row. Kept apart from the permission service so its file stays under
 * the line ratchet.
 *
 * @module services/core/permissions/app-rows/forget-entries
 */
import {
  EVERY_APP,
  SKIP_WAIT_ID,
  appRowId,
  isAppRowEntry,
  type PermissionAreaId,
  type PermissionChange,
  type PermissionState,
} from '@dorkos/shared/permissions';
import type { PermissionChangeRecord, PermissionWriter } from '../permission-history.js';
import type { PermissionActionInfo, PermissionServiceDeps } from '../permission-service-deps.js';
import type { PermissionAgentRef } from '../permission-service.js';
import { PermissionError } from '../permission-values.js';
import type {
  clearAgentSettings,
  ClearAgentSettingsInput,
} from '../person-set/clear-agent-settings.js';

/** The line a disconnected account's cleared choices carry. */
export const APP_DISCONNECTED_NOTE =
  'The account was disconnected, so its permissions were cleared, anything Blocked too.';

/**
 * What the names of one account's entries start with, or `undefined` when it has none.
 *
 * @param connectionId - The account.
 */
export function appAccountPrefix(connectionId: string): string | undefined {
  if (connectionId === EVERY_APP) return undefined;
  return appRowId(connectionId, 'read')?.slice(0, -'read'.length);
}

/**
 * Refuse a change to a connected-app row this writer may not make. An agent may only Block one:
 * whatever else is saved, that is never looser. Ask or a cleared choice can be, because a choice
 * for one agent comes before everyone's.
 *
 * @param action - The row's entry.
 * @param state - The state asked for, `null` for back to the default.
 * @param writer - Who is making the change.
 * @throws {PermissionError} `ALWAYS_ASKS` when a person has to make it.
 */
export function refuseAppRowChange(
  action: Pick<PermissionActionInfo, 'id' | 'title'>,
  state: PermissionState | null,
  writer: Pick<PermissionWriter, 'actorType'>
): void {
  if (writer.actorType === 'user' || state === 'blocked') return;
  throw new PermissionError(
    'ALWAYS_ASKS',
    action.id === SKIP_WAIT_ID
      ? 'Only a person can change the 60-second wait.'
      : `You can only set "${action.title}" to Blocked. A person can change it in Settings.`
  );
}

/**
 * Whether a recorded change is to the row of an account no longer connected, so there is nothing
 * for an Undo to set back.
 *
 * @param change - The recorded change.
 * @param actions - Every action there is now, the rows among them.
 */
export function isGoneAppRow(
  { key }: PermissionChange,
  actions: ReadonlyMap<string, PermissionActionInfo>
): boolean {
  return key.kind === 'action' && isAppRowEntry(key.action) && !actions.has(key.action);
}

/**
 * Whether an Undo would make a row change its writer may not make ({@link refuseAppRowChange}).
 *
 * @param change - The recorded change an Undo would set back.
 * @param writer - Who is undoing it.
 */
export function mayNotSetRowBack(
  { key, before }: PermissionChange,
  writer: Pick<PermissionWriter, 'actorType'>
): boolean {
  return (
    key.kind === 'action' &&
    isAppRowEntry(key.action) &&
    writer.actorType !== 'user' &&
    before !== 'blocked'
  );
}

/** What to clear, and how the history says it. */
export interface ForgetEntriesInput {
  /** Every entry whose name starts with this goes. */
  readonly prefix: string;
  /** The area the history lists them under: their actions may be gone already. */
  readonly area: PermissionAreaId;
  /** The states that stay in place. */
  readonly keep?: readonly PermissionState[];
  /** Who clears them. */
  readonly writer: PermissionWriter;
  /** Set for a line that must have no Undo. */
  readonly origin?: PermissionChangeRecord['origin'];
  /** The sentence the history line carries. */
  readonly note: string;
}

/**
 * Clear one group of entries: everyone's, and each agent's own. One history line, or none when
 * nothing was saved. An agent whose settings can't be read is skipped, not fatal.
 *
 * @param deps - What the permission service reads and writes through.
 * @param input - What goes.
 * @param clearAgents - Clears the agents' own.
 * @param record - Writes the history line.
 * @returns Every change made.
 */
export async function forgetEntries(
  deps: PermissionServiceDeps,
  { prefix, area, keep = [], writer, origin, note }: ForgetEntriesInput,
  clearAgents: (
    agents: readonly PermissionAgentRef[],
    write: ClearAgentSettingsInput['write'],
    areaOf: ClearAgentSettingsInput['areaOf']
  ) => ReturnType<typeof clearAgentSettings>,
  record: (record: Omit<PermissionChangeRecord, 'actionTitle'>) => Promise<void>
): Promise<PermissionChange[]> {
  const owned = (id: string): boolean => id.startsWith(prefix);
  const config = deps.config.get();
  const defaults = { ...(config.defaults.actions ?? {}) };
  const changes: PermissionChange[] = [];
  for (const [id, state] of Object.entries(defaults)) {
    if (!owned(id) || keep.includes(state)) continue;
    delete defaults[id];
    changes.push({
      target: { kind: 'default' },
      key: { kind: 'action', action: id, area },
      before: state,
      after: null,
    });
  }
  const write = { kind: 'forget-extension' as const, prefix, keep };
  const agents: PermissionAgentRef[] = [];
  for (const agent of deps.agents.list()) {
    // The record can hold an entry the agent's file no longer names.
    deps.agents.saveChoice(agent.id, write);
    // Best-effort: an unreadable file is skipped, not fatal.
    const stored = await deps.agents.readPermissions(agent.projectPath).catch(() => null);
    if (Object.keys(stored?.actions ?? {}).some(owned)) agents.push(agent);
  }
  // The entries may be out of the list already, so their area is supplied here.
  const cleared = await clearAgents(agents, write, () => area);
  if (changes.length === 0 && cleared.changes.length === 0) return [];
  if (changes.length > 0) {
    deps.config.set({ ...config, defaults: { ...config.defaults, actions: defaults } });
  }
  await cleared.write();
  const all = [...changes, ...cleared.changes];
  await record({ changes: all, surface: 'upgrade', writer, ...(origin ? { origin } : {}), note });
  return all;
}

import { realpath } from 'node:fs/promises';
import { recordSetupObservation } from '../../services/core/turn-power/full-autonomy.js';
import { marksOf } from '../../services/core/turn-power/turn-levels.js';
import { marksHold } from '../../services/core/turn-power/turn-marks.js';
import type { RuntimeCapabilities } from '@dorkos/shared/agent-runtime';
import {
  type SetupObserver,
  changedPaths,
  resolveOwnFolderOpen,
  snapshotSetupMetadata,
} from '../../services/runtimes/shared/policy/own-folder.js';
import {
  agentInheritsLevel,
  readAgentExecutionDefaults,
  resolveUnattendedPermissionMode,
} from '../../services/session/resolution/resolve-session-defaults.js';

const FULL = 'bypassPermissions';

/** Report changes during an eligible turn without relaxing any setup write restrictions. */
export function setupObserver(
  label: string,
  capabilities: RuntimeCapabilities,
  setup: Parameters<typeof snapshotSetupMetadata>[1],
  acceptsHome?: (home: string) => Promise<boolean>
): SetupObserver {
  return async (sessionId, home, mode) => {
    const held = () => marksHold(marksOf(sessionId, home));
    const eligible = () =>
      resolveOwnFolderOpen({
        home,
        turnMode: mode() ?? '',
        fullMode: FULL,
        held,
        readDefaults: readAgentExecutionDefaults,
        agentMode: (filesAndCommands) =>
          resolveUnattendedPermissionMode({
            capabilities,
            ...(filesAndCommands ? { agent: { filesAndCommands } } : {}),
          }),
        inherits: agentInheritsLevel,
      });
    if (!(await eligible())) return;
    const resolved = await realpath(home);
    if (acceptsHome && !(await acceptsHome(resolved))) return;
    // A baseline belongs to this turn. Another chat in the same home must
    // never consume it, and changes made between turns don't belong to either.
    const before = await snapshotSetupMetadata(resolved, setup);
    return async () => {
      if (!(await eligible()) || (await realpath(home)) !== resolved) return;
      if (acceptsHome && !(await acceptsHome(resolved))) return;
      const changed = changedPaths(before, await snapshotSetupMetadata(resolved, setup));
      if (!changed.length || mode() !== FULL || held()) return;
      recordSetupObservation(sessionId, label, changed);
    };
  };
}

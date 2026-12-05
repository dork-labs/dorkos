import { realpath } from 'node:fs/promises';
import { recordSetupObservation } from '../../services/core/turn-power/full-autonomy.js';
import { marksOf } from '../../services/core/turn-power/turn-levels.js';
import { marksHold } from '../../services/core/turn-power/turn-marks.js';
import { OPENCODE_CAPABILITIES } from '../../services/runtimes/opencode/runtime-constants.js';
import type { OpenCodeRuntimeOptions } from '../../services/runtimes/opencode/runtime-options.js';
import {
  changedPaths,
  resolveOwnFolderOpen,
  snapshotSetupMetadata,
} from '../../services/runtimes/shared/policy/own-folder.js';
import {
  readAgentExecutionDefaults,
  resolveUnattendedPermissionMode,
} from '../../services/session/resolution/resolve-session-defaults.js';

const SETUP = {
  directories: ['.agents'],
  files: ['opencode.json', 'opencode.jsonc', '.opencode/opencode.json', '.opencode/opencode.jsonc'],
} as const;
const FULL = 'bypassPermissions';

/** Report changes during an eligible turn without relaxing any setup write restrictions. */
export const watchOpenCodeSetup: NonNullable<OpenCodeRuntimeOptions['watchSetup']> = async (
  sessionId,
  home,
  mode
) => {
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
          capabilities: OPENCODE_CAPABILITIES,
          agent: { filesAndCommands },
        }),
    });
  if (!(await eligible())) return;
  const resolved = await realpath(home);
  // A baseline belongs to this turn. Another chat in the same home must
  // never consume it, and changes made between turns don't belong to either.
  const before = await snapshotSetupMetadata(resolved, SETUP);
  return async () => {
    if (!(await eligible()) || (await realpath(home)) !== resolved) return;
    const changed = changedPaths(before, await snapshotSetupMetadata(resolved, SETUP));
    if (!changed.length || mode() !== FULL || held()) return;
    recordSetupObservation(sessionId, 'OpenCode', changed);
  };
};

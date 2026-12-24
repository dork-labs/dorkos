/**
 * The live helpers `create_extension` reaches in other domains, built where
 * the tool deps are built (`AgentToolDeps.extensionsReach`, C9b). Boot code may
 * import every domain; `services/extensions/builder-tools/` does not, so it is
 * handed these.
 *
 * Each helper is read from its module at call time, as the tool's own imports
 * were, so a test that spies on one still sees the tool call it.
 *
 * @module startup/agent-tool-reach/builder-tool-reach
 */
import * as extensionsDeny from '../../services/runtimes/claude-code/folder-settings/agent-extensions-deny.js';
import * as taskProvenance from '../../services/tasks/task-provenance.js';
import * as outsiderTurn from '../../services/core/turn-power/outsider-turn.js';
import type { BuilderToolReach } from '../../services/extensions/builder-tools/builder-tool-reach.js';
import { keptGateHolds } from '../../services/core/turn-power/outsider-turn.js';

/** `create_extension`'s reach, over this process's live services. */
export function createBuilderToolReach(): BuilderToolReach {
  return {
    ownExtensionsDeniable: (home) => extensionsDeny.ownExtensionsDeniable(home),
    ownExtensionsHeldByMark: (...args) => extensionsDeny.ownExtensionsHeldByMark(...args),
    ownExtensionsReadOnlyMessage: (...args) => extensionsDeny.ownExtensionsReadOnlyMessage(...args),
    resolveProposerName: (...args) => taskProvenance.resolveProposerName(...args),
    // A mini app approving itself: the extensions folder, a gate the switch never lifts (D9).
    turnReadOutsideWords: (...args) => keptGateHolds(...args),
    recordMarkRefused: (...args) => outsiderTurn.recordMarkRefused(...args),
  };
}

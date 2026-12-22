/**
 * What `create_extension` reaches in other domains, handed in through
 * `AgentToolDeps.extensionsReach` rather than imported (spec
 * `computer-side-starts-alone` §5.1, C9b), as the tasks, core, relay and mesh
 * tools' reach is.
 *
 * Imported, these would have added pairs to the services import boundary;
 * handed in, `extensions/builder-tools/` imports no other domain by value.
 * Boot fills it (`startup/agent-tool-reach/builder-tool-reach.ts`). Unwired,
 * `create_extension` refuses and creates nothing (Security S4).
 *
 * Types only. The deny helpers are written out rather than taken as `typeof`
 * their module: that module is turn code, which this domain does not import,
 * not even for a type (the turn-port boundary).
 *
 * @module services/extensions/builder-tools/builder-tool-reach
 */
import type { resolveProposerName } from '../../tasks/task-provenance.js';
import type {
  recordMarkRefused,
  turnReadOutsideWords,
} from '../../core/turn-power/outsider-turn.js';

/** The helpers `create_extension` calls in other domains. */
export interface BuilderToolReach {
  /** Whether an agent's own mini apps folder can be made read-only for a turn (the deny helpers). */
  ownExtensionsDeniable: (home: string) => boolean;
  /** Whether a mark the turn carries holds that folder read-only. */
  ownExtensionsHeldByMark: (sessionId: string | undefined, ownHome: string) => boolean;
  /** The words a turn whose folder is read-only is told. */
  ownExtensionsReadOnlyMessage: (folder?: string) => string;
  /** The calling agent's name, for the Activity line a Trusted approval leaves. */
  resolveProposerName: typeof resolveProposerName;
  /** Whether the calling turn read words from outside the team. */
  turnReadOutsideWords: typeof turnReadOutsideWords;
  /** Record an action the turn's mark refused (spec `fewer-asks` §5.3). */
  recordMarkRefused: typeof recordMarkRefused;
}

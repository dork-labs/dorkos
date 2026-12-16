/**
 * What an agent's own settings say about how its chats start: the runtime, model
 * and effort its manifest names and its own Files & commands stop (spec
 * `turns-survive-restarts` §3.4.1, T17c). Space data, so it lives here and not
 * with the code that launches a turn; the reader is
 * `services/core/agent-execution-defaults.ts`.
 *
 * @module shared/agent-execution-defaults
 */
import type { PermissionStop } from './agent-runtime.js';
import type { SessionSettings } from './types.js';

/**
 * What an agent's own settings say about how its chats start. Each key is absent
 * when the agent names nothing for it.
 */
export interface AgentExecutionDefaults {
  /**
   * The runtime the manifest names. It travels with the model because it is
   * what makes the model id readable: a session on another runtime must not be
   * handed an id from this one's namespace.
   */
  runtime?: string;
  /** The model the manifest names. */
  model?: string;
  /** The effort the manifest names. */
  effort?: SessionSettings['effort'];
  /**
   * The agent's own Files & commands stop, as the permission gate's reader
   * narrowed it (never a screened file's raw value).
   */
  filesAndCommands?: PermissionStop;
}

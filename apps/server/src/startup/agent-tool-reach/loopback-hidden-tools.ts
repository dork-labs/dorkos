/**
 * The converted agent tools the loopback runtimes (Codex, OpenCode, Doe) do not
 * see yet. Each group stays with Claude Code and the external server, whatever
 * runtime is asking, until its C12 step shows it on the loopback listener.
 * Boot code may import every domain, so the list lives here rather than in one
 * domain (C9b).
 *
 * @module startup/agent-tool-reach/loopback-hidden-tools
 */
import { TASKS_AGENT_TOOL_NAMES } from '../../services/tasks/agent-tools/task-agent-capabilities.js';
import { CORE_AGENT_TOOL_NAMES } from '../../services/core/operator/agent-tools/core-agent-capabilities.js';
import { RELAY_SETTINGS_TOOL_NAMES } from '../../services/relay/agent-tools/relay-settings-capabilities.js';
import { RELAY_TRACE_TOOL_NAMES } from '../../services/core/tool-names/tool-names.js';
import { MESH_AGENT_TOOL_NAMES } from '../../services/mesh/agent-tools/mesh-agent-capabilities.js';
import {
  ACCOUNT_TOOL_NAMES,
  CREATE_AGENT_TOOL_NAMES,
} from '../../services/core/operator/agent-tools/account-agent-capabilities.js';
import { USAGE_BREAKDOWN_TOOL_NAMES } from '../../services/core/operator/agent-tools/usage-breakdown-capability.js';
import { EXTENSION_BUILDER_TOOL_NAMES } from '../../services/extensions/builder-tools/builder-tool-capabilities.js';
import {
  BINDING_TOOL_NAMES,
  RELAY_MESSAGE_TOOL_NAMES,
} from '../../services/relay/agent-tools/relay-message-capabilities.js';
import { START_SPIN_OFF_TOOL_NAMES } from '../../services/core/operator/agent-tools/start-spin-off-capability.js';

/** Tool names hidden from the loopback runtimes until each group's C12 step. */
const CONVERTED_TOOLS_STILL_HIDDEN: readonly string[] = [
  // The tasks tools until C12d (C9a).
  ...TASKS_AGENT_TOOL_NAMES,
  // The four core tools until C12a.
  ...CORE_AGENT_TOOL_NAMES,
  // The four chat-connection tools until C12f.
  ...RELAY_SETTINGS_TOOL_NAMES,

  // The eight agent directory tools until C12i.
  ...MESH_AGENT_TOOL_NAMES,
  // The three account tools until C12b.
  ...ACCOUNT_TOOL_NAMES,
  ...USAGE_BREAKDOWN_TOOL_NAMES,
  // `create_agent` until C12j.
  ...CREATE_AGENT_TOOL_NAMES,
  // The six mini app builder tools until C12k.
  ...EXTENSION_BUILDER_TOOL_NAMES,
  // The two relay messaging tools until C12e.
  ...RELAY_MESSAGE_TOOL_NAMES,
  // The four chat route tools until C12h.
  ...BINDING_TOOL_NAMES,
  // `session_start` until C12c.
  ...START_SPIN_OFF_TOOL_NAMES,
];

/** The hidden list for loopback clients outside the C12g runtime rollout. */
export const LOOPBACK_HIDDEN_TOOL_NAMES: readonly string[] = [
  ...CONVERTED_TOOLS_STILL_HIDDEN,
  ...RELAY_TRACE_TOOL_NAMES,
];

/** Keep the trace group hidden unless this runtime has reached C12g. */
export function loopbackHiddenToolNames(runtime: string | undefined): readonly string[] {
  return runtime === 'codex' || runtime === 'opencode' || runtime === 'doe'
    ? CONVERTED_TOOLS_STILL_HIDDEN
    : LOOPBACK_HIDDEN_TOOL_NAMES;
}

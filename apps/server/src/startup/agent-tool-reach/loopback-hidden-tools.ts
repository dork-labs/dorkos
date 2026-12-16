/**
 * The converted agent tools the loopback runtimes (Codex, OpenCode, Doe) do not
 * see yet. Each group stays with Claude Code and the external server, whatever
 * runtime is asking, until its C12 step shows it on the loopback listener.
 * Boot code may import every domain, so the list lives here rather than in one
 * domain (C9b).
 *
 * @module startup/agent-tool-reach/loopback-hidden-tools
 */
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { ServerPrincipalProof } from '../../services/core/connections-lease/index.js';
import { compactionToolsHiddenFor } from '../../services/session/agent-compaction/compaction-capabilities.js';
import { isTasksEnabled } from '../../services/tasks/task-state.js';
import { CORE_AGENT_TOOL_NAMES } from '../../services/core/operator/agent-tools/core-agent-capabilities.js';
import { RELAY_MESSAGE_TOOL_NAMES, RELAY_TRACE_TOOL_NAMES } from '@dorkos/shared/relay-schemas';
import {
  BINDING_TOOL_NAMES,
  HOME_SKILL_TOOL_NAME,
  MESH_AGENT_TOOL_NAMES,
  RELAY_SETTINGS_TOOL_NAMES,
  TASKS_AGENT_TOOL_NAMES,
} from '../../services/core/tool-names/tool-names.js';
import {
  ACCOUNT_TOOL_NAMES,
  CREATE_AGENT_TOOL_NAMES,
} from '../../services/core/operator/agent-tools/account-agent-capabilities.js';
import { USAGE_BREAKDOWN_TOOL_NAMES } from '../../services/core/operator/agent-tools/usage-breakdown-capability.js';
import { EXTENSION_BUILDER_TOOL_NAMES } from '../../services/extensions/builder-tools/builder-tool-capabilities.js';
import { START_SPIN_OFF_TOOL_NAMES } from '../../services/core/operator/agent-tools/start-spin-off-capability.js';

/** Tool names hidden from the loopback runtimes until each group's C12 step. */
const CONVERTED_TOOLS_STILL_HIDDEN: readonly string[] = [
  // The four core tools until C12a.
  ...CORE_AGENT_TOOL_NAMES,

  // The three account tools until C12b.
  ...ACCOUNT_TOOL_NAMES,
  ...USAGE_BREAKDOWN_TOOL_NAMES,
  // `create_agent` until C12j.
  ...CREATE_AGENT_TOOL_NAMES,
  // The six mini app builder tools until C12k.
  ...EXTENSION_BUILDER_TOOL_NAMES,
  // `session_start` until C12c.
  ...START_SPIN_OFF_TOOL_NAMES,
];

const WITHOUT_SCHEDULES = [...CONVERTED_TOOLS_STILL_HIDDEN, ...TASKS_AGENT_TOOL_NAMES];

/**
 * The hidden list for loopback clients outside the native tool rollout.
 *
 * @internal Exported for testing.
 */
export const LOOPBACK_HIDDEN_TOOL_NAMES: readonly string[] = [
  ...WITHOUT_SCHEDULES,
  ...MESH_AGENT_TOOL_NAMES,
  ...RELAY_MESSAGE_TOOL_NAMES,
  ...RELAY_SETTINGS_TOOL_NAMES,
  ...RELAY_TRACE_TOOL_NAMES,
  ...BINDING_TOOL_NAMES,
];

/**
 * Native chats get the directory, Relay groups and, when its service is ready, Schedules.
 *
 * @internal Exported for testing.
 */
export function loopbackHiddenToolNames(runtime: string | undefined): readonly string[] {
  if (runtime !== 'codex' && runtime !== 'opencode' && runtime !== 'doe')
    return LOOPBACK_HIDDEN_TOOL_NAMES;
  return isTasksEnabled() ? CONVERTED_TOOLS_STILL_HIDDEN : WITHOUT_SCHEDULES;
}

/**
 * Every tool the loopback listener hides for a principal's runtime: the
 * converted tools that wait for their C12 step (C9a, C9b), and the tool that
 * asks for a summary, which a runtime that cannot summarize on request is not
 * offered (DOR-2732).
 *
 * @param claims - The verified principal's claims.
 * @param runtimes - The registered runtimes.
 * @returns The hidden tool names.
 */
export function runtimeHiddenToolNames(
  claims: ServerPrincipalProof['claims'],
  runtimes: readonly AgentRuntime[]
): Set<string> {
  const runtimeCaps =
    claims.kind === 'runtime'
      ? runtimes.find((runtime) => runtime.type === claims.runtime)?.getCapabilities()
      : undefined;
  return new Set([
    ...loopbackHiddenToolNames(claims.kind === 'runtime' ? claims.runtime : undefined),
    ...(runtimeCaps ? compactionToolsHiddenFor(runtimeCaps) : []),
    ...(claims.kind === 'runtime' && claims.runtime === 'codex' ? [] : [HOME_SKILL_TOOL_NAME]),
  ]);
}

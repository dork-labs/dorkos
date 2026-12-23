/**
 * The converted agent tools the loopback listener hides from clients outside
 * the native runtimes (Codex, OpenCode, Doe). Those three see every group since
 * the C12 steps; any other loopback client still sees none of them. Boot code
 * may import every domain, so the list lives here rather than in one domain (C9b).
 *
 * @module startup/agent-tool-reach/loopback-hidden-tools
 */
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { ServerPrincipalProof } from '../../services/core/connections-lease/index.js';
import { compactionToolsHiddenFor } from '../../services/session/agent-compaction/compaction-capabilities.js';
import { isTasksEnabled } from '../../services/tasks/task-state.js';
import { RELAY_MESSAGE_TOOL_NAMES, RELAY_TRACE_TOOL_NAMES } from '@dorkos/shared/relay-schemas';
import {
  ACCOUNT_TOOL_NAMES,
  BINDING_TOOL_NAMES,
  CORE_AGENT_TOOL_NAMES,
  CREATE_AGENT_TOOL_NAMES,
  EXTENSION_BUILDER_TOOL_NAMES,
  HOME_SKILL_TOOL_NAME,
  MESH_AGENT_TOOL_NAMES,
  RELAY_SETTINGS_TOOL_NAMES,
  START_SPIN_OFF_TOOL_NAMES,
  TASKS_AGENT_TOOL_NAMES,
  USAGE_BREAKDOWN_TOOL_NAMES,
} from '../../services/core/tool-names/tool-names.js';

/**
 * The hidden list for loopback clients outside the native runtimes: every
 * converted group (C9a, C9b).
 *
 * @internal Exported for testing.
 */
export const LOOPBACK_HIDDEN_TOOL_NAMES: readonly string[] = [
  ...CORE_AGENT_TOOL_NAMES,
  ...ACCOUNT_TOOL_NAMES,
  ...USAGE_BREAKDOWN_TOOL_NAMES,
  ...CREATE_AGENT_TOOL_NAMES,
  ...EXTENSION_BUILDER_TOOL_NAMES,
  ...START_SPIN_OFF_TOOL_NAMES,
  ...TASKS_AGENT_TOOL_NAMES,
  ...MESH_AGENT_TOOL_NAMES,
  ...RELAY_MESSAGE_TOOL_NAMES,
  ...RELAY_SETTINGS_TOOL_NAMES,
  ...RELAY_TRACE_TOOL_NAMES,
  ...BINDING_TOOL_NAMES,
];

/** Native chats hide only Schedules, and only while its service is off. */
const NATIVE_WITHOUT_SCHEDULES: readonly string[] = [...TASKS_AGENT_TOOL_NAMES];
const NATIVE_HIDES_NOTHING: readonly string[] = [];

/**
 * Native chats get every converted group (C12a to C12k); Schedules only when its service is ready.
 *
 * @internal Exported for testing.
 */
export function loopbackHiddenToolNames(runtime: string | undefined): readonly string[] {
  if (runtime !== 'codex' && runtime !== 'opencode' && runtime !== 'doe')
    return LOOPBACK_HIDDEN_TOOL_NAMES;
  return isTasksEnabled() ? NATIVE_HIDES_NOTHING : NATIVE_WITHOUT_SCHEDULES;
}

/**
 * Every tool the loopback listener hides for a principal's runtime: the
 * converted tools a client outside the native runtimes never sees (C9a, C9b), and the tool that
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

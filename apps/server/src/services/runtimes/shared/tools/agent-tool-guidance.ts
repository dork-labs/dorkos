import { RELAY_MESSAGE_TOOL_NAMES, RELAY_TRACE_TOOL_NAMES } from '@dorkos/shared/relay-schemas';
import {
  BINDING_TOOL_NAMES,
  dorkosToolNameFor,
  HOME_SKILL_TOOL_NAME,
  MESH_AGENT_TOOL_NAMES,
  RELAY_SETTINGS_TOOL_NAMES,
  TASKS_AGENT_TOOL_NAMES,
} from '../../../core/tool-names/tool-names.js';

type AgentToolRuntime = 'codex' | 'opencode' | 'doe';
const empty: ReadonlySet<string> = new Set();

/** DorkOS tool names eligible for prompt guidance, subject to the current turn's actual tool list. */
export const AGENT_PROMPT_TOOL_NAMES = [
  HOME_SKILL_TOOL_NAME,
  ...RELAY_TRACE_TOOL_NAMES,
  ...RELAY_MESSAGE_TOOL_NAMES,
  ...RELAY_SETTINGS_TOOL_NAMES,
  ...BINDING_TOOL_NAMES,
  ...TASKS_AGENT_TOOL_NAMES,
  ...MESH_AGENT_TOOL_NAMES,
];

const settingsGuidance = {
  relay_list_adapters: 'List chat connections',
  relay_enable_adapter: 'Turn on a chat connection',
  relay_disable_adapter: 'Turn off a chat connection',
  relay_reload_adapters: 'Reload chat connection settings',
} satisfies Record<(typeof RELAY_SETTINGS_TOOL_NAMES)[number], string>;

const routeGuidance = {
  binding_list: 'List chat routes',
  binding_create: 'Create a chat route',
  binding_delete: 'Remove a chat route',
  binding_list_sessions: 'List active chats for a route',
} satisfies Record<(typeof BINDING_TOOL_NAMES)[number], string>;

const scheduleGuidance = {
  tasks_list: 'List schedules',
  tasks_create: 'Create a schedule',
  tasks_update: 'Change a schedule',
  tasks_delete: 'Delete a schedule',
  tasks_get_run_history: 'Check recent schedule runs',
} satisfies Record<(typeof TASKS_AGENT_TOOL_NAMES)[number], string>;

const directoryGuidance = {
  mesh_discover: 'Scan folders and import existing agents',
  mesh_register: 'Register an agent folder',
  mesh_list: 'List registered agents',
  mesh_deny: 'Exclude a folder from future scans',
  mesh_unregister: 'Remove an agent and its setup file and pause its schedules',
  mesh_status: 'Check agent directory health',
  mesh_inspect: 'Look up one agent',
  mesh_query_topology: 'Read the agent network layout',
} satisfies Record<(typeof MESH_AGENT_TOOL_NAMES)[number], string>;

function renderGroup(
  tag:
    | 'delivery_diagnostics'
    | 'relay_messaging'
    | 'chat_connections'
    | 'chat_routes'
    | 'schedules'
    | 'agent_directory',
  runtime: AgentToolRuntime,
  lines: string[]
): string {
  if (lines.length === 0) return '';
  const discovery = runtime === 'doe' ? 'Use tool_search to find these tools.\n' : '';
  return `<${tag}>\n${discovery}${lines.join('\n')}\n</${tag}>`;
}

/**
 * Name only the agent tools actually offered to this turn by DorkOS.
 * @param runtime - The runtime whose tool names the model will see.
 * @param listed - The registered names this turn can discover.
 */
export function renderAgentToolGuidance(
  runtime: AgentToolRuntime,
  listed: ReadonlySet<string> = empty
): string {
  const [trace, metrics] = RELAY_TRACE_TOOL_NAMES;
  const diagnostics = [];
  if (listed.has(trace)) {
    diagnostics.push(
      `Read a message's delivery trace by message ID with ${dorkosToolNameFor(runtime, trace)}.`
    );
  }
  if (listed.has(metrics)) {
    diagnostics.push(
      `Read delivery counts and timing with ${dorkosToolNameFor(runtime, metrics)}.`
    );
  }
  const [endpoints, notify] = RELAY_MESSAGE_TOOL_NAMES;
  const messaging = [];
  if (listed.has(endpoints)) {
    messaging.push(
      `List registered message endpoints with ${dorkosToolNameFor(runtime, endpoints)}.`
    );
  }
  if (listed.has(notify)) {
    messaging.push(
      `${dorkosToolNameFor(runtime, notify)} sends a note through a linked chat or a DorkOS direct message.`
    );
  }
  function actions(guidance: Record<string, string>) {
    return Object.entries(guidance)
      .filter(([name]) => listed.has(name))
      .map(([name, action]) => `${action} with ${dorkosToolNameFor(runtime, name)}.`);
  }
  const homeSkillGuidance =
    runtime === 'codex' && listed.has(HOME_SKILL_TOOL_NAME)
      ? 'For approved skills installed in your Home, list and read them with ' +
        dorkosToolNameFor(runtime, HOME_SKILL_TOOL_NAME) +
        '. If a skill names a package resource, use the selector beside that reference.'
      : '';
  return [
    homeSkillGuidance,
    renderGroup('delivery_diagnostics', runtime, diagnostics),
    renderGroup('relay_messaging', runtime, messaging),
    renderGroup('chat_connections', runtime, actions(settingsGuidance)),
    renderGroup('chat_routes', runtime, actions(routeGuidance)),
    renderGroup('schedules', runtime, actions(scheduleGuidance)),
    renderGroup('agent_directory', runtime, actions(directoryGuidance)),
  ]
    .filter(Boolean)
    .join('\n\n');
}

import { RELAY_MESSAGE_TOOL_NAMES, RELAY_TRACE_TOOL_NAMES } from '@dorkos/shared/relay-schemas';
import {
  ACCOUNT_TOOL_NAMES,
  BINDING_TOOL_NAMES,
  CORE_AGENT_TOOL_NAMES,
  CREATE_AGENT_TOOL_NAMES,
  dorkosToolNameFor,
  EXTENSION_BUILDER_TOOL_NAMES,
  HOME_SKILL_TOOL_NAME,
  MESH_AGENT_TOOL_NAMES,
  RELAY_SETTINGS_TOOL_NAMES,
  START_SPIN_OFF_TOOL_NAMES,
  TASKS_AGENT_TOOL_NAMES,
  USAGE_BREAKDOWN_TOOL_NAMES,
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
  ...CORE_AGENT_TOOL_NAMES,
  ...ACCOUNT_TOOL_NAMES,
  ...USAGE_BREAKDOWN_TOOL_NAMES,
  ...START_SPIN_OFF_TOOL_NAMES,
  ...CREATE_AGENT_TOOL_NAMES,
  ...EXTENSION_BUILDER_TOOL_NAMES,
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

const serverGuidance = {
  ping: 'Check that DorkOS answers',
  get_server_info: 'Read the DorkOS version and kind before giving update steps',
  get_session_count: "Count an agent's chats",
  get_agent: "Read an agent's manifest by id or folder",
} satisfies Record<(typeof CORE_AGENT_TOOL_NAMES)[number], string>;

const accountGuidance = {
  accounts_usage: 'Read Claude account usage',
  accounts_probe: "Refresh one Claude account's usage",
  accounts_usage_breakdown: "Read who used a Claude account's window",
} satisfies Record<
  (typeof ACCOUNT_TOOL_NAMES)[number] | (typeof USAGE_BREAKDOWN_TOOL_NAMES)[number],
  string
>;

const agentGuidance = {
  session_start: 'Start a spin-off chat for long work',
  create_agent: 'Create a new agent',
} satisfies Record<
  (typeof START_SPIN_OFF_TOOL_NAMES)[number] | (typeof CREATE_AGENT_TOOL_NAMES)[number],
  string
>;

const miniAppGuidance = {
  get_extension_api: 'Read the mini app reference before building one',
  list_extensions: 'List installed mini apps',
  get_extension_errors: "Read a mini app's errors",
  create_extension: 'Create a mini app',
  reload_extensions: 'Reload mini apps after an edit',
  test_extension: 'Test a mini app',
} satisfies Record<(typeof EXTENSION_BUILDER_TOOL_NAMES)[number], string>;

function renderGroup(
  tag:
    | 'delivery_diagnostics'
    | 'relay_messaging'
    | 'chat_connections'
    | 'chat_routes'
    | 'schedules'
    | 'agent_directory'
    | 'dorkos_server'
    | 'claude_accounts'
    | 'agents_and_chats'
    | 'mini_apps',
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
    renderGroup('dorkos_server', runtime, actions(serverGuidance)),
    renderGroup('claude_accounts', runtime, actions(accountGuidance)),
    renderGroup('agents_and_chats', runtime, actions(agentGuidance)),
    renderGroup('mini_apps', runtime, actions(miniAppGuidance)),
  ]
    .filter(Boolean)
    .join('\n\n');
}

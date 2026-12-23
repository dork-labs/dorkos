/** The registered MCP names for checking the server and reading agents (C12a). */
export const CORE_AGENT_TOOL_NAMES = [
  'ping',
  'get_server_info',
  'get_session_count',
  'get_agent',
] as const;

/** The registered MCP names for reading Claude account usage (C12b). */
export const ACCOUNT_TOOL_NAMES = ['accounts_usage', 'accounts_probe'] as const;

/** The registered MCP name for who used a Claude account's window (C12b). */
export const USAGE_BREAKDOWN_TOOL_NAMES = ['accounts_usage_breakdown'] as const;

/** The registered MCP name for starting a spin-off chat (C12c). */
export const START_SPIN_OFF_TOOL_NAMES = ['session_start'] as const;

/** The registered MCP name for creating an agent (C12j). */
export const CREATE_AGENT_TOOL_NAMES = ['create_agent'] as const;

/** The registered MCP names for building mini apps (C12k). */
export const EXTENSION_BUILDER_TOOL_NAMES = [
  'get_extension_api',
  'list_extensions',
  'get_extension_errors',
  'create_extension',
  'reload_extensions',
  'test_extension',
] as const;

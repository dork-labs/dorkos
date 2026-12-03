/** The registered MCP names for listing and managing chat connections. */
export const RELAY_SETTINGS_TOOL_NAMES = [
  'relay_list_adapters',
  'relay_enable_adapter',
  'relay_disable_adapter',
  'relay_reload_adapters',
] as const;

/** The registered MCP names for listing and managing chat routes. */
export const BINDING_TOOL_NAMES = [
  'binding_list',
  'binding_create',
  'binding_delete',
  'binding_list_sessions',
] as const;

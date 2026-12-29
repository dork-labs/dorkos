/**
 * How the connector doors for the owner and for programs class what they return, for `DORKOS_TOOL_READS`
 * (`../dorkos-tool-reads.ts`, which spreads this table in). Split out of that file so it stays under
 * the line limit. Agents are refused every door here; each is still classed, because the census
 * names every capability once.
 *
 * @module services/core/capabilities/declarations/connector-door-reads
 */
import type { DorkosToolRead } from '../dorkos-tool-reads.js';

/**
 * The owner's connector doors on `/api/connectors`, and the agent-shell doors on `/api/shell`, each
 * with what it returns.
 */
export const CONNECTOR_OWNER_DOOR_READS: Readonly<Record<string, DorkosToolRead>> = {
  // The owner's connection doors (DOR-4978): agents are refused; counts and lifecycle states only.
  'connectors.disconnect_impact': 'local',
  'connectors.rename_connection': 'local',
  'connectors.remove_connection': 'local',
  'connectors.get_sign_in': 'local',
  // A program's requested change carries the program's words and the app's own action text.
  'connectors.get_review': 'outside',
  'connectors.get_agent_request_sign_in': 'local',
  'connectors.stop_every_agent_share': 'local',
  'connectors.leave_agent_out': 'local',
  'connectors.list_usage': 'local',
  'connectors.let_agent_back_in': 'local',
  'connectors.apply_reconciliation': 'local',
  // An agent's request carries its own words and the app's own action text.
  'connectors.answer_agent_request': 'outside',
  'connectors.start_agent_request_sign_in': 'local',
  'connectors.list_every_agent_grants': 'local',
  'connectors.list_agent_connections': 'local',
  'connectors.list_session_connections': 'local',
  // A program's requested changes carry the program's words and the app's own action text.
  'connectors.list_reviews': 'outside',
  'connectors.list_exclusions': 'local',
  'connectors.list_connections': 'local',
  'connectors.get_connection': 'local',
  'connectors.disconnect_connection': 'local',
  'connectors.pause_connection': 'local',
  // A connection's notifications (DOR-5520): an app's own update names, and the source names the
  // mini apps that receive them; a remove answers ids.
  'connectors.list_event_definitions': 'outside',
  'connectors.list_event_subscriptions': 'outside',
  'connectors.add_event_subscription': 'outside',
  'connectors.get_event_source': 'outside',
  'connectors.remove_event_subscription': 'local',
  // The owner's access doors and the provider statuses (DOR-4978): agents are refused the doors;
  // an access change carries the agent's own reason, the rest are switches, ids and statuses.
  'connectors.list_owner_access_changes': 'outside',
  'connectors.get_owner_access_change': 'outside',
  'connectors.get_writes_back': 'local',
  'connectors.list_mini_app_access': 'local',
  'connectors.get_spending': 'local',
  'connectors.revoke_mini_app_access': 'local',
  'connectors.set_chat_connection': 'local',
  'connectors.list_providers': 'local',
  'connectors.remove_provider_key': 'local',
  'connectors.save_provider_key': 'local',
  'connectors.set_writes_back': 'local',
  'connectors.configure_event_source': 'outside',
  // The app catalog carries names and descriptions from the services themselves.
  'connectors.list_catalog': 'outside',
  // A program's own reads, by its API key: agents are refused. An operation carries the app's own
  // action names and schemas, a notification its update names, and a review the app's action text.
  'connectors.list_accessible_connections': 'local',
  'connectors.list_accessible_operations': 'outside',
  'connectors.list_accessible_subscriptions': 'outside',
  'connectors.list_agent_usage': 'local',
  'connectors.get_program_review': 'outside',
  'connectors.request_review': 'outside',
  // Which agents change an app without asking (DOR-5645): agent ids, names and team ids.
  'connectors.list_agent_allowances': 'local',
  'connectors.allow_agent_writes': 'local',
  'connectors.stop_agent_allowance': 'local',
  // Agents' requests carry the agent's own words and the app's own action text; the preview and an
  // app's actions carry the app's own action names and descriptions; Undo answers two ids.
  'connectors.list_agent_requests': 'outside',
  'connectors.get_agent_request': 'outside',
  'connectors.preview_reconciliation': 'outside',
  'connectors.reverse_access_change': 'local',
  'connectors.list_app_actions': 'outside',
  // The team picker's read: team names as the app (Linear) holds them.
  'connectors.list_allowance_teams': 'outside',
  // Pull requests' states (DOR-5458): a reference the caller sent, and one of three words.
  'connectors.pull_request_states': 'local',
  // The agent-shell doors (DOR-5645) run the real list, read and write, and those decide: the read
  // and write mark with the connection's own source, the list never marks. The door adds no text.
  'connectors.shell_list_granted_operations': 'self',
  'connectors.shell_execute_read': 'self',
  'connectors.shell_execute_write': 'self',
  // The checked Linear query the shell read door runs (DOR-5645) marks the turn with the
  // connection's own source once Linear was called.
  'connectors.execute_linear_query': 'self',
};

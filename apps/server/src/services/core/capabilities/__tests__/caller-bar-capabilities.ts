/**
 * Every capability that declares a caller bar (`http.callerBar`, DOR-4978),
 * with its bar, pinned by `owner-authority.test.ts`. Joining this list is a
 * reviewed edit: the mount runs the bar before the handler, and the handler
 * acts on what the bar let through.
 *
 * @module services/core/capabilities/__tests__/caller-bar-capabilities
 */
import type { HttpCallerBar } from '@dorkos/shared/capabilities';

export const CALLER_BAR_CAPABILITIES: Readonly<Record<string, HttpCallerBar>> = {
  'connectors.disconnect_impact': 'account-decision',
  'connectors.rename_connection': 'account-decision',
  'connectors.remove_connection': 'account-decision',
  'connectors.get_sign_in': 'account-decision',
  'connectors.get_review': 'account-decision',
  'connectors.get_agent_request_sign_in': 'account-decision',
  'connectors.stop_every_agent_share': 'account-decision',
  'connectors.leave_agent_out': 'account-decision',
  'connectors.list_usage': 'account-decision',
  'connectors.let_agent_back_in': 'account-decision',
  'connectors.answer_agent_request': 'account-decision',
  'connectors.start_agent_request_sign_in': 'account-decision',
  'connectors.apply_reconciliation': 'account-decision',
  'connectors.list_every_agent_grants': 'account-decision',
  'connectors.list_agent_connections': 'account-decision',
  'connectors.list_session_connections': 'account-decision',
  'connectors.list_reviews': 'account-decision',
  'connectors.list_exclusions': 'account-decision',
  'connectors.list_connections': 'account-decision',
  'connectors.get_connection': 'account-decision',
  'connectors.disconnect_connection': 'account-decision',
  'connectors.pause_connection': 'account-decision',
  // A connection's notifications (DOR-5520).
  'connectors.list_event_definitions': 'account-decision',
  'connectors.list_event_subscriptions': 'account-decision',
  'connectors.get_event_source': 'account-decision',
  'connectors.remove_event_subscription': 'account-decision',
  // Which agents change an app without asking (DOR-5645): the person's yes, never an agent's.
  'connectors.list_agent_allowances': 'account-decision',
  'connectors.list_allowance_teams': 'account-decision',
  'connectors.allow_agent_writes': 'account-decision',
  'connectors.stop_agent_allowance': 'account-decision',
  // Agents' requests, the preview, Undo of an access change and an app's actions (DOR-4978).
  'connectors.list_agent_requests': 'account-decision',
  'connectors.get_agent_request': 'account-decision',
  'connectors.preview_reconciliation': 'account-decision',
  'connectors.reverse_access_change': 'account-decision',
  'connectors.list_app_actions': 'account-decision',
  // The A1 train's account bucket (DOR-4978): behind the account-decision bar, as by hand.
  'connectors.list_owner_access_changes': 'account-decision',
  'connectors.get_owner_access_change': 'account-decision',
  'connectors.get_writes_back': 'account-decision',
  'connectors.list_mini_app_access': 'account-decision',
  'connectors.revoke_mini_app_access': 'account-decision',
  'connectors.set_chat_connection': 'account-decision',
  // The owner's spend limit read, tightened on purpose (DOR-4978, Security t2d R13).
  'connectors.get_spending': 'account-decision',
  // The document channels' metrics, the owner's alone as the hand route had it (DOR-4978).
  'debug.doc_channel_metrics': 'account-decision',
  'extensions.dismiss_approval': 'person',
  'extensions.remove': 'person',
  'extensions.forget_approval': 'person',
  'extensions.restart': 'person',
  'extensions.enable_extension': 'person',
  'extensions.disable_extension': 'person',
  'extensions.revoke_run_approval': 'person',
  'extensions.move_out': 'person',
  'extensions.trust_source': 'front-door',
  'extensions.stop_trusting_source': 'front-door',
  'program.create': 'person',
  'program.list': 'person',
  'program.update': 'person',
  'program.revoke': 'person',
  'agent.get_send_policy': 'person',
  'agent.set_send_policy': 'person',
  // Where a person's usage data goes (DOR-5000).
  'tasks.view_connector_reads': 'person',
  'telemetry.account_link': 'person',
  'telemetry.add_destination': 'person',
  'telemetry.forget_install': 'person',
  'telemetry.forget_status': 'person',
  'telemetry.list_destinations': 'person',
  'telemetry.remove_destination': 'person',
  'telemetry.set_account_link': 'person',
  'telemetry.set_built_in_destination': 'person',
  'telemetry.test_destination': 'person',
  'telemetry.update_destination': 'person',
  // The DorkOS Publish key, a credential only a person sets (spec publish-and-share §13).
  'publishing.key_status': 'person',
  'publishing.set_key': 'person',
  'publishing.clear_key': 'person',
  'space-computers.rename': 'person',
  'chat.view_received_message': 'chat-turn',
  'directory.create': 'person',
  'work-claims.create_program_claim': 'program',
  'work-claims.delete_program_claim': 'program',
  'work-claims.list_program_claims': 'program',
  // The only three capabilities behind the agent-shell bar (DOR-5645).
  'connectors.shell_list_granted_operations': 'agent-shell',
  'connectors.shell_execute_read': 'agent-shell',
  'connectors.shell_execute_write': 'agent-shell',
  // A person at this computer: the load gate's waiting line and the shell check (DOR-4978).
  'system.load_gate_waiting': 'this-computer',
  'system.let_load_gate_job_through': 'this-computer',
  'system.mark_load_gate_job_urgent': 'this-computer',
  'system.move_load_gate_job_to_front': 'this-computer',
  'system.continue_without_shell_check': 'this-computer',
  // The install's owner, in the area's own words: DorkBot's first-run welcome (DOR-4978).
  'onboarding.post_welcome': 'account-owner',
  // The install's owner, in the hand guard's words: the agent computer's reads (DOR-4978).
  'computers.get_status': 'account-owner',
  'computers.get_frame': 'account-owner',
  'computers.create': 'account-owner',
  'computers.start': 'account-owner',
  'computers.stop': 'account-owner',
  'computers.open_sign_in_window': 'account-owner',
  'computers.start_chat': 'account-owner',
  'computers.take_control': 'account-owner',
  'computers.return_control': 'account-owner',
  'computers.send_input': 'account-owner',
  // A person here or on an encrypted connection, in Backups' own words (DOR-4978).
  'config.list_backups': 'person-at-this-computer',
  'config.remove_backup': 'person-at-this-computer',
  // The spend limit and an app's price, behind the bar their hand routes ran (DOR-4978).
  'connectors.set_spending_limit': 'account-owner',
  // Removing a key DorkOS reaches apps with, in its hand route's words (DOR-4978).
  'connectors.remove_provider_key': 'account-owner',
  'connectors.set_spending_price': 'account-owner',
  // The owner's own view of one of their published pages, for the canvas frame (canvas-html).
  'page.view_token': 'account-owner',
  // The DorkOS account's owner writes that take no hold, in their hand routes' words (DOR-4978).
  'cloud.cancel_link_flow': 'account-owner',
  'cloud.check_account_link': 'account-owner',
  'cloud.release_seat': 'account-owner',
  'cloud.undo_filled_credits': 'account-owner',
  'cloud.dismiss_credits_notice': 'account-owner',
  'cloud.cancel_move': 'account-owner',
  // Removing a group of Relay's dead letters, behind the owner bar (DOR-4978).
  'relay.remove_dead_letters': 'account-owner',
  // The owner at the front door, in the hand route's own bars: withdrawing remote access (DOR-4978).
  'remote-access.withdraw': 'front-door',
  'remote-access.start_setup': 'front-door',
  'remote-access.select_mode': 'front-door',
  'mcp.set_global_server_access': 'front-door',
  'permissions.set_preset': 'decision-authority',
  'permissions.set_defaults': 'decision-authority',
  'permissions.undo_change': 'decision-authority',
  // The Agent browser's human controls, in their hand routes' own decision (DOR-4978).
  'local-browser.get_modes': 'local-browser',
  'local-browser.list_profiles': 'local-browser',
  'local-browser.stop_profile_share': 'local-browser',
  // The person's Claude sign-in list (DOR-4978).
  'runtimes.claude_signins': 'account-owner',
  'runtimes.add_never_use_organization': 'account-owner',
  'runtimes.remove_never_use_organization': 'account-owner',
  'runtimes.add_never_use_folder': 'account-owner',
  'runtimes.remove_never_use_folder': 'account-owner',
  'runtimes.confirm_signin': 'account-owner',
  // Which Claude accounts work in which projects (DOR-4978): the person bar the hand routes ran.
  'runtimes.set_project_accounts': 'person',
  'runtimes.set_account_only_projects': 'person',
  'runtimes.set_account_no_auto_move': 'person',
  'runtimes.set_account_agents_may_pick': 'person',
  'runtimes.keep_credits_out_of_project': 'person',
  // What the runtime setup screens and the sign-in page do, each behind its hand route's own bar
  // (DOR-4978): only where the caller is, or the owner's or a person's.
  'runtimes.list_doe_credits_models': 'place',
  'runtimes.find_ollama': 'place',
  'runtimes.list_ollama_models': 'place',
  'sign-in-landings.get': 'place',
  'sign-in-landings.retry': 'place',
  'runtimes.start_login': 'front-door',
  'runtimes.set_doe_inference': 'front-door',
  'runtimes.check_account_usage': 'decision-authority',
  'runtimes.dismiss_found_folder': 'decision-authority',
  'relay.confirm_connection_settings': 'account-owner',
  'relay.unconfirm_connection_settings': 'account-owner',
};

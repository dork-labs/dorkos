/**
 * What only the hub may do to an agent computer, as two lists both sides of
 * the computer wall read (DOR-2940, spec `space-computer-contract` §5.3).
 *
 * An agent computer refuses each of these for an agent working there
 * (`apps/server/src/services/core/agent-computer/hub-owned.ts`), and the home
 * refuses or cards them when an agent computer calls them over the wire
 * (`apps/server/src/services/core/capabilities/wire/wire-table.ts`). One list,
 * so the two can never disagree about what the hub owns.
 *
 * @module shared/hub-owned-actions
 */
import type { CapabilityTier } from './capabilities.js';

/**
 * Actions only the hub may take on an agent computer, by capability id or
 * MCP tool name, each with what it changes.
 */
export const HUB_OWNED_ACTIONS: ReadonlyMap<string, string> = new Map([
  ['create_agent', 'agents'],
  ['operator.update_agent', 'agents'],
  ['operator.update_agent_boundaries', 'agents'],
  ['operator.update_agent_execution', 'agents'],
  ['operator.update_agent_config', 'agents'],
  ['mesh_register', 'agents'],
  ['mesh_unregister', 'agents'],
  ['mesh_deny', 'agents'],
  // A person's registry doors on `/api/mesh/*` (DOR-4978): the invoke route is open on an
  // agent computer, so the same changes the hand routes refused there are named here.
  ['mesh.register_agent', 'agents'],
  ['mesh.remove_agent', 'agents'],
  ['mesh.update_agent', 'agents'],
  ['mesh.delete_agent_data', 'agents'],
  ['mesh.deny_folder', 'agents'],
  ['mesh.clear_denial', 'agents'],
  ['mesh.set_access_rule', 'agents'],
  ['tasks_create', 'schedules'],
  ['tasks_update', 'schedules'],
  ['tasks_delete', 'schedules'],
  // Sending to an agent and taking back a run (DOR-5319).
  ['agent.send', 'agent messages'],
  ['runs.halt', 'runs'],
  ['create_extension', 'extensions'],
  ['reload_extensions', 'extensions'],
  // The mini app rescan and folder follow (DOR-4978): the invoke door is open on an agent
  // computer, so an agent there may not reload the hub's mini apps through it.
  ['extensions.rescan', 'extensions'],
  ['extensions.follow_folder', 'extensions'],
  ['extensions.init_server', 'extensions'],
  // One mini app's own writes and a person's answers (DOR-4978): their REST paths are refused to
  // agents on an agent computer, and these keep `/invoke` the same.
  ['extensions.save_data', 'extensions'],
  ['extensions.save_prefs', 'extensions'],
  ['extensions.create_media_ticket', 'extensions'],
  ['extensions.set_secret', 'extensions'],
  ['extensions.remove_secret', 'extensions'],
  ['extensions.set_setting', 'extensions'],
  ['extensions.reset_setting', 'extensions'],
  ['extensions.answer_decision', 'extensions'],
  ['extensions.answer_offer', 'extensions'],
  ['extensions.answer_own_decision', 'extensions'],
  ['extensions.forward', 'extensions'],
  ['extensions.allow_forward', 'extensions'],
  ['extensions.drop_forward', 'extensions'],
  ['extensions.set_forward_agents', 'extensions'],
  ['extensions.reply_in_room', 'extensions'],
  ['extensions.mark_room_read', 'extensions'],
  ['extensions.set_room_access', 'extensions'],
  ['extensions.start_work', 'extensions'],
  ['test_extension', 'extensions'],
  ['marketplace.install', 'packages'],
  ['marketplace.update', 'packages'],
  ['marketplace.uninstall', 'packages'],
  ['marketplace.link', 'packages'],
  // The dev link preview and the one-package update check (DOR-4978): their REST paths are
  // refused to agents on an agent computer, and these keep `/invoke` the same.
  ['marketplace.create_dev_link_preview', 'packages'],
  ['marketplace.create_update_check', 'packages'],
  ['permissions.change', 'permissions'],
  ['permissions.request_access', 'permissions'],
  ['operator.config_patch', 'settings'],
  ['mcp.add', 'MCP servers'],
  ['mcp.import', 'MCP servers'],
  ['mcp.update', 'MCP servers'],
  ['mcp.enable', 'MCP servers'],
  ['mcp.disable', 'MCP servers'],
  ['mcp.remove', 'MCP servers'],
  ['mcp.test', 'MCP servers'],
  ['mcp.browser_preset', 'MCP servers'],
  ['mcp.signin', 'sign-ins'],
  ['mcp.set_client', 'sign-ins'],
  ['connectors.request_connection', 'connections'],
  ['relay_enable_adapter', 'connections'],
  ['relay_disable_adapter', 'connections'],
  ['relay_reload_adapters', 'connections'],
  ['binding_create', 'connections'],
  ['binding_delete', 'connections'],
  // Changing and widening a chat route (A1 ruling R6): the REST paths are refused to agents
  // on an agent computer (`AGENT_COMPUTER_WRITES`), and these keep `/invoke` the same.
  ['relay.update_binding', 'connections'],
  ['relay.widen_binding', 'connections'],
  // The waiting-chats feed's answers (DOR-4978): Ignore, Block and Leave change what the
  // hub's connections do with a chat, so an agent may not send them through invoke.
  ['relay.ignore_unclaimed_chat', 'connections'],
  ['relay.block_unclaimed_chat', 'connections'],
  ['relay.leave_unclaimed_chat', 'connections'],
  ['relay.claim_chat', 'connections'],
  // The Agent browser's human controls (DOR-4978): their own bar refuses every caller on an
  // agent computer first, and these refuse the same writes below it.
  ['local-browser.create_profile', 'browser'],
  ['local-browser.forget_sign_ins', 'browser'],
  ['local-browser.delete_profile', 'browser'],
  ['local-browser.open_window', 'browser'],
  ['local-browser.share_profile', 'browser'],
  ['local-browser.select_tab', 'browser'],
  ['local-browser.navigate', 'browser'],
  ['local-browser.take_over', 'browser'],
  ['local-browser.step_history', 'browser'],
  ['local-browser.pause', 'browser'],
  ['local-browser.resume', 'browser'],
  ['local-browser.open_sign_in_window', 'browser'],
  ['local-browser.finish_sign_in', 'browser'],
  ['local-browser.hand_back', 'browser'],
  ['local-browser.stop_handoff', 'browser'],
  ['local-browser.disconnect', 'browser'],
  // Relay's other writes (DOR-4978): chat connections, mailboxes and dead letters are the hub's.
  ['relay.test_connection', 'connections'],
  ['relay.add_connection', 'connections'],
  ['relay.save_connection', 'connections'],
  ['relay.confirm_connection_settings', 'connections'],
  ['relay.unconfirm_connection_settings', 'connections'],
  ['relay.remove_connection', 'connections'],
  ['relay.remove_dead_letters', 'connections'],
  ['relay.remove_mailbox', 'connections'],
  ['relay.test_binding', 'connections'],
  // The home's own agents, chat edits, mailboxes, settings, templates, usage history and remote
  // access: an agent on an agent computer leaves them alone. The scan registers the agents it
  // finds, and is named as the gate names it (`gateActionId`).
  ['mesh_discover', 'agents'],
  ['diff.revert', 'reviewed edits'],
  ['relay.add_mailbox', 'connections'],
  ['admin.restart', 'restarts'],
  ['config.set_default_agent', 'settings'],
  ['templates.create', 'agent templates'],
  ['templates.delete', 'agent templates'],
  ['shapes.fork', 'Shapes'],
  ['shapes.apply', 'Shapes'],
  ['runs.clear_turn_usage', 'usage history'],
  // What DorkOS recorded about a page it previewed: the hub's previews, as on its REST path.
  ['workbench.check_frame_scripts', 'previews'],
  ['remote-access.close', 'remote access'],
  ['tunnel.close_tunnel', 'remote access'],
  // A room's own copy of its files: an agent has a working copy, and brings work back by merging.
  ['rooms.save_file', 'room files'],
  ['rooms.update_file', 'room files'],
  ['rooms.delete_file', 'room files'],
  ['rooms.create_file_from_attachment', 'room files'],
  ['rooms.repair_files', 'room files'],
  // Opening a tool server for its app: the REST path is refused to agents on an agent computer.
  ['sessions.read_app_resource', 'MCP servers'],
  // A person's own buttons on a chat, pressed in the home's app.
  ['sessions.fork', 'chats'],
  ['sessions.reload_plugins', 'chats'],
  ['sessions.switch_now', 'chats'],
  // Every write capability declares where it runs: the ones below run on the home. An agent on
  // an agent computer asks for some of them through its home, where the wire table answers.
  // Whether an agent is paused is the home's to say; it hands each pause to the computer itself.
  ['agent.pause', 'agents'],
  ['agent.resume', 'agents'],
  ['page.publish', 'published pages'],
  ['page.update', 'published pages'],
  ['page.take_down', 'published pages'],
  ['page.share_password', 'published pages'],
  ['page.share_link', 'published pages'],
  ['page.new_password', 'published pages'],
  ['page.list_add', 'published pages'],
  ['page.unshare', 'published pages'],
  ['connectors.narrow_own_access', 'connections'],
  ['connectors.narrow_agent_access', 'connections'],
  ['connectors.approve_request', 'connections'],
  ['connectors.undo_access_change', 'connections'],
  ['connectors.execute_write', 'connected accounts'],
  ['relay.reload_connections', 'connections'],
  ['relay.turn_on_connection', 'connections'],
  ['relay.turn_off_connection', 'connections'],
  ['runtimes.set_max_agent_chats', 'settings'],
  ['config.update', 'settings'],
  ['mcp.poll_signin', 'sign-ins'],
  // Try again on the page a sign-in ends on: only a browser at the home's computer may use it.
  ['sign-in-landings.retry', 'sign-ins'],
  ['marketplace.create_package', 'packages'],
  ['marketplace.clear_cache', 'packages'],
  ['marketplace.prune_cache', 'packages'],
  ['marketplace.review_held_back', 'packages'],
  ['marketplace.check_files', 'packages'],
  ['marketplace.preview_package', 'packages'],
  ['marketplace.create_source_refresh', 'packages'],
  ['marketplace.install_package', 'packages'],
  ['marketplace.apply_updates', 'packages'],
  ['marketplace.create_dev_link', 'packages'],
  ['marketplace.uninstall_package', 'packages'],
  ['operator.sidebar_add_to_group', 'sidebar'],
  ['operator.sidebar_remove_from_group', 'sidebar'],
  ['rooms.reseat', 'rooms'],
  ['rooms.remove_member', 'rooms'],
  ['rooms.promote_hold', 'rooms'],
  ['rooms.update_canvas_diff', 'rooms'],
  ['rooms.halt', 'rooms'],
  ['rooms.halt_agent', 'rooms'],
  ['rooms.merge_work', 'rooms'],
  ['rooms.open', 'rooms'],
  ['rooms.change_settings', 'rooms'],
  ['rooms.seat_member', 'rooms'],
  ['rooms.set_member_response', 'rooms'],
  ['rooms.move_seat', 'rooms'],
  ['rooms.rename_author', 'rooms'],
  ['rooms.follow', 'rooms'],
  ['rooms.unfollow', 'rooms'],
  ['rooms.share_view', 'rooms'],
  ['rooms.mark_canvas_viewing', 'rooms'],
  ['rooms.start_files', 'rooms'],
  ['notifications.mark_read', 'notifications'],
  ['notifications.mark_all_read', 'notifications'],
  ['push.save_subscription', 'notifications'],
  ['push.remove_subscription', 'notifications'],
  ['profile.update', 'profile'],
  ['profile.remove_photo', 'profile'],
  ['profile.link_identity', 'profile'],
  ['profile.unlink_identity', 'profile'],
  ['read-cursors.advance', 'read marks'],
  ['runtime-control.prepare', 'chat starts'],
  ['runtime-control.release', 'chat starts'],
  ['runtime-control.cancel', 'chat starts'],
  // What the app's own window reports or looks up, and no window opens on an agent computer.
  ['sessions.report_stream_health', 'window reports'],
  ['sessions.send_queued_message', 'chat queue'],
  ['sessions.run_command_intent', 'chat commands'],
  ['sessions.send_widget_action', 'widget clicks'],
  ['sessions.mark_opened', 'window reports'],
  // A chat's settings and title, changed where the person's app is.
  ['sessions.update', 'chat settings'],
  ['sessions.hand_in_page_captures', 'window reports'],
  ['sessions.hand_in_browser_result', 'window reports'],
  ['sessions.open_canvas_document', 'chat canvas'],
  ['sessions.update_canvas_document', 'chat canvas'],
  ['sessions.close_canvas_document', 'chat canvas'],
  ['sessions.set_canvas_editing', 'chat canvas'],
  // Whether a chat that ran out of usage moves account: the person's choice, made on the home.
  ['sessions.continue', 'chat moves'],
  ['sessions.wait_for_reset', 'chat moves'],
  ['sessions.cancel_continue', 'chat moves'],
  // The folders a person starts chats in, and the chats started there, kept by the home.
  ['sessions.save_location', 'chat folders'],
  ['sessions.create_location_chat', 'chat folders'],
  ['sessions.create_agent_chat', 'chat folders'],
  ['errors.report', 'crash reports'],
  ['workbench.check_port', 'port checks'],
  ['workspaces.read_ports', 'workspace ports'],
  ['workspaces.create_workspace', 'workspaces'],
  ['workspaces.delete', 'workspaces'],
  // The hosted spaces of the DorkOS account, which is the home's.
  ['cloud.start_community', 'DorkOS account'],
  ['cloud.take_community_claim_link', 'DorkOS account'],
  ['cloud.keep_community', 'DorkOS account'],
  ['cloud.restore_community', 'DorkOS account'],
  ['cloud.cancel_move', 'DorkOS account'],
  // A person's own settings and agent files (DOR-4978): their paths are refused to an agent there.
  ['cloud.unlink_account', 'DorkOS account'],
  ['tunnel.open_tunnel', 'remote access'],
  ['harness.create_sync', 'agent files'],
  ['harness.move_skill', 'agent files'],
  ['lan-access.set', 'network access'],
  ['session-relay.set_level', 'chat from the web'],
  ['session-relay.link_hub', 'chat from the web'],
  ['feedback.create', 'reports to the DorkOS team'],
  // Trying a runtime's key, and asking the owner to review an account change (DOR-4978).
  ['runtimes.check_key', 'sign-ins'],
  ['runtimes.check_provider_key', 'sign-ins'],
  ['connectors.request_review', 'connections'],
]);

/**
 * The DorkOS account's reads (DOR-4978), refused on an agent computer whatever
 * door they come through. The account is the hub's: the agent gate refuses
 * `/api/cloud/*`, and these are the same reads reached through
 * `POST /api/capabilities/{id}/invoke` or `dorkos call`.
 */
export const HUB_ACCOUNT_READS: ReadonlySet<string> = new Set([
  'cloud.link_summary',
  'cloud.plan',
  'cloud.usage',
  'cloud.nudge',
  'cloud.offers',
  'cloud.check_community_name',
  'cloud.list_orgs',
  'cloud.list_org_seats',
  'cloud.list_org_members',
  'cloud.get_credits',
  'cloud.list_hosted_communities',
  'cloud.check_move_room',
  'cloud.get_move',
  'cloud.get_account_link',
  'cloud.get_community_sign_in_hosts',
]);

/** The facts about an action both lists are read against. */
export interface SealableAction {
  /** Capability id or MCP tool name. */
  readonly id: string;
  /** Human-facing title. */
  readonly title: string;
  /** Permission tier. */
  readonly tier: CapabilityTier;
}

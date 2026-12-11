/**
 * Which of DorkOS's own tools hand the calling turn someone else's text (DOR-3969, spec §4.7), so
 * the turn is marked as one that read outside text when it calls them. Every tool an agent can
 * reach is named here once, by capability id or hand-registered tool name, and a census test fails
 * until a new one is (`__tests__/dorkos-tool-reads.test.ts`). A name this table does not know (an
 * extension's tool) marks: an unknown answer fails closed. That costs something lasting: a marked
 * turn leaves its chat recorded as one that held outside words, so class a new tool on purpose.
 *
 * Three kinds:
 *
 * - `outside`: what it returns may hold words from outside the team (a page, a package's README,
 *   another server's answer, a run's output, a transcript). Marks on every call that returns.
 * - `self`: the tool marks the turn itself, only when what it returned holds outside words: a room
 *   read that returned a stranger's or a mini app's post, a chat read of a chat that held outside
 *   words, a connected app's read (every one).
 * - a check on what came back, for a list that may name a third-party package: an agent or extension
 *   installed from a marketplace, or a package from anywhere but the person's own marketplace.
 * - `local`: it returns only what DorkOS, a person on this computer or the team wrote: settings,
 *   ids, labels, statuses, the agent's own files and notes, and what the team chose to keep (an
 *   agent it registered, a package or extension it installed). Labels a stranger could set (a chat's
 *   title, a bridged person's display name) are sanitized names, not text a model is asked to act
 *   on, so they stay here.
 *
 * Marked from what the server verified (`mark-caller-turn.ts`), never from a tool's arguments.
 *
 * @module services/core/capabilities/dorkos-tool-reads
 */
import { PERSONAL_MARKETPLACE_NAME } from '../../marketplace-mcp/personal-marketplace.js';
import { NPM_AUDIT_FINDINGS_PREFIX } from '@dorkos/shared/marketplace-schemas';
import { markCallerTurnOutsider, type CallerTurn } from './mark-caller-turn.js';
import { CONNECTOR_OWNER_DOOR_READS } from './declarations/connector-door-reads.js';
import { PAGE_READS } from './declarations/page-reads.js';
import { anySecuritySummary } from './declarations/security-summary-reads.js';

/**
 * A check on what a tool returned: whether it holds outside text. For a hand-registered tool, the
 * value is the JSON its result carries.
 */
export type ReturnsOutsideText = (returned: unknown) => boolean;

/** Whether a DorkOS tool can hand its caller outside text, and who marks the turn when it does. */
export type DorkosToolRead = 'outside' | 'self' | 'local' | ReturnsOutsideText;

/** Whether any entry in `list` under `key` came from a package someone outside the team published. */
const anyFromPackage =
  (key: string): ReturnsOutsideText =>
  (returned) => {
    const value = (returned as Record<string, unknown> | null)?.[key];
    const list = Array.isArray(value) ? value : [value];
    return list.some((entry) => (entry as { fromPackage?: unknown } | null)?.fromPackage === true);
  };

/**
 * Whether any mini app under `key` came inside a plugin: what `list_extensions` marks as
 * `fromPackage`, read off the records the mount's list answers (`sourcePlugin`).
 */
const anyExtensionFromPlugin =
  (key: string): ReturnsOutsideText =>
  (returned) => {
    const list = (returned as Record<string, unknown> | null)?.[key];
    return (
      Array.isArray(list) &&
      list.some((entry) => typeof (entry as { sourcePlugin?: unknown })?.sourcePlugin === 'string')
    );
  };

/** Whether a rescan's list (a bare array of mini apps) holds one a plugin brought, as above. */
const anyRescannedFromPlugin: ReturnsOutsideText = (returned) =>
  anyExtensionFromPlugin('extensions')({ extensions: returned });

/**
 * Whether any kind of chat connection on a page came with a plugin, not with DorkOS: its setup
 * words (descriptions, help, guides) are the plugin author's.
 */
const anyConnectionKindFromPlugin: ReturnsOutsideText = (returned) => {
  const entries = (returned as { entries?: unknown } | null)?.entries;
  return (
    Array.isArray(entries) &&
    entries.some(
      (entry) => (entry as { manifest?: { builtin?: unknown } } | null)?.manifest?.builtin !== true
    )
  );
};

/** Whether a page holds any row under `key`: each one a plugin's own display text. */
const anyRow =
  (key: string): ReturnsOutsideText =>
  (returned) => {
    const list = (returned as Record<string, unknown> | null)?.[key];
    return Array.isArray(list) && list.length > 0;
  };

/**
 * Whether any source's last fetch carries a `reason`: git's or the remote's own words when a
 * fetch failed.
 */
const anySourceFetchReason: ReturnsOutsideText = (returned) => {
  const sources = (returned as { sources?: unknown } | null)?.sources;
  return (
    Array.isArray(sources) &&
    sources.some(
      (source) =>
        typeof (source as { lastFetch?: { reason?: unknown } } | null)?.lastFetch?.reason ===
        'string'
    )
  );
};

/** Whether any installed package under `key` came from somewhere but the person's own marketplace. */
const anyInstalledFromOutside =
  (key: string): ReturnsOutsideText =>
  (returned) => {
    const installed = (returned as Record<string, unknown> | null)?.[key];
    return (
      Array.isArray(installed) &&
      installed.some(
        (entry) =>
          (entry as { installedFrom?: unknown }).installedFrom !== PERSONAL_MARKETPLACE_NAME
      )
    );
  };

/** How deep {@link holdsAuditFinding} looks into a result before it stops and marks. */
const AUDIT_SEARCH_DEPTH = 8;

/**
 * Whether a marketplace result carries what npm's audit found (DOR-2395): a library's name and an
 * advisory's title, both written by strangers. Searched anywhere in the result, since installs,
 * updates and installed lists put the warning in different places; a result too deep to search
 * marks.
 */
function holdsAuditFinding(value: unknown, depth = 0): boolean {
  if (typeof value === 'string') return value.startsWith(NPM_AUDIT_FINDINGS_PREFIX);
  if (!value || typeof value !== 'object') return false;
  if (depth >= AUDIT_SEARCH_DEPTH) return true;
  const children = Array.isArray(value) ? value : Object.values(value);
  return children.some((child) => holdsAuditFinding(child, depth + 1));
}

/** A check that also marks a result carrying an npm audit finding. */
const orAuditFinding =
  (check?: ReturnsOutsideText): ReturnsOutsideText =>
  (returned) =>
    holdsAuditFinding(returned) || (check?.(returned) ?? false);

/** Every DorkOS tool an agent can reach, by capability id or hand-registered tool name. */
export const DORKOS_TOOL_READS: Readonly<Record<string, DorkosToolRead>> = {
  // ── Pages and browsers: whatever the page says ─────────────────────────────
  'ui.read_page': 'outside',
  'ui.read_console': 'outside',
  'ui.read_network': 'outside',
  'ui.screenshot': 'outside',
  'ui.wait_for': 'outside',
  'ui.click': 'outside',
  'ui.type': 'outside',
  'ui.press': 'outside',
  'ui.scroll': 'outside',
  'ui.record_stop': 'outside',
  'ui.read_canvas_document': 'outside',
  'local_browser.observe': 'outside',
  'local_browser.screenshot': 'outside',
  'local_browser.act': 'outside',
  // ── Text a third party wrote ───────────────────────────────────────────────
  'harness.home_skill': (returned) =>
    (returned as { status?: unknown } | null)?.status === 'available',
  'marketplace.search': 'outside',
  'marketplace.get': 'outside',
  'marketplace.recommend': 'outside',
  // A source's listing, a newer version's disclosure and a held-back package's effects are
  // the package's own text (DOR-4978).
  'marketplace.browse': 'outside',
  'marketplace.check_updates': 'outside',
  'marketplace.list_held_back': 'outside',
  'connector.list_toolkits': 'outside',
  'connector.recommend': 'outside',
  // What the app answered: an updated issue, a thread, an event, written by other people.
  'connectors.execute_destructive': 'outside',
  'mcp.test': 'outside',
  // A server's own tool names and descriptions, which its publisher wrote.
  'mcp.check_global_tools': 'outside',
  // A person's Heartbeat page: each beat's summary can quote what the beat read (agents are refused).
  'heartbeat.view_page': 'outside',
  mesh_discover: 'outside',
  test_extension: 'outside',
  // ── What other turns read or said ──────────────────────────────────────────
  'audit.transcript_read': 'outside',
  // Event summaries can quote what a call was given, such as an email's subject.
  'audit.query': 'outside',
  'audit.get': 'outside',
  'audit.account_timeline': 'outside',
  'rooms.read_canvas': 'outside',
  tasks_get_run_history: 'outside',
  // The app's run reads (DOR-4978): a run's summary is its own words, which quote what it read.
  'tasks.view_runs': 'outside',
  'tasks.view_run': 'outside',
  relay_get_trace: 'outside',
  // ── Marks itself, when what it returned holds outside words ────────────────
  'rooms.read_history': 'self',
  'rooms.search_history': 'self',
  'rooms.search_member_rooms': 'self',
  // A room with a member on a bridged chat, whose name a stranger wrote.
  'rooms.list_member_rooms': 'self',
  'rooms.get_room': 'self',
  'rooms.find_room': 'self',
  'chat.read': 'self',
  'chat.view_received_message': 'self',
  // A listed chat that holds outside words, whose title may quote them.
  'audit.running_chats': 'self',
  // The same for an agent's chats, ended ones too (DOR-4970).
  'work-graph.agent_chats': 'self',
  // An opened note marks when a line of it was saved while reading outside words.
  'memory.read': 'self',
  // Every to-do tool marks when a to-do it hands back carries a stranger's words, never for the
  // team's own, through one check (DOR-4666, `todos/todo-word-marks.ts`). `todos.*` are behind
  // `DORKOS_TODOS_ENABLED`.
  'todos.add': 'self',
  'todos.update': 'self',
  'todos.list': 'self',
  'todo_promises.add': 'self',
  'todo_promises.update': 'self',
  'todo_promises.list': 'self',
  // The app's to-do and promise doors (DOR-4978) mark the same way.
  'todos.view_list': 'self',
  'todos.view_card': 'self',
  'todos.view_promises': 'self',
  'todos.add_promise_for_agent': 'self',
  'todos.add_as_person': 'self',
  'todos.change_as_person': 'self',
  'todos.change_promise': 'self',
  'todos.confirm_promise': 'self',
  'connectors.execute_read': 'self',
  // Both mark with the verified connection's own source, or a generic one when no single
  // connection answered (DOR-5646), so a write back to that one connection can skip the ask.
  'connectors.execute_write': 'self',
  'connectors.list_granted_operations': 'self',
  // ── Marks when a listed entry came from a third-party package ──────────────
  // ...or carried a marketplace's security-fix summary (DOR-3069).
  'marketplace.list_installed': orAuditFinding(
    (returned) =>
      anyInstalledFromOutside('installed')(returned) || anySecuritySummary('installed')(returned)
  ),
  // The marketplace's reads on `/api/marketplace/*` (DOR-4978) mark the same way.
  'marketplace.list_installations': orAuditFinding(anyInstalledFromOutside('packages')),
  'marketplace.read_installed': orAuditFinding(anyInstalledFromOutside('installations')),
  // A security fix's summary is the marketplace's words (DOR-3069).
  'marketplace.list_update_notices': anySecuritySummary('security', 'skipped'),
  // A failed fetch's `reason` can carry git's stderr or a remote's `remote:` lines.
  'marketplace.list_sources': anySourceFetchReason,
  'marketplace.list_marketplaces': anySourceFetchReason,
  // A check whose fetch failed says why in git's or the remote's own words (DOR-4978).
  'marketplace.check_files': (returned) =>
    (returned as { outcome?: unknown } | null)?.outcome === 'fetch-failed',
  mesh_list: anyFromPackage('agents'),
  mesh_inspect: anyFromPackage('agent'),
  // The registry's doors on `/api/mesh/*` (DOR-4978): an agent a package brought marks, as
  // `mesh_list` does.
  'mesh.list_agents': anyFromPackage('agents'),
  list_extensions: anyFromPackage('extensions'),
  // The mini app lists on `/api/extensions` (DOR-4978): one a plugin brought marks, as
  // `list_extensions` does, and every waiting set is a plugin's.
  'extensions.list': anyExtensionFromPlugin('extensions'),
  'extensions.list_approval_sets': anyRow('sets'),
  // The approval and step-up lists (DOR-4978, R5): each waiting or risky mini app is named by its
  // own manifest, and an approval left behind names the plugin that brought it.
  'extensions.list_pending_approvals': anyRow('approvals'),
  'extensions.list_stale_approvals': (returned) =>
    ((returned as { approvals?: { plugin?: unknown }[] } | null)?.approvals ?? []).some(
      (row) => typeof row.plugin === 'string'
    ),
  'extensions.list_step_up_risks': anyRow('risks'),
  // The trusted code sources (DOR-4978): `owner/repo` names a person on this computer chose.
  'extensions.list_trusted_sources': 'local',
  // The rescan answers the same list, bare (DOR-4978).
  'extensions.rescan': anyRescannedFromPlugin,
  // The kinds of chat connection on `/api/relay` (DOR-4978): one a plugin brought marks.
  'relay.list_connection_kinds': anyConnectionKindFromPlugin,
  // ── Only what DorkOS, this computer or the team wrote ──────────────────────
  'operator.activity_list': 'local',
  'operator.config_get': 'local',
  'operator.check_update': 'local',
  'operator.agents_recent_activity': 'local',
  'operator.feedback_draft': 'local',
  'operator.update_agent': 'local',
  'operator.update_agent_boundaries': 'local',
  'operator.update_agent_execution': 'local',
  'operator.update_agent_config': 'local',
  'operator.config_patch': 'local',
  'operator.sidebar_add_to_group': 'local',
  'operator.sidebar_remove_from_group': 'local',
  // What a package's npm libraries were found to have (DOR-2395) is a stranger's words.
  'marketplace.install': orAuditFinding(),
  // A person's skip answers with nothing (DOR-3069).
  'marketplace.skip_security_update': 'local',
  // ...and its checks carry a security fix's summary, the marketplace's words (DOR-3069).
  'marketplace.update': orAuditFinding(anySecuritySummary('checks')),
  'marketplace.uninstall': 'local',
  'marketplace.create_package': 'local',
  'marketplace.link': 'local',
  'marketplace.cache_status': 'local',
  'marketplace.list_dev_links': 'local',
  // The cache, and raising a held-back card again (DOR-4978): counts, paths and `asked`.
  'marketplace.clear_cache': 'local',
  'marketplace.prune_cache': 'local',
  'marketplace.review_held_back': 'local',
  'connectors.list_granted_connections': 'local',
  'connectors.request_connection': 'local',
  'connectors.get_connection_request': 'local',
  'connectors.narrow_own_access': 'local',
  'connectors.narrow_agent_access': 'local',
  'connectors.approve_request': 'local',
  'connectors.undo_access_change': 'local',
  'connectors.list_access_changes': 'local',
  'connectors.cancel_held_action': 'local',
  // The owner's connector doors: agents are refused every one (`declarations/connector-door-reads.ts`).
  ...CONNECTOR_OWNER_DOOR_READS,
  ...PAGE_READS,
  // The person's extension doors (DOR-4978): agents are refused; extension records only.
  'extensions.dismiss_approval': 'local',
  'extensions.remove': 'local',
  'extensions.forget_approval': 'local',
  'extensions.restart': 'local',
  // Which mini app ids a folder change loaded and put away (DOR-4978).
  'extensions.follow_folder': 'local',
  // The chat-connection setup reads (DOR-4978): settings with secrets masked, statuses and
  // routes, as `relay_list_adapters` reads them.
  'relay.list_connections': 'local',
  'relay.get_connection': 'local',
  'relay.list_chat_routes': 'local',
  // Removing a connection answers `{ ok }` only (DOR-4978, R6).
  'relay.remove_connection': 'local',
  // Changing and widening a chat route answer the route as stored (A1 ruling R6), as
  // `relay.get_chat_route` reads it.
  'relay.update_binding': 'local',
  'relay.widen_binding': 'local',
  'relay.get_chat_route': 'local',
  // The claim feed (DOR-4978): ids, counts and the chat's and sender's names the platform gave,
  // never a message body.
  'relay.list_unclaimed_chats': 'local',
  'relay.ignore_unclaimed_chat': 'local',
  'relay.block_unclaimed_chat': 'local',
  'relay.leave_unclaimed_chat': 'local',
  // Where network access stands (DOR-4978): this computer's own setting and addresses.
  'lan-access.status': 'local',
  // Where remote access stands (DOR-4978): this computer's own setting and address.
  'remote-access.report': 'local',
  // The Inbox (DOR-4978): an agent reads it empty, and is refused its read state and the push
  // devices; each answers counts and device rows only.
  'notifications.list': 'local',
  'notifications.mark_all_read': 'local',
  'notifications.mark_read': 'local',
  'push.get_vapid_public_key': 'local',
  'push.list_subscriptions': 'local',
  'push.save_subscription': 'local',
  'push.remove_subscription': 'local',
  // The crash-report intake and the port check (DOR-4978): each answers `ok`, or a yes or no
  // about a port.
  'errors.report': 'local',
  'workbench.check_port': 'local',
  // Closing a terminal (DOR-4978): it answers nothing.
  'terminal.close': 'local',
  // The person's profile writes and read cursors (DOR-4978): an agent is refused each; each
  // answers a name the person typed, nothing, or a read position.
  'profile.update': 'local',
  'profile.remove_photo': 'local',
  'profile.link_identity': 'local',
  'profile.unlink_identity': 'local',
  'read-cursors.advance': 'local',
  // A canvas document's reads (DOR-5595): its channel holds the events its page sent, and a
  // page may be any site, so it is outside text; a receipt, the routes, the waiting work and the
  // save evidence are ids, statuses and labels DorkOS or the team wrote.
  'canvas.read_doc_channel': 'outside',
  'canvas.get_doc_event': 'local',
  'canvas.list_doc_routes': 'local',
  'canvas.list_doc_work': 'local',
  'canvas.list_doc_file_saves': 'local',
  'mcp.list': 'local',
  'mcp.add': 'local',
  'mcp.import': 'local',
  'mcp.update': 'local',
  'mcp.remove': 'local',
  'mcp.enable': 'local',
  'mcp.disable': 'local',
  'mcp.signin': 'local',
  'mcp.poll_signin': 'local',
  'mcp.set_client': 'local',
  'mcp.browser_preset': 'local',
  // A person's MCP servers for every agent: agents are refused, and all but the tool check
  // return what the person typed or the team's own settings.
  // A person's MCP servers for every agent and who uses one without asking (DOR-4978): what
  // the person typed, secrets by name only; the handler refuses an agent anyway.
  'mcp.list_global_servers': 'local',
  'mcp.list_global_allows': 'local',
  'mcp.check_global_args': 'local',
  'mcp.add_global_server': 'local',
  'mcp.replace_global_server': 'local',
  'mcp.remove_global_server': 'local',
  'mcp.undo_global_allow': 'local',
  // A person's own API keys (DOR-5313): agents are refused, and each returns the owner's own settings.
  'program.create': 'local',
  'program.list': 'local',
  'program.update': 'local',
  'program.revoke': 'local',
  // Where a person's usage data goes (DOR-5000): agents are refused, and each returns the
  // owner's own settings, keys never.
  'telemetry.list_destinations': 'local',
  'telemetry.add_destination': 'local',
  'telemetry.update_destination': 'local',
  'telemetry.remove_destination': 'local',
  'telemetry.test_destination': 'local',
  'telemetry.set_built_in_destination': 'local',
  'rooms.post': 'local',
  'rooms.react': 'local',
  'rooms.merge': 'local',
  'rooms.set_up_files': 'local',
  'rooms.repo_status': 'local',
  'rooms.create': 'local',
  'rooms.add_members': 'local',
  'rooms.remove_members': 'local',
  'rooms.update': 'local',
  'rooms.leave': 'local',
  'rooms.archive': 'local',
  'rooms.reseat_options': 'local',
  'rooms.reseat': 'local',
  'rooms.handoff_status': 'local',
  'session.compact': 'local',
  // A link's kind and ids only, never the thing's text (DOR-5046).
  'link.resolve': 'local',
  'chat.send': 'local',
  'chat.stop': 'local',
  'work-queue.add': 'local',
  'work-queue.remove': 'local',
  'work-queue.list': 'local',
  'work-queue.read_agent': 'local',
  'work-queue.configure': 'local',
  'work-queue.reorder': 'local',
  'work-queue.requeue': 'local',
  // A person's own queue doors: agents are refused, and the queue is the team's own words.
  'work-queue.view_queue': 'local',
  'work-queue.change_settings': 'local',
  'work-queue.stop_all': 'local',
  'work-queue.set_order': 'local',
  'work-queue.add_item': 'local',
  'work-queue.remove_item': 'local',
  'work-queue.requeue_item': 'local',
  'work-claims.claim': 'local',
  'work-claims.check': 'local',
  'work-claims.release': 'local',
  // A program's own claims (DOR-5463): no agent reaches them (the program bar), and they answer
  // with refs, times, the program's own note and other holders as days only.
  'work-claims.create_program_claim': 'local',
  'work-claims.delete_program_claim': 'local',
  'work-claims.list_program_claims': 'local',
  // Writes links between ids; it hands back only the refs it was sent.
  'work-graph.record-pr': 'local',
  'audit.verify': 'local',
  'agent.pause': 'local',
  'agent.resume': 'local',
  'agent.list_paused': 'local',
  // A person's move of an old persona into SOUL.md (DOR-4978).
  'agent.migrate_persona': 'local',
  // The agent a folder belongs to: the team's own agent files; another agent gets no instructions.
  'agent.current': 'local',
  // Chat from the web (DOR-4978): a status, browser labels and passkey labels. Only the status
  // reaches an agent, without the hub's address or the linked name.
  'session-relay.status': 'local',
  'session-relay.presence': 'local',
  'session-relay.devices': 'local',
  'session-relay.passkeys': 'local',
  'session-relay.pause': 'local',
  'session-relay.end_presence': 'local',
  'session-relay.unlink': 'local',
  'approvals.withdraw': 'local',
  'local_browser.state': 'local',
  'local_browser.ask_person': 'local',
  'memory.write': 'local',
  'ui.configure_doc_channel': 'local',
  'ui.approve_doc_route': 'local',
  'ui.revoke_doc_route': 'local',
  'ui.send_canvas_event': 'local',
  'ui.patch_canvas_state': 'local',
  'ui.control': 'local',
  'ui.state': 'local',
  'ui.record_start': 'local',
  'capabilities.list': 'local',
  'instructions.read': 'local',
  'permissions.request_access': 'local',
  'permissions.list': 'local',
  'permissions.change': 'local',
  // Settings, the same an agent reads on the permissions page (DOR-4978).
  // The default layer on `/api/permissions` (DOR-4978): settings a person made.
  'permissions.get': 'local',
  'permissions.view_agent': 'local',
  'permissions.view_agent_level': 'local',
  // The history: DorkOS's own summaries of each change, and who made it (DOR-4982).
  'permissions.view_history': 'local',
  'heartbeat.end_beat': 'local',
  'heartbeat.status': 'local',
  'heartbeat.wakers_off': 'local',
  'heartbeat.choose_triage_credits': 'local',
  // A chat's run records: statuses, ids, endings and fixed DorkOS lines. A
  // turn's words stay in its queue row and its runtime's transcript (§4.1).
  'runs.chat_runs': 'local',
  // Account and agent ids of the runs waiting for an account: no words.
  'runs.account_waits': 'local',
  // Clearing the turn usage ledger answers a row count: no words.
  'runs.clear_turn_usage': 'local',
  // Usage totals: numbers, ids, model ids and the names of agents the space knows.
  'runs.turn_usage': 'local',
  // The computer record: names a person set and ids the home minted (W5).
  'space-computers.list': 'local',
  'space-computers.get': 'local',
  'space-computers.rename': 'local',
  // The work graph's tree and work reads (DOR-4970): ids, states, relations, PR and ticket
  // references and dates, never a title or a chat's words.
  'work-graph.chat_tree': 'local',
  'work-graph.agent_work': 'local',
  'work-graph.chat_work': 'local',
  // Who claimed a ticket or PR, and when (DOR-4972): chat ids, times and fixed end words.
  'work-graph.work_item_chats': 'local',
  // A chat's runtime id and its stored settings: DorkOS's own values, never a chat's words (DOR-4978).
  'sessions.get_runtime_type': 'local',
  'sessions.get_settings': 'local',
  // A person's stop hands back the messages that waited, and the queue read lists them: words
  // another chat may have sent (DOR-4978). A task's stop answers a receipt only.
  'sessions.interrupt': 'outside',
  'sessions.queue': 'outside',
  'sessions.stop_task': 'local',
  // A window's reads and report (DOR-4978): day counts, a list of prompts an agent reads empty,
  // and an empty answer.
  'sessions.list_daily_counts': 'local',
  'sessions.list_pending_interactions': 'local',
  'sessions.report_stream_health': 'local',
  // What became of the chat's own background work: four words, nothing another chat sent.
  'chat.stop_background_work': 'local',
  // A person's own reads (DOR-4978): the accounts a chat could continue on, by their labels,
  // and the folder one of their saved references names.
  'sessions.get_continue_options': 'local',
  // Continuing a chat on another runtime (DOR-5552): the runtimes it may move to, the new
  // chat's id, and its links back and on; all the chat's own facts.
  'sessions.runtime_move_targets': 'local',
  'sessions.continue_on_runtime': 'local',
  'sessions.links': 'local',
  // The rest of the registry's doors: ids, health, counts, folders and a person's changes.
  'mesh.status': 'local',
  'mesh.topology': 'local',
  'mesh.list_denied': 'local',
  'mesh.register_agent': 'local',
  'mesh.remove_agent': 'local',
  'mesh.delete_agent_data': 'local',
  'mesh.deny_folder': 'local',
  'mesh.clear_denial': 'local',
  'mesh.set_access_rule': 'local',
  // Folder names, workspaces and the template catalog: what is on this
  // computer, written by the team.
  'directory.browse': 'local',
  'directory.default': 'local',
  'directory.create': 'local',
  // Any file's text inside a folder the caller names, a cloned repo's included.
  'diff.baseline': 'outside',
  'diff.advance_baseline': 'local',
  'diff.pending': 'local',
  'diff.revert': 'local',
  'workspaces.list': 'local',
  'workspaces.scan': 'local',
  'workspaces.pin': 'local',
  // A workspace's dev ports (DOR-4978): numbers DorkOS gave it.
  'workspaces.read_ports': 'local',
  // The default agent (DOR-4978): the name the caller sent.
  'config.set_default_agent': 'local',
  // The file browser (DOR-4978): a file's text can come from anywhere.
  'files.read_text': 'outside',
  // A project's agent-file status (DOR-4978): file, skill and package names from its folder.
  'harness.status': 'outside',
  'files.save': 'local',
  'files.create': 'local',
  'files.delete': 'local',
  'files.rename': 'local',
  'files.reveal': 'local',
  // The file lists (DOR-4978): names are labels, as folder names are.
  'files.list': 'local',
  'files.list_tree': 'local',
  'templates.list': 'local',
  // The installed Shapes on `/api/shapes` (DOR-4978): names and flags of what the team installed.
  'shapes.list': 'local',
  ping: 'local',
  get_server_info: 'local',
  get_session_count: 'local',
  get_agent: 'local',
  accounts_usage: 'local',
  // Who used an account's window (DOR-3590): counts, ids and chat titles; marks the turn itself
  // when a listed title may quote outside words.
  'runtimes.read_account_usage_breakdown': 'self',
  // Answers with the setting before and after, and how many chats run: DorkOS's own numbers.
  'runtimes.set_max_agent_chats': 'local',
  accounts_probe: 'local',
  session_start: 'local',
  // Prepared spin-offs return host-generated lease and run facts.
  'runtime-control.capabilities': 'local',
  'runtime-control.prepare': 'local',
  'runtime-control.release': 'local',
  'runtime-control.cancel': 'local',
  'runtime-control.status': 'local',
  tasks_list: 'local',
  tasks_create: 'local',
  tasks_update: 'local',
  tasks_delete: 'local',
  'tasks.view_list': 'local',
  'tasks.list_templates': 'local',
  // The runtime menus (DOR-4978): features and models a runtime declares stay local; a slash
  // command's or subagent's description may come with a plugin or a cloned repo.
  'capabilities.get': 'local',
  'models.get': 'local',
  'commands.list': 'outside',
  'subagents.list': 'outside',
  // The project list and the team roster (DOR-4978): names and statuses on this install.
  'projects.list': 'local',
  'team.list': 'local',
  // The app's runtime setup reads (DOR-4978): settings, labels, folder names, key hints.
  'runtimes.account_usage': 'local',
  'runtimes.found_accounts': 'local',
  'runtimes.account_eligibility': 'local',
  'runtimes.key_status': 'local',
  'runtimes.opencode_key_setup': 'local',
  'runtimes.doe_model_setup': 'local',
  // This computer's own reads (DOR-4978): counts, statuses and settings DorkOS wrote. The
  // OpenRouter sign-in's error is one of DorkOS's own sentences, never OpenRouter's words.
  'runtimes.openrouter_sign_in_status': 'local',
  'debug.auto_mode_stops': 'local',
  'debug.chat_spine': 'local',
  // The operator's diagnostic reads (DOR-4978): ids, counts, coarse enums and times DorkOS
  // recorded. A relay subject is an address DorkOS made; an adapter's error text is left out.
  'debug.dispatches': 'local',
  'debug.refusals': 'local',
  'debug.phantom_cancellations': 'local',
  'debug.projectors': 'local',
  'debug.room_bindings': 'local',
  'debug.relay_trace': 'local',
  'debug.doc_channel_metrics': 'local',
  'system.requirements': 'local',
  'system.memory': 'local',
  'system.shell_check': 'local',
  'keep-awake.status': 'local',
  'git.status': 'local',
  // The DorkOS account's reads (DOR-4978): what DorkOS's own service keeps for this account.
  'cloud.link_summary': 'local',
  'cloud.plan': 'local',
  'cloud.usage': 'local',
  'cloud.nudge': 'local',
  'cloud.offers': 'local',
  'cloud.check_community_name': 'local',
  // Its held writes (DOR-4978): the account's own answers, or the service's refusal.
  'cloud.start_link_flow': 'local',
  'cloud.assign_seat': 'local',
  'cloud.open_billing_page': 'local',
  'cloud.request_account_export': 'local',
  'cloud.request_account_deletion': 'local',
  'cloud.start_community': 'local',
  'cloud.take_community_claim_link': 'local',
  'cloud.keep_community': 'local',
  'cloud.restore_community': 'local',
  relay_list_endpoints: 'local',
  relay_notify_user: 'local',
  relay_list_adapters: 'local',
  relay_enable_adapter: 'local',
  relay_disable_adapter: 'local',
  relay_reload_adapters: 'local',
  relay_get_metrics: 'local',
  binding_list: 'local',
  binding_create: 'local',
  binding_delete: 'local',
  binding_list_sessions: 'local',
  mesh_register: 'local',
  mesh_deny: 'local',
  mesh_unregister: 'local',
  mesh_status: 'local',
  mesh_query_topology: 'local',
  create_agent: 'local',
  get_extension_api: 'local',
  get_extension_errors: 'local',
  create_extension: 'local',
  reload_extensions: 'local',
};

/**
 * How a DorkOS tool is classed. A name the table does not know marks, so a tool nobody classed
 * fails closed.
 *
 * @param name - The capability id or hand-registered tool name.
 */
export function dorkosToolReadOf(name: string): DorkosToolRead {
  return Object.hasOwn(DORKOS_TOOL_READS, name) ? DORKOS_TOOL_READS[name]! : 'outside';
}

/**
 * Mark the caller's turn after a DorkOS tool returned, when that tool hands its caller outside text
 * on every call, or its check finds some in what came back. A `self` tool has already decided, and a
 * `local` one never marks. A check that throws marks.
 *
 * @param name - The capability id or hand-registered tool name.
 * @param caller - The verified call.
 * @param returned - What the tool returned.
 */
export function markAfterDorkosTool(name: string, caller: CallerTurn, returned?: unknown): void {
  const read = dorkosToolReadOf(name);
  if (read === 'outside' || (typeof read === 'function' && holdsOutside(read, returned))) {
    markCallerTurnOutsider(caller, { kind: 'dorkos-tool' });
  }
}

/** Run a check on a tool's result, reading a hand-registered tool's JSON text; a throw marks. */
function holdsOutside(check: ReturnsOutsideText, returned: unknown): boolean {
  try {
    const content = (returned as { content?: { type?: string; text?: string }[] } | null)?.content;
    const text = content?.[0]?.type === 'text' ? content[0].text : undefined;
    return check(text !== undefined ? JSON.parse(text) : returned);
  } catch {
    return true;
  }
}

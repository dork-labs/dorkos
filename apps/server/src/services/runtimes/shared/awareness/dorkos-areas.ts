/**
 * What an agent can do in DorkOS, one line per area, in every agent's
 * start-of-session context (DOR-3219).
 *
 * ## Why this exists
 *
 * The orientation block used to name four subsystems (Console, Tasks, Relay,
 * Mesh), so an agent asked "can you use my browser?" or "add an MCP server"
 * answered from what it knew of the outside world: it sent a person to Terminal,
 * or recommended another tool, for something DorkOS already does (FB-61,
 * DOR-3157). On Claude Code most DorkOS tools are deferred and show up as bare
 * names, so the tool list alone does not tell an agent what an area is for.
 *
 * ## What it promises, and what it doesn't
 *
 * Each line says what an agent can DO, and names the permission areas that
 * govern it, never the agent's current level: a level can change at any moment,
 * and a stale "Allowed" in a cached prompt would read as permission. The block
 * points at the tool that reports the live levels instead. Lines describe only
 * what is built and works today (the demo-claim gate in `meta/ROADMAP.md`).
 *
 * **Trusted system text, written here and nowhere else.** Nothing in it is read
 * from a release note, a room, a file or the network, and it names no tool
 * prefix, so it reads the same on every runtime (the rule
 * `context-tool-names.test.ts` enforces for `runtimes/shared/`).
 *
 * ## The drift test
 *
 * Every line lists the capability and tool ids it covers, by id prefix, and the
 * permission areas those ids belong to. `__tests__/dorkos-areas.test.ts` fails
 * when an agent-reachable id has no line, or when a line's areas drift from
 * its ids'. Add a capability, and the test asks for its line.
 *
 * @module services/runtimes/shared/awareness/dorkos-areas
 */
import type { PermissionAreaId } from '@dorkos/shared/permissions';
import { getPermissionArea } from '@dorkos/shared/permissions';

/** One area of DorkOS, as an agent is told about it. */
export interface DorkosAreaLine {
  /** The name the line starts with. */
  readonly name: string;
  /** What an agent can do there, in one short plain sentence. */
  readonly can: string;
  /**
   * The capability and direct-tool ids this line answers for, by prefix: an id
   * is covered when it equals an entry or starts with it.
   */
  readonly covers: readonly string[];
  /** The permission areas those ids belong to, in display order. */
  readonly areas: readonly PermissionAreaId[];
  /**
   * What decides it instead, for a line whose ids belong to no permission area,
   * so the line never reads as "always allowed" when something else gates it.
   */
  readonly gate?: string;
}

/** Every area, in the order an agent reads them. */
export const DORKOS_AREAS: readonly DorkosAreaLine[] = [
  {
    name: 'Chats',
    // Work claims ride here with no words of their own: a claim is a chat saying
    // "I have this", and the block has no room left under its token cap.
    can: 'spin off long work; message, read or stop chats; summarize yours.',
    // A chat's change review (diff.*), its run list (runs.*, DOR-5212), recording the
    // pull request it opened (work-graph.record-pr, DOR-5264) and the work graph's reads
    // of an agent's chats, a chat's tree and the work linked to either (DOR-4970), and
    // the app's chat reads and a person's stops (sessions.*: a chat's runtime, stored
    // settings, queue, where one that ran out could continue, and stopping it or one of
    // its tasks) ride here with no words of their own (DOR-4978).
    covers: [
      'chat.',
      // Sending to an agent directly (DOR-5319): `runs.*` below reads and stops its run.
      'agent.send',
      'session_start',
      'runtime-control.',
      'session.compact',
      'work-claims.',
      'diff.',
      'runs.',
      'work-graph.',
      'sessions.',
      'wakes.',
      // Finding what was said, in the rooms and work chats the caller may read (DOR-4978).
      'search.',
    ],
    areas: ['agents', 'messages', 'own_chat'],
  },
  {
    name: 'Rooms',
    can: 'post, react, read, search; open rooms, set members, merge files.',
    // Also the owner's space connections and what they do in a space (`space-connections.*` and
    // `spaces.*`, DOR-4978), person-only: no agent can call one.
    covers: ['rooms.', 'spaces.', 'space-connections.'],
    areas: ['rooms'],
  },
  {
    // One line for both canvas surfaces (DOR-3219 diet): the document table and
    // the browser tab are the same place to an agent.
    name: 'Canvas',
    can: 'open files, diffs, widgets and pages; drive DorkOS pages (not real sites).',
    covers: [
      'ui.control',
      'ui.state',
      'ui.read_canvas_document',
      'ui.patch_canvas_state',
      'ui.send_canvas_event',
      'ui.configure_doc_channel',
      'ui.approve_doc_route',
      'ui.revoke_doc_route',
      'ui.click',
      'ui.type',
      'ui.press',
      'ui.scroll',
      'ui.wait_for',
      'ui.read_page',
      'ui.screenshot',
      'ui.read_console',
      'ui.read_network',
      'ui.record_start',
      'ui.record_stop',
      // Whether a dev server listens on a port, before the canvas frames it, and whether the
      // framed page has DorkOS's scripts (DOR-4978).
      'workbench.check_port',
      'workbench.check_frame_scripts',
      // A document's reads (DOR-5595) ride here with no words of their own: the app's doors,
      // where an agent reads only its own documents, as through its own tools.
      'canvas.',
    ],
    areas: [],
    gate: 'always on',
  },
  {
    name: 'Agent browser',
    // Distinguish browser sign-ins without teaching named profiles (DOR-3219, DOR-4633).
    can: 'own signed-out Chrome; person shares: Browser (+). Stop sharing revokes. Other tools: own sign-ins; never send them to a terminal.',
    // `local-browser.`: the person's own controls (DOR-4978), closed to agents.
    covers: ['local_browser.', 'local-browser.', 'mcp.browser_preset'],
    areas: [],
    gate: 'a person shares it',
  },
  {
    name: 'Connected apps',
    can: 'use them, ask for one, give access up.',
    // `connectors.` also covers the owner's own account doors on `/api/connectors`
    // (`connectors.disconnect_impact`, `connectors.rename_connection`,
    // `connectors.remove_connection`, `connectors.get_sign_in`, `connectors.get_review`,
    // `connectors.get_agent_request_sign_in`, `connectors.stop_every_agent_share`,
    // `connectors.leave_agent_out`, `connectors.list_usage`, `connectors.let_agent_back_in`,
    // `connectors.answer_agent_request`, `connectors.start_agent_request_sign_in`, DOR-4978;
    // and the paged lists `connectors.list_every_agent_grants`, `connectors.list_agent_connections`,
    // `connectors.list_session_connections`, `connectors.list_reviews`,
    // `connectors.list_exclusions`, DOR-4982; and `connectors.list_connections`,
    // `connectors.get_connection`, `connectors.disconnect_connection`,
    // `connectors.pause_connection`, DOR-4978; `connectors.list_agent_allowances`,
    // `connectors.allow_agent_writes`, `connectors.stop_agent_allowance`, DOR-5645;
    // `connectors.list_agent_requests`, `connectors.get_agent_request`,
    // `connectors.preview_reconciliation`, `connectors.reverse_access_change`,
    // `connectors.list_app_actions`, DOR-4978; a connection's notifications
    // `connectors.list_event_definitions`, `connectors.list_event_subscriptions`,
    // `connectors.get_event_source`, `connectors.remove_event_subscription`,
    // `connectors.add_event_subscription`, DOR-5520), behind the account-decision bar, which refuse agents; let_agent_back_in, answer_agent_request,
    // start_agent_request_sign_in, allow_agent_writes and reverse_access_change also wait for the
    // owner to confirm it's them. A program's own reads by its API key refuse agents too:
    // `connectors.list_accessible_connections`, `connectors.list_accessible_operations`,
    // `connectors.list_accessible_subscriptions`, `connectors.list_agent_usage` and
    // `connectors.get_program_review`; `connectors.request_review` takes a program or the owner.
    // `connectors.list_catalog` is the app catalog.
    covers: ['connector.', 'connectors.'],
    areas: ['permissions'],
    gate: 'per-app grant',
  },
  {
    // MCP servers, packages and extensions share one permission area, so one line (DOR-3219 diet).
    name: 'Tools',
    // The block is at its size budget, so the mini app story (DOR-4854) is not repeated here:
    // `create_extension` and `get_extension_api` carry all of it (`mini-app-story.ts`).
    can: 'add or remove MCP servers, packages; build mini apps a person approves. Changes reach you next turn, no restart.',
    // `mcp.` also covers a person's doors for servers every agent gets
    // (`mcp.add_global_server`, `mcp.replace_global_server`, which wait on the
    // owner's "Confirm it's you", `mcp.remove_global_server` and the rest,
    // DOR-4978), which refuse agents.
    // `marketplace.` also covers the marketplace's reads on `/api/marketplace/*` (DOR-4978);
    // the dev links among them are a person's read. Its installs, updates, links and removals there
    // ask an agent as the same-named tools do.
    // `extensions.` covers a person's doors for mini apps on `/api/extensions` (restart,
    // remove, forget a yes, "Not now", DOR-4978), behind the person bar, which refuse agents,
    // and the mini app lists beside them, which any caller reads.
    covers: [
      'mcp.',
      'marketplace.',
      'extensions.',
      'create_extension',
      'reload_extensions',
      'test_extension',
      // The installed Shapes, applying one and forking one (DOR-4978), with no words of their own.
      'shapes.',
    ],
    areas: ['packages'],
    gate: 'adding or changing an MCP server asks, and only a person adds one for all agents',
  },
  {
    // Telegram and Slack, and reaching the person through them, on one line.
    name: 'Chat apps',
    can: "switch Telegram and Slack, pick each chat's agent, reach the person.",
    // The setup reads on `/api/relay` ride here too (DOR-4978): no MCP tool, reached through
    // `dorkos call`.
    covers: [
      // A prefix on purpose: it covers `relay.list_connections` and `relay.list_connection_kinds`.
      'relay.list_connection',
      'relay.get_connection',
      'relay.list_chat_routes',
      'relay.get_chat_route',
      // Removing a connection: a person's door behind "Confirm it's you"; an agent is refused.
      'relay.remove_connection',
      // Changing a chat route (A1 ruling R6): only a change that lets no more people outside
      // reach the agent; widening one is the person's, an agent's ask going on the owner's card.
      'relay.update_binding',
      'relay.widen_binding',
      // The claim feed's list, claim, Ignore, Block and Leave (DOR-4978), the same way; a claim
      // that starts looser than a new route's default is the person's.
      'relay.claim_chat',
      'relay.list_unclaimed_chats',
      'relay.ignore_unclaimed_chat',
      'relay.block_unclaimed_chat',
      'relay.leave_unclaimed_chat',
      // Relay's message doors (DOR-4978), the same way: the index, a message and its trace
      // (`relay.get_message` is a prefix on purpose), exchanges, mailboxes, dead letters and
      // counts. A connection's events and seen chats ride `relay.list_connection` above.
      'relay.list_messages',
      'relay.get_message',
      'relay.get_delivery_status',
      'relay.list_exchanges',
      'relay.list_mailboxes',
      'relay.add_mailbox',
      // One mailbox by its address, and testing a chat route (DOR-4978).
      'relay.read_mailbox',
      'relay.remove_mailbox',
      'relay.test_binding',
      'relay.list_dead_letters',
      'relay.group_dead_letters',
      // Clearing a group of dead letters: the owner's, behind the owner bar; an agent is refused.
      'relay.remove_dead_letters',
      'relay.get_bus_metrics',
      'relay.get_delivery_metrics',
      'relay.reload_connections',
      'relay.turn_off_connection',
      // Turning one back on (DOR-4978) is held behind "Confirm it's you"; agents use relay_enable_adapter.
      'relay.turn_on_connection',
      // Testing, adding and saving one, and the owner's confirm of its settings (DOR-4978).
      'relay.test_connection',
      'relay.add_connection',
      'relay.save_connection',
      'relay.confirm_connection_settings',
      'relay.unconfirm_connection_settings',
      'relay_list_adapters',
      'relay_enable_adapter',
      'relay_disable_adapter',
      'relay_reload_adapters',
      'binding_',
      'relay_notify_user',
      'relay_list_endpoints',
      'relay_get_trace',
      'relay_get_metrics',
    ],
    areas: ['messages', 'connections'],
  },
  {
    name: 'Tasks',
    can: 'create, change, delete schedules; read runs; end heartbeats.',
    // Also the team page's list of what cannot wake (`heartbeat.wakers_off`, DOR-4978), and the
    // owner's answer to the credits offer (`heartbeat.choose_triage_credits`), person-only, so no
    // agent can call it. And the app's task and run reads (`tasks.view_*`, DOR-4978), and a
    // person's Heartbeat page (`heartbeat.view_page`), person-only: agents use heartbeat_status.
    // And the owner's clearing of a HEARTBEAT.md's mark (`heartbeat.clear_file_mark`).
    covers: ['tasks_', 'tasks.', 'heartbeat.'],
    areas: ['tasks'],
  },
  {
    name: 'Agents',
    can: 'find, create, change, pause, resume agents and work queues.',
    covers: [
      // Also a person's own queue doors (`work-queue.view_queue` and the rest, DOR-4978).
      'work-queue.',
      'mesh_',
      // The registry's reads on `/api/mesh/*`, and a person's changes to it, person-only (DOR-4978).
      'mesh.',
      'create_agent',
      'get_agent',
      // Also a person's move of an old persona into SOUL.md (`agent.migrate_persona`,
      // person-only, DOR-4978), the agent a folder belongs to (`agent.current`), and who may
      // send to an agent. Each id by name: `agent.send` itself is a Chats act.
      'agent.pause',
      'agent.resume',
      'agent.list_paused',
      'agent.current',
      'agent.migrate_persona',
      'agent.get_send_policy',
      'agent.set_send_policy',
      'operator.update_agent',
      'operator.sidebar_',
      // The agent templates a person added ride here with no words of their own (DOR-4978).
      'templates.',
      // The computers this space's agents run on ride here with no words of their own (W5):
      // agents read them through `dorkos call`; only a person renames one.
      'space-computers.',
      // Where an agent runs and a person's move of it (W18), a prefix on purpose: it covers
      // `agents.placement`, which agents read the same way, and `agents.place`, person-only.
      'agents.place',
    ],
    areas: ['agents', 'safety'],
  },
  {
    name: 'Memory',
    can: 'save notes your other sessions read.',
    covers: ['memory.'],
    areas: [],
    gate: 'always on',
  },
  {
    name: 'Pages',
    can: 'publish web files as a private page; update or take down.',
    covers: ['page.'],
    areas: ['pages'],
  },
  {
    name: 'To-dos',
    can: "add, assign, read the team's, mark kept or dropped.",
    // Also the app's to-do reads and a person's to-do writes, "add a promise" among them
    // (DOR-4978): the writes are person-only, so no agent can call them.
    covers: ['todo_promises.', 'todos.'],
    areas: ['todos'],
  },
  {
    // What agents did and how this computer is doing, both read only, on one line.
    name: 'Activity',
    can: 'read activity, running chats, audit log, transcripts, health, Claude usage.',
    covers: [
      'audit.',
      'operator.activity_list',
      'operator.agents_recent_activity',
      'ping',
      'get_server_info',
      'get_session_count',
      'get_extension_api',
      'list_extensions',
      'get_extension_errors',
      'accounts_',
      // Who used a Claude account's window (DOR-3590) is Claude usage too, by its capability id.
      'runtimes.read_account_usage_breakdown',
      // Opening a /r/ link is a read that names nothing new, so it rides here with no words of its
      // own (DOR-5046): the block has no room left under its token cap.
      'link.resolve',
      // Folder, workspace and file reads ride here with no words of their own (DOR-4978).
      // The file browser's writes and making a folder are person-only, so no agent can call one.
      'directory.',
      'workspaces.',
      'files.',
      // The docs in a folder (the Docs experiment's index and lookup, DOR-4978) ride here too.
      'documents.',
      // A project's agent-file sharing (`harness.status`, DOR-4978) rides here too; its two
      // writes are a person's only.
      'harness.',
      // This computer's own reads (diagnostics, runtime needs, memory backend, shell check,
      // keep-awake, a folder's git status) ride here with no words of their own (DOR-4978).
      'debug.',
      'system.',
      // Restarting the server (DOR-4978) rides here too.
      'admin.',
      'keep-awake.',
      'git.',
      // Where network access and remote access stand, and the Inbox an agent reads as empty
      // (DOR-4978). Marking it read and the push devices refuse every agent. Closing managed
      // access and turning off the own tunnel follow a key's level; people and agents may (DOR-574).
      'lan-access.',
      'remote-access.',
      'tunnel.',
      'notifications.',
      'push.',
      // The runtime menus, the project list and the team roster (DOR-4978)
      // ride here with no words of their own: no MCP tool, reached through `dorkos call`.
      'capabilities.get',
      'models.',
      'commands.',
      'subagents.',
      'projects.',
      'team.',
    ],
    areas: [],
    gate: 'read only',
  },
  {
    name: 'Settings',
    // Taking back a request you made rides beside asking for more, with no words
    // of its own: the block has no room left under its token cap (DOR-4586).
    can: 'change settings, see permissions, ask for more.',
    covers: [
      'approvals.withdraw',
      // The approvals waiting on a person (DOR-4978) ride here with no words of their own.
      'approvals.list_pending',
      // The full list behind a waiting card (DOR-4978) rides here too, with no words of its own:
      // no MCP tool.
      'approvals.get_full_detail',
      'approvals.list_declined_hooks',
      // A person's own answers (DOR-5542): agents are refused, and there is no MCP tool.
      'approvals.answer_approval',
      'approvals.dismiss_suggestion',
      'approvals.ask_again',
      'operator.config_',
      // How many agent chats run at once (DOR-3441 follow-up) is a setting with its own action.
      'runtimes.set_max_agent_chats',
      'operator.check_update',
      // One agent's permissions and level (`permissions.view_agent*`, DOR-4978), any agent's,
      // and the permission history, a page at a time (`permissions.view_history`, DOR-4982).
      'permissions.',
      // Also a person's own views of what agents are told (`instructions.view_*`, DOR-4978).
      'instructions.',
      // The owner's sign-in checks (DOR-4978): the owner only, so no agent can call it.
      'owner-factors.',
      'capabilities.list',
      'operator.feedback_draft',
      // This install's own feedback reports (DOR-4978) ride beside the draft with no words of their
      // own; an agent is refused sending one.
      'feedback.',
      // The app's crash reports (DOR-4978) ride here with no words of their own.
      'errors.report',
      // Opening and closing a terminal (DOR-4978) ride here with no words of their own: an agent
      // already has a shell.
      'terminal.',
      // The person's profile writes and read cursors (DOR-4978) ride here with no words of their
      // own: each refuses every agent.
      'profile.',
      'read-cursors.',
      // The app's runtime setup reads (DOR-4978) ride here with no words of their own: each is
      // person-only, so no agent can call one.
      'runtimes.account_usage',
      'runtimes.found_accounts',
      'runtimes.account_eligibility',
      // Keeping credits out of a chat's project (DOR-4978): person-only, and it only narrows.
      'runtimes.keep_credits_out_of_project',
      'runtimes.key_status',
      'runtimes.opencode_key_setup',
      'runtimes.doe_model_setup',
      // The setup screens' own work and the page a sign-in ends on (DOR-4978) ride here with no
      // words of their own: a person's, or only a browser at this computer's.
      'runtimes.list_doe_credits_models',
      'runtimes.find_ollama',
      'runtimes.list_ollama_models',
      'runtimes.start_login',
      'runtimes.set_doe_inference',
      'runtimes.save_doe_key',
      'runtimes.save_key',
      'runtimes.save_openrouter_key',
      'runtimes.save_provider_key',
      'runtimes.check_key',
      'runtimes.check_provider_key',
      'runtimes.check_account_usage',
      'runtimes.dismiss_found_folder',
      'sign-in-landings.',
      // The person's Claude sign-in list (DOR-4978) rides here too: the account owner only.
      'runtimes.claude_signins',
      'runtimes.add_never_use_organization',
      'runtimes.remove_never_use_organization',
      'runtimes.add_never_use_folder',
      'runtimes.remove_never_use_folder',
      'runtimes.confirm_signin',
      // Which Claude accounts work in which projects (DOR-4978): person-only, and a widening waits
      // for "Confirm it's you".
      'runtimes.set_project_accounts',
      'runtimes.set_account_only_projects',
      'runtimes.set_account_no_auto_move',
      'runtimes.set_account_agents_may_pick',
      // An OpenRouter sign-in's status (DOR-4978) rides here too, with no words of its own. It is
      // not person-only: any caller at this computer without a program key may read it.
      'runtimes.openrouter_sign_in_status',
      // Chat from the web (`session-relay.*`, DOR-4978) rides here with no words of its own:
      // an agent reads only its status; the rest is person-only.
      'session-relay.',
      // A person's own API keys (`program.*`, DOR-5313) ride here with no words of their own:
      // each is person-only, so no agent can call one.
      'program.',
      // The first run's pick and DorkBot's welcome (DOR-4978) ride here too: the owner only.
      'onboarding.',
      // The agent computer's reads (`computers.*`, DOR-4978) ride here too: the account owner only.
      'computers.',
      // Where usage data goes (`telemetry.*`, DOR-5000) rides here with no words of its own:
      // each door is person-only, so no agent can call one.
      'telemetry.',
      // The DorkOS Publish key (`publishing.*`, publish-and-share §13) rides here with no words
      // of its own: each door is person-only, so no agent can call one.
      'publishing.',
      // The DorkOS account's reads (link, plan, usage, offers, DOR-4978) ride here with no
      // words of their own: no MCP tool, reached through `dorkos call`.
      'cloud.',
      // The default agent (DOR-4978) rides here too, with no words of its own: no MCP tool,
      // reached through `dorkos call`.
      'config.set_default_agent',
      // The settings write (DOR-4978): the app's own door; agents use `config_patch`.
      'config.update',
      // The settings read the app starts from (DOR-4978); agents use `config_get`.
      'config.get',
      // Settings → Backups' list, Remove and Move (DOR-4978): person-only, no MCP tool.
      'config.list_backups',
      'config.remove_backup',
      'config.move_backup',
    ],
    areas: ['settings', 'permissions'],
  },
];

/** Whether a capability or tool id falls under one of a line's prefixes. */
export function areaLineCovers(line: DorkosAreaLine, id: string): boolean {
  return line.covers.some((prefix) => id === prefix || id.startsWith(prefix));
}

/** One area line: its name, what it does, and the permission areas that govern it. */
function renderLine(line: DorkosAreaLine): string {
  const labels = line.areas.map((id) => getPermissionArea(id)?.label ?? id);
  return `- ${line.name}: ${line.can}${labels.length > 0 ? ` [${labels.join('; ')}]` : ''}`;
}

/**
 * Every other gate, once each, with the lines it governs (DOR-3219 diet). A
 * gate repeated in a bracket on every line it touched cost a third of the block.
 */
function gatesLine(): string {
  const byGate = new Map<string, string[]>();
  for (const line of DORKOS_AREAS) {
    if (line.gate) byGate.set(line.gate, [...(byGate.get(line.gate) ?? []), line.name]);
  }
  const groups = [...byGate].map(([gate, names]) => `${gate} (${names.join(', ')})`);
  return `Gates: ${groups.join('; ')}.`;
}

/**
 * The `<dorkos_areas>` block: every area line, what governs each, and the rule
 * that sends an agent to the catalog before it says DorkOS can't do something.
 *
 * Static, so it stays in each runtime's cached prefix.
 */
export function buildDorkosAreasBlock(): string {
  return `<dorkos_areas>
What exists, not what you may do now. [Brackets] name the permission; the tool whose
name ends in \`list_my_permissions\` has your levels.
${DORKOS_AREAS.map(renderLine).join('\n')}
${gatesLine()}
Before you say DorkOS can't do something, search the tool whose name ends in \`list_capabilities\`.
</dorkos_areas>`;
}

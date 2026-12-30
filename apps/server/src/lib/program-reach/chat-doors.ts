/**
 * Every door that takes a chat id or carries a chat's content, and its answer
 * for a key with `own` reach and for a peer (spec `send-to-an-agent` §8.7,
 * DOR-5325).
 *
 * There are two answers and no third: **seat**, only chats whose seat holds the caller's key,
 * every other chat answering exactly as one that does not exist; or **person**, the person's only,
 * answered as for any caller that is not the person (`403 person_only`, or as a chat that does not
 * exist where the door takes a chat id). A key with `all` reach keeps today's answer on every
 * door. The census (`__tests__/chat-doors-census.test.ts`) lists every route
 * and capability that looks like a chat door and fails on one this table
 * does not answer, so a new door is closed until someone states its answer.
 *
 * A door is written as the route census writes a route (`METHOD /path`, `ALL`
 * for any method). The segment `:chat` is a chat id (a UUID); any other
 * `:name` is one path segment; a trailing `/*` is the path itself and
 * everything below it.
 *
 * @module lib/program-reach/chat-doors
 */

import { isExtensionCapabilityId } from '@dorkos/shared/capabilities';

/** A door's answer for a seat-bound caller. */
type ChatDoorAnswer = 'seat' | 'person';

/** One door and its answer. */
export interface ChatDoor {
  /** `METHOD /path`, as the route census writes it. */
  readonly door: string;
  /** Seat check, or the person's only. */
  readonly answer: ChatDoorAnswer;
  /** For a person-only door that takes a chat id: answer as a chat that does not exist. */
  readonly asMissingChat?: true;
}

/**
 * `POST /api/sessions/:id/messages` with `create: true`: the person's only. A
 * key with `own` reach never opens a chat by a name it chose; it sends with
 * `agent.send`, which seats the chat it opens.
 */
export const NEW_CHAT_DOOR: ChatDoor = {
  door: 'POST /api/sessions/:chat/messages',
  answer: 'person',
  asMissingChat: true,
};

/** The input field that, when `true`, opens a chat by the name the caller chose ({@link NEW_CHAT_DOOR}). */
const NEW_CHAT_FIELD = 'create';

/**
 * Whether a message opens a new chat by a name its caller chose, read from the body on the REST path
 * and from the input by id.
 *
 * @param message - The body or the input, whatever its shape.
 */
export function opensNamedChat(message: unknown): boolean {
  if (typeof message !== 'object' || message === null) return false;
  return (message as Record<string, unknown>)[NEW_CHAT_FIELD] === true;
}

/**
 * The person-only doors, asked first so a static `/api/sessions` path never reads as a chat id.
 *
 * @internal Exported for testing.
 */
export const PERSON_DOORS: readonly ChatDoor[] = [
  // §8.7's table.
  { door: 'GET /api/events', answer: 'person' },
  { door: 'ALL /api/connectors/sessions/:sessionId/*', answer: 'person', asMissingChat: true },
  { door: 'GET /api/direct-chats/by-session/:sessionId', answer: 'person', asMissingChat: true },
  { door: 'GET /api/approvals/pending', answer: 'person' },
  { door: 'GET /api/approvals/declined-hooks', answer: 'person' },
  { door: 'ALL /api/approvals/:id/*', answer: 'person' },
  { door: 'GET /api/debug/sessions/:sessionId', answer: 'person', asMissingChat: true },
  // Lists and views of chats the table's rule closes too: none is seat-checked.
  { door: 'GET /api/sessions/recent', answer: 'person' },
  { door: 'GET /api/sessions/running', answer: 'person' },
  { door: 'GET /api/sessions/pending-interactions', answer: 'person' },
  { door: 'GET /api/sessions/daily-counts', answer: 'person' },
  { door: 'GET /api/agents/:agentId/chats', answer: 'person' },
  { door: 'GET /api/chat-messages/:messageId', answer: 'person' },
  { door: 'GET /api/work-items/chats', answer: 'person' },
  { door: 'POST /api/direct-chats', answer: 'person' },
  { door: 'POST /api/computers/sessions', answer: 'person' },
  { door: 'ALL /api/session-locations/*', answer: 'person' },
  { door: 'ALL /api/hub/computers/:computerId/sessions/:sessionId/*', answer: 'person' },
  { door: 'GET /api/hub/computers/:computerId/agents/:agentId/chats', answer: 'person' },
  { door: 'GET /api/feedback/room-transcript', answer: 'person' },
  // Excerpts from every chat, none seat-checked.
  { door: 'GET /api/search', answer: 'person' },
  // Rooms (direct messages among them) and the relay bus: a key's own chats live in neither.
  { door: 'ALL /api/rooms', answer: 'person' },
  { door: 'ALL /api/rooms/*', answer: 'person' },
  { door: 'ALL /api/relay/*', answer: 'person' },
  { door: 'ALL /api/communities/:ref/rooms', answer: 'person' },
  { door: 'ALL /api/communities/:ref/rooms/*', answer: 'person' },
  { door: 'ALL /api/extensions/:id/rooms', answer: 'person' },
  { door: 'ALL /api/extensions/:id/rooms/*', answer: 'person' },
  { door: 'GET /api/team/:memberId/rooms', answer: 'person' },
  // The person's Inbox of mini app decisions, a mini app's saved data, and what an agent is told.
  { door: 'ALL /api/extension-decisions', answer: 'person' },
  { door: 'ALL /api/extension-decisions/*', answer: 'person' },
  { door: 'ALL /api/extensions/:id/data', answer: 'person' },
  { door: 'ALL /api/extensions/:id/prefs', answer: 'person' },
  { door: 'ALL /api/agent-instructions', answer: 'person' },
  { door: 'ALL /api/agents/:id/instructions', answer: 'person' },
  { door: 'PATCH /api/agents/current', answer: 'person' },
  { door: 'PATCH /api/mesh/agents/:id', answer: 'person' },
  // A mini app's own routes, and the rooms the person picked for it.
  { door: 'ALL /api/ext/*', answer: 'person' },
  { door: 'ALL /api/extensions/:id/room-access', answer: 'person' },
  // What the person set in a mini app, read or written.
  { door: 'ALL /api/extensions/:id/settings/*', answer: 'person' },
  { door: 'ALL /api/extensions/:id/project-settings', answer: 'person' },
  { door: 'ALL /api/extensions/:id/secrets/*', answer: 'person' },
  // A report the person sends, which may carry a chat.
  { door: 'POST /api/feedback', answer: 'person' },
  // An action held for the person to stop.
  { door: 'DELETE /api/connectors/holds/:holdId', answer: 'person' },
  // Running this computer's server, and installing programs on it.
  { door: 'ALL /api/admin/*', answer: 'person' },
  { door: 'POST /api/runtimes/:type/provision', answer: 'person' },
  { door: 'POST /api/runtimes/opencode/ollama/*', answer: 'person' },
  // Traces of every chat, and the history of what was allowed in them.
  { door: 'ALL /api/debug/*', answer: 'person' },
  { door: 'ALL /api/permissions/history', answer: 'person' },
  { door: 'ALL /api/permissions/history/*', answer: 'person' },
  // An agent's browser and the canvases of chats and rooms.
  { door: 'ALL /api/local-browser/*', answer: 'person' },
  { door: 'ALL /api/browser-viewers', answer: 'person' },
  { door: 'ALL /api/browser-viewers/*', answer: 'person' },
  { door: 'ALL /api/canvas/docs/*', answer: 'person' },
  // Schedules, and direct messages in a community.
  { door: 'ALL /api/tasks', answer: 'person' },
  { door: 'ALL /api/tasks/*', answer: 'person' },
  { door: 'ALL /api/communities/:ref/dms', answer: 'person' },
  { door: 'ALL /api/communities/:ref/dms/*', answer: 'person' },
  // This computer's files, folders and shells: whole trees, so a new path under one is answered.
  { door: 'ALL /api/files', answer: 'person' },
  { door: 'ALL /api/files/*', answer: 'person' },
  { door: 'ALL /api/uploads', answer: 'person' },
  { door: 'ALL /api/uploads/*', answer: 'person' },
  { door: 'ALL /api/diff/*', answer: 'person' },
  { door: 'ALL /api/git/*', answer: 'person' },
  { door: 'ALL /api/directory', answer: 'person' },
  { door: 'ALL /api/directory/*', answer: 'person' },
  { door: 'POST /api/agents/lookups', answer: 'person' },
  { door: 'ALL /api/discovery/*', answer: 'person' },
  { door: 'POST /api/harness/syncs', answer: 'person' },
  { door: 'POST /api/harness/adopt', answer: 'person' },
  { door: 'ALL /api/projects', answer: 'person' },
  { door: 'ALL /api/projects/*', answer: 'person' },
  { door: 'ALL /api/workspaces', answer: 'person' },
  { door: 'ALL /api/workspaces/*', answer: 'person' },
  { door: 'ALL /api/workbench/*', answer: 'person' },
  { door: 'ALL /api/terminal', answer: 'person' },
  { door: 'ALL /api/terminal/*', answer: 'person' },
];

/**
 * Doors whose route checks the caller's seats itself, asked before the person
 * doors: `POST /api/relay/messages` reads its chat from the subject
 * (`routes/relay-chat-place.ts`).
 */
const ROUTE_SEAT_DOORS: readonly ChatDoor[] = [
  { door: 'POST /api/relay/messages', answer: 'seat' },
];

/**
 * The seat-checked doors.
 *
 * @internal Exported for testing.
 */
export const SEAT_DOORS: readonly ChatDoor[] = [
  // Every route under a chat id, whichever router serves it: the session
  // routes, the capability routes (`runs.chat_runs` and the rest) and the SSE stream.
  { door: 'ALL /api/sessions/:chat/*', answer: 'seat' },
  // The list itself filters to the caller's seated chats (`sessions.list`).
  { door: 'GET /api/sessions', answer: 'seat' },
];

/**
 * Every WebSocket upgrade, by its route's name. An upgrade runs no chain, so
 * the reach gate never sees one: a `seat` or `person` route asks `seatScopeOf`
 * in its own `authorize`. `not-a-key` is a route that takes no key: it is
 * authorized by an unguessable id or a computer's own credential.
 *
 * @internal Exported for testing.
 */
export const UPGRADE_DOORS: Readonly<Record<string, ChatDoorAnswer | 'not-a-key'>> = {
  'session-events': 'seat',
  'global-events': 'person',
  'room-events': 'person',
  // Its id comes only from `POST /api/terminal`, which is the person's.
  terminal: 'not-a-key',
  'hub-relay-computer': 'not-a-key',
  'mac-home-paths-elsewhere': 'not-a-key',
};

/**
 * How a seat-bound caller meets one chat capability: the chat it names, by the
 * input field that names it, must be seated under the caller (`ifNamed`: only
 * when the call names one, for a capability that also works on no chat); or
 * it is the person's only.
 */
export type ChatCapabilityAnswer =
  | {
      readonly seat: string;
      readonly ifNamed?: true;
      /** The call may also open a chat by a name its caller chose: then it is the person's ({@link opensNamedChat}). */
      readonly mayOpenChat?: true;
      /** The capability's own answer for a chat that does not exist, when it is not the default's. */
      readonly missing?: { readonly error: string; readonly code: string };
    }
  | 'person';

/** Reads one chat, named by its `id` input, as its route under `/api/sessions/:chat` does. */
const SEAT_BY_ID = { seat: 'id' } as const;

/** Reads one chat, named by its `sessionId` input. */
const SEAT_BY_SESSION = { seat: 'sessionId' } as const;

/** Reads one chat when its `sessionId` input names one, and none otherwise. */
const SEAT_IF_NAMED = { seat: 'sessionId', ifNamed: true } as const;

/**
 * The capabilities that take a chat id or carry a chat's content, by id, and
 * how a seat-bound caller meets each, on every door that runs it: its own REST
 * path, `POST /api/capabilities/:id/invoke` and the outside MCP server.
 * Enforced inside the registry's gate, by the caller's `SeatScope.refusal` (`program-reach.ts`).
 *
 * @internal Exported for testing.
 */
export const CHAT_CAPABILITIES: Readonly<Record<string, ChatCapabilityAnswer>> = {
  // One chat, as its route under `/api/sessions/:chat` answers.
  'audit.transcript_read': {
    seat: 'sessionId',
    missing: { error: 'No session with that id could be read.', code: 'NOT_FOUND' },
  },
  'sessions.get': SEAT_BY_ID,
  'sessions.get_limit_history': SEAT_BY_ID,
  'sessions.get_runtime_type': SEAT_BY_ID,
  'sessions.get_settings': SEAT_BY_ID,
  'sessions.read_app_resource': SEAT_BY_ID,
  'sessions.report_stream_health': SEAT_BY_ID,
  'sessions.mark_opened': SEAT_BY_ID,
  'sessions.update': SEAT_BY_ID,
  'sessions.fork': SEAT_BY_ID,
  'sessions.reload_plugins': SEAT_BY_ID,
  'sessions.switch_now': SEAT_BY_ID,
  'sessions.hand_in_page_captures': SEAT_BY_ID,
  'sessions.hand_in_browser_result': SEAT_BY_ID,
  'sessions.runtime_move_targets': SEAT_BY_ID,
  'sessions.stop_task': SEAT_BY_ID,
  'chat.stop_background_work': SEAT_BY_ID,
  'sessions.interrupt': SEAT_BY_ID,
  'sessions.queue': SEAT_BY_ID,
  'sessions.update_queued_message': SEAT_BY_ID,
  'sessions.remove_queued_message': SEAT_BY_ID,
  'sessions.send_message': { seat: 'id', mayOpenChat: true },
  'sessions.send_queued_message': SEAT_BY_ID,
  'sessions.run_command_intent': SEAT_BY_ID,
  'sessions.send_widget_action': SEAT_BY_ID,
  'sessions.answer_ask': SEAT_BY_ID,
  'sessions.links': SEAT_BY_ID,
  'sessions.continue_on_runtime': SEAT_BY_ID,
  'sessions.get_continue_options': SEAT_BY_SESSION,
  'sessions.continue': SEAT_BY_SESSION,
  'sessions.wait_for_reset': SEAT_BY_SESSION,
  'sessions.cancel_continue': SEAT_BY_SESSION,
  'sessions.list_canvas': SEAT_BY_SESSION,
  'sessions.read_canvas_document': SEAT_BY_SESSION,
  'sessions.open_canvas_document': SEAT_BY_SESSION,
  'sessions.update_canvas_document': SEAT_BY_SESSION,
  'sessions.close_canvas_document': SEAT_BY_SESSION,
  'sessions.set_canvas_editing': SEAT_BY_SESSION,
  'sessions.get_chat_activity': SEAT_BY_ID,
  'runs.chat_runs': SEAT_BY_ID,
  // A runtime's answer, narrowed to a chat when one is named.
  'models.get': SEAT_IF_NAMED,
  'subagents.list': SEAT_IF_NAMED,
  'commands.list': SEAT_IF_NAMED,
  // A chat's tree and its work reach the chats around it, seated or not.
  'work-graph.chat_tree': 'person',
  'work-graph.chat_work': 'person',
  'work-graph.agent_work': 'person',
  // Lists and views of chats, none seat-checked: the person's only, as on their REST paths.
  'audit.running_chats': 'person',
  'sessions.list_recent': 'person',
  'sessions.list_pending_interactions': 'person',
  'work-graph.agent_chats': 'person',
  'work-graph.work_item_chats': 'person',
  'wakes.list': 'person',
  'wakes.cancel': 'person',
  'keep-awake.status': 'person',
  'permissions.view_history': 'person',
  'permissions.undo_change': 'person',
  // A chat's connections, and the asks agents raise from their chats.
  'connectors.list_session_connections': 'person',
  'connectors.set_chat_connection': 'person',
  'connectors.list_agent_requests': 'person',
  'connectors.get_agent_request': 'person',
  'connectors.answer_agent_request': 'person',
  'connectors.get_connection': 'person',
  'connectors.pull_request_states': 'person',
  // Starts a chat by a lease outside `agent.send`, which a key's seats never hold.
  'runtime-control.prepare': 'person',
  // Views across chats and rooms, in domains that are otherwise no chat door.
  'operator.activity_list': 'person',
  'operator.agents_recent_activity': 'person',
  'operator.count_agent_chats': 'person',
  'sessions.list_daily_counts': 'person',
  'team.member_rooms': 'person',
  'cloud.check_move_room': 'person',
  'cloud.get_move': 'person',
  // What the person set in a mini app, as its routes are.
  'extensions.list_settings': 'person',
  'extensions.get_project_settings': 'person',
  'extensions.list_secrets': 'person',
  // A mini app's open decisions are the person's Inbox, with the chat each came from.
  'extensions.list_decisions': 'person',
  // A report the person sends, which may carry a chat.
  'feedback.create': 'person',
  'extensions.list_inbox_decisions': 'person',
  // What a mini app saved, and the folders a person starts chats in, as on their paths.
  'extensions.get_data': 'person',
  'extensions.get_prefs': 'person',
  // Writing them, and a mini app's secrets, settings and video links, as on their paths.
  'extensions.save_data': 'person',
  'extensions.save_prefs': 'person',
  'extensions.create_media_ticket': 'person',
  'extensions.set_secret': 'person',
  'extensions.remove_secret': 'person',
  'extensions.set_setting': 'person',
  'extensions.reset_setting': 'person',
  // Its calls for the person in their own window: forwards, and room threads.
  'extensions.forward': 'person',
  'extensions.allow_forward': 'person',
  'extensions.drop_forward': 'person',
  'extensions.list_forward_stamps': 'person',
  'extensions.list_forward_replies': 'person',
  'extensions.get_forward_agents': 'person',
  'extensions.set_forward_agents': 'person',
  'extensions.list_rooms': 'person',
  'extensions.get_room_thread': 'person',
  'extensions.get_room_unread': 'person',
  'extensions.reply_in_room': 'person',
  'extensions.mark_room_read': 'person',
  'extensions.get_room_access': 'person',
  'sessions.save_location': 'person',
  'sessions.read_location': 'person',
  'sessions.create_location_chat': 'person',
  'sessions.create_agent_chat': 'person',
  // What an agent is told every turn: its files and its persona.
  'agent.current': 'person',
  'agent.migrate_persona': 'person',
  'operator.update_agent': 'person',
  'mesh.update_agent': 'person',
  'operator.get_agent': 'person',
  'operator.update_agent_boundaries': 'person',
  'operator.update_agent_config': 'person',
  'operator.update_agent_execution': 'person',
  'permissions.view_outside_text': 'person',
  'permissions.view_agent_outside_text': 'person',
  'work-graph.record-pr': 'person',
};

/** Why files and folders are the person's. */
const ON_DISK = 'files and folders on this computer';

/**
 * Whole domains a seat-bound caller meets as the person's only, each with why: they read or act on
 * chats, rooms, what was said in them or this computer's files, and none is seat-checked. A row
 * of {@link CHAT_CAPABILITIES} or {@link PROGRAM_CAPABILITIES} wins.
 *
 * @internal Exported for testing.
 */
export const PERSON_DOMAINS: Readonly<Record<string, string>> = {
  rooms: 'rooms, their direct messages, canvases and files',
  'space-connections': 'the owner’s spaces and the rooms they last had open',
  spaces: 'rooms, the owner’s agents, direct messages, own conduct and decisions in a space',
  relay: 'the relay bus, its mailboxes, dead letters and chat platforms',
  canvas: 'documents and events of chats and rooms',
  ui: 'the person’s own window and its canvases',
  chat: 'a chat’s own tools, for the chat that calls them',
  todos: 'to-dos, each tied to the chat that works it',
  todo_promises: 'promises made in chats',
  tasks: 'schedules and their runs’ output',
  notifications: 'the person’s Inbox',
  'read-cursors': 'how far the person read each chat',
  session: 'the calling chat’s own tools',
  heartbeat: 'an agent’s beats and the chats they run',
  'work-queue': 'queued work and the chats it names',
  'work-claims': 'claims made from chats',
  memory: 'an agent’s memory, read in its chats',
  local_browser: 'the agent browser of a chat',
  debug: 'traces of every chat',
  documents: 'documents shared in chats and rooms',
  runs: 'runs of every chat',
  search: 'excerpts from every chat and room',
  approvals: 'asks raised in chats',
  files: ON_DISK,
  diff: ON_DISK,
  git: ON_DISK,
  directory: ON_DISK,
  projects: ON_DISK,
  workspaces: ON_DISK,
  workbench: ON_DISK,
  terminal: 'a shell on this computer',
  admin: 'running this computer’s server',
};

/** Why a domain is no chat door. */
const SETUP = 'setup and settings, with no chat ids or content';
const DIRECTORY = 'agents and their homes, with no chat ids or content';

/**
 * Whole domains that are no chat door for a seat-bound caller, each with why.
 * A row of {@link CHAT_CAPABILITIES} wins over the domain.
 *
 * @internal Exported for testing.
 */
export const NOT_CHAT_DOMAINS: Readonly<Record<string, string>> = {
  marketplace: SETUP,
  mcp: SETUP,
  extensions: SETUP,
  capabilities: 'the catalog of what a caller may call',
  connector: SETUP,
  connectors:
    'connections and their actions; chat-scoped ones are rows, owner doors bar a key, and a program’s own reads name no chat',
  cloud: 'the account’s cloud plan, seats and communities',
  page: 'published pages',
  permissions: SETUP,
  profile: 'the person’s profile, behind its own bar',
  push: SETUP,
  team: DIRECTORY,
  templates: SETUP,
  shapes: SETUP,
  system: 'this computer’s status',
  harness: SETUP,
  instructions: SETUP,
  'lan-access': SETUP,
  'remote-access': SETUP,
  tunnel: SETUP,
  'runtime-control': 'a start lease’s own calls, by its secret',
  runtimes: 'runtime sign-ins and account usage',
  'sign-in-landings': 'the page a sign-in to a service ends on',
  'space-computers': DIRECTORY,
  'session-relay': SETUP,
  errors: 'a crash report',
  config: SETUP,
  audit: 'the audit trail, read as the caller’s reader',
  agents: DIRECTORY,
  agent: 'pausing and naming agents, with no chat ids or content',
  mesh: DIRECTORY,
  operator: DIRECTORY,
  feedback: 'the person’s own feedback',
};

/**
 * How a seat-bound caller meets a capability: its row, else open when it is a
 * program's own door, else the person's for a mini app's tool, else its
 * domain's person answer, else `undefined` (no chat door).
 *
 * @param capabilityId - The capability.
 */
export function chatCapabilityAnswer(capabilityId: string): ChatCapabilityAnswer | undefined {
  const row = CHAT_CAPABILITIES[capabilityId];
  if (row !== undefined) return row;
  if (PROGRAM_CAPABILITIES[capabilityId] !== undefined) return undefined;
  // A mini app's tools do what its routes do (`ALL /api/ext/*`).
  if (isExtensionCapabilityId(capabilityId)) return 'person';
  const domain = capabilityId.split('.')[0]!;
  return PERSON_DOMAINS[domain] === undefined ? undefined : 'person';
}

/**
 * The outside MCP server's resources that list or read chats, with their
 * answers for a seat-bound caller, enforced where they are registered
 * (`services/core/mcp-resources/session-resources.ts`).
 *
 * @internal Exported for testing.
 */
export const MCP_CHAT_RESOURCES: Readonly<Record<string, 'seat'>> = {
  'dorkos://sessions': 'seat',
  'dorkos://sessions/{id}': 'seat',
};

/** Why a capability that reads chats through the caller's reader needs no row. */
const READS_AS_ITS_READER =
  'reads chats as its reader, which shows a seat-bound caller its seats only';

/** Why a lease's own calls need no row. */
const LEASE_HOLDER = 'answers only the holder of the start lease, by its secret';

/**
 * Capabilities that name a chat or return chat ids but need no row above,
 * each with why. The census reads these as answered.
 *
 * @internal Exported for testing.
 */
export const NOT_CHAT_CAPABILITIES: Readonly<Record<string, string>> = {
  'audit.query': READS_AS_ITS_READER,
  'audit.get': READS_AS_ITS_READER,
  'audit.account_timeline': READS_AS_ITS_READER,
  'link.resolve': READS_AS_ITS_READER,
  'sessions.list': READS_AS_ITS_READER,
  'runtimes.read_account_usage_breakdown': READS_AS_ITS_READER,
  'runtime-control.release': LEASE_HOLDER,
  'runtime-control.cancel': LEASE_HOLDER,
  'runtime-control.status': LEASE_HOLDER,
};

/** How a door made for programs holds its caller to that program's own things. */
interface ProgramCapability {
  /**
   * `program-bar`: the `program` caller bar admits only a verified key, and
   * the handler answers for that key alone. `handler`: other callers use the
   * door too, so the handler itself checks which caller it answers.
   */
  readonly heldBy: 'program-bar' | 'handler';
  /** What the door reaches. */
  readonly why: string;
}

/** A program's claims on work (DOR-5463); the rest of `work-claims` is a chat's own. */
const OWN_CLAIMS: ProgramCapability = {
  heldBy: 'program-bar',
  why: 'a program’s own claims on work, with no chat id or content',
};

/**
 * The doors made for programs, which a seat-bound key keeps whatever its
 * domain answers. The census pins both kinds by name, and holds each
 * `program-bar` row to its bar.
 *
 * @internal Exported for testing.
 */
export const PROGRAM_CAPABILITIES: Readonly<Record<string, ProgramCapability>> = {
  'work-claims.create_program_claim': OWN_CLAIMS,
  'work-claims.delete_program_claim': OWN_CLAIMS,
  'work-claims.list_program_claims': OWN_CLAIMS,
  // A direct send and its run (§4.5, §9.5). A send picks its chat by the caller's own seat, and
  // a run is answered only to the caller key that started it (`services/runs/sends/run-reader.ts`).
  'agent.send': {
    heldBy: 'handler',
    why: 'names an agent, never a chat; the seat rule picks the caller’s own',
  },
  'runs.get': { heldBy: 'handler', why: 'answers a run only to the caller that started it' },
  'runs.halt': { heldBy: 'handler', why: 'stops a run only for the caller that started it' },
};

/**
 * Routes whose path says "session" or "chat" but which are no chat door, each
 * with why, written as doors are. The census reads these as answered; nothing
 * enforces them.
 *
 * @internal Exported for testing.
 */
export const NOT_CHAT_DOORS: Readonly<Record<string, string>> = {
  'ALL /api/session-relay/*': 'the link to your own DorkOS on the web, not a chat',
  'ALL /api/person-session/*': 'the person signing in',
  'POST /api/person-session': 'the person signing in',
  'GET /api/devices/sessions': 'sign-in sessions of devices',
  'DELETE /api/devices/sessions': 'sign-in sessions of devices',
  'DELETE /api/devices/sessions/:id': 'sign-in sessions of devices',
  'PUT /api/devices/sessions/:id/runs-agents': 'whether a device runs agents',
  'POST /api/messages': 'names an agent, never a chat; `agent.send` answers for it',
  'GET /api/extensions/pending-approvals': 'extension installs waiting for a yes',
  'GET /api/extensions/stale-approvals': 'extension installs waiting for a yes',
  'POST /api/test/fake-inference/v1/chat/completions': 'a test stand-in for a model',
  'ALL /relay/computer': 'the link to your own DorkOS on the web, not a chat',
  'ALL /relay/link': 'the link to your own DorkOS on the web, not a chat',
  'GET /relay-passkey': 'the passkey page of that link',
  'GET /relay-passkey.js': 'the passkey page of that link',
  'POST /api/hub/relay-challenges': 'the hub signing that link in',
  'POST /api/hub/relay-secrets': 'the hub signing that link in',
};

/** Whether a door segment `:chat` is met: a chat id, or a param in the route census. */
const CHAT_ID = /^(?::[A-Za-z]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * Whether a door answers this method and path. The path is either a real
 * request path or a route census path, whose params read as `:name`.
 *
 * @param door - The door.
 * @param method - The request's method, or the census entry's (`ALL` for any).
 * @param path - The request's path, or the census entry's.
 */
export function doorMatches(
  door: Pick<ChatDoor, 'door'> & Partial<ChatDoor>,
  method: string,
  path: string
): boolean {
  const [doorMethod, doorPath] = door.door.split(' ') as [string, string];
  if (doorMethod !== 'ALL' && doorMethod !== method.toUpperCase()) return false;
  const wildcard = doorPath.endsWith('/*');
  const want = (wildcard ? doorPath.slice(0, -2) : doorPath).split('/');
  const have = path.replace(/\/+$/, '').split('/');
  if (wildcard ? have.length < want.length : have.length !== want.length) return false;
  return want.every((segment, index) => {
    const actual = have[index]!;
    if (segment === ':chat') return CHAT_ID.test(actual);
    if (segment.startsWith(':')) return actual.length > 0;
    return segment === actual;
  });
}

/**
 * The door a seat-bound caller meets on this request, or `undefined` for a
 * path no chat door answers. Person doors first, then seat doors.
 *
 * @param method - The request's method.
 * @param path - The request's path.
 */
export function chatDoorOf(method: string, path: string): ChatDoor | undefined {
  return (
    ROUTE_SEAT_DOORS.find((door) => doorMatches(door, method, path)) ??
    PERSON_DOORS.find((door) => doorMatches(door, method, path)) ??
    SEAT_DOORS.find((door) => doorMatches(door, method, path))
  );
}

/** The chat id a seat door names in this path, or `undefined` (the list names none). */
export function chatIdOf(path: string): string | undefined {
  const segment = path.split('/')[3];
  return segment && CHAT_ID.test(segment) && !segment.startsWith(':') ? segment : undefined;
}

/**
 * Every door that takes a chat id or carries a chat's content, and its answer
 * for a key with `own` reach and for a peer (spec `send-to-an-agent` §8.7,
 * DOR-5325).
 *
 * There are two answers and no third: **seat**, only chats whose seat holds
 * the caller's key, every other chat answering exactly as one that does not
 * exist; or **person**, the person's only, answered as for any caller that is
 * not the person (`403 person_only`, or as a chat that does not exist where the
 * door takes a chat id). A key with `all` reach keeps today's answer on every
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

/**
 * The person-only doors, asked before the seat doors so a static path under
 * `/api/sessions` never reads as a chat id.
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
  { door: 'GET /api/rooms/:id/sessions', answer: 'person' },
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
  { door: 'GET /api/relay/adapters/:id/chats', answer: 'person' },
  { door: 'ALL /api/relay/unclaimed-chats/*', answer: 'person' },
  { door: 'GET /api/feedback/room-transcript', answer: 'person' },
  // Excerpts and outputs from every chat, none seat-checked.
  { door: 'GET /api/search', answer: 'person' },
  { door: 'GET /api/tasks/runs', answer: 'person' },
  { door: 'GET /api/tasks/runs/:id', answer: 'person' },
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
  // The list itself filters to the caller's seated chats (`routes/session-lists.ts`).
  { door: 'GET /api/sessions', answer: 'seat' },
];

/**
 * The doors outside the HTTP chain, with their answers: the two WebSocket
 * upgrades answer before any route (`routes/session-events-socket.ts`,
 * `routes/events-socket.ts`), and `runs.get`, `runs.halt` and the run stream
 * answer only the caller's own runs (§9.5) when they are built.
 */
const UPGRADE_DOORS: readonly ChatDoor[] = [
  { door: 'WS /api/sessions/:chat/events', answer: 'seat' },
  { door: 'WS /api/events', answer: 'person' },
];

/**
 * How a seat-bound caller meets one chat capability: the chat it names, by the
 * input field that names it, must be seated under the caller (`ifNamed`: only
 * when the call names one, for a capability that also works on no chat); or
 * it is the person's only.
 */
export type ChatCapabilityAnswer = { readonly seat: string; readonly ifNamed?: true } | 'person';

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
 */
export const CHAT_CAPABILITIES: Readonly<Record<string, ChatCapabilityAnswer>> = {
  // One chat, as its route under `/api/sessions/:chat` answers.
  'audit.transcript_read': SEAT_BY_SESSION,
  'sessions.get': SEAT_BY_ID,
  'sessions.get_limit_history': SEAT_BY_ID,
  'sessions.get_runtime_type': SEAT_BY_ID,
  'sessions.get_settings': SEAT_BY_ID,
  'sessions.report_stream_health': SEAT_BY_ID,
  'sessions.runtime_move_targets': SEAT_BY_ID,
  'sessions.stop_task': SEAT_BY_ID,
  'chat.stop_background_work': SEAT_BY_ID,
  'sessions.interrupt': SEAT_BY_ID,
  'sessions.queue': SEAT_BY_ID,
  'sessions.links': SEAT_BY_ID,
  'sessions.continue_on_runtime': SEAT_BY_ID,
  'sessions.get_continue_options': SEAT_BY_SESSION,
  'sessions.get_chat_activity': SEAT_BY_SESSION,
  'runs.chat_runs': SEAT_BY_ID,
  'subagents.list': SEAT_BY_SESSION,
  // A folder's or a runtime's answer, narrowed to a chat when one is named.
  'models.get': SEAT_IF_NAMED,
  'commands.list': SEAT_IF_NAMED,
  'diff.baseline': SEAT_IF_NAMED,
  'diff.advance_baseline': SEAT_IF_NAMED,
  'diff.pending': SEAT_IF_NAMED,
  'diff.revert': SEAT_IF_NAMED,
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
  'tasks.view_runs': 'person',
  'tasks.view_run': 'person',
  'rooms.list_agent_chats': 'person',
  'rooms.list_entries': 'person',
  'notifications.list': 'person',
  'wakes.list': 'person',
  'wakes.cancel': 'person',
  'keep-awake.status': 'person',
  'heartbeat.view_page': 'person',
  'permissions.view_history': 'person',
  'permissions.undo_change': 'person',
  'debug.chat_spine': 'person',
  'debug.dispatches': 'person',
  'debug.refusals': 'person',
  'debug.phantom_cancellations': 'person',
  'debug.projectors': 'person',
  'debug.room_bindings': 'person',
  // A chat's connections, and the asks agents raise from their chats.
  'connectors.list_session_connections': 'person',
  'connectors.set_chat_connection': 'person',
  'connectors.list_agent_requests': 'person',
  'connectors.get_agent_request': 'person',
  'connectors.answer_agent_request': 'person',
  'connectors.get_connection': 'person',
  // Chat platforms' chats and the bindings that send their messages into chats.
  'relay.create_binding': 'person',
  'relay.update_binding': 'person',
  'relay.widen_binding': 'person',
  'relay.list_chat_routes': 'person',
  'relay.get_chat_route': 'person',
  'relay.list_unclaimed_chats': 'person',
  'relay.list_exchanges': 'person',
  'relay.list_connection_chats': 'person',
  // A chat's own tools, for the chat that calls them: a key has no chat to call from.
  'chat.send': 'person',
  'chat.read': 'person',
  'chat.stop': 'person',
  'work-claims.claim': 'person',
  'work-claims.check': 'person',
  'work-claims.release': 'person',
  'local_browser.state': 'person',
  'local_browser.act': 'person',
  // Starts a chat by a lease outside `agent.send`, which a key's seats never hold.
  'runtime-control.prepare': 'person',
};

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
  'runtimes.read_account_usage_breakdown': READS_AS_ITS_READER,
  'runtime-control.release': LEASE_HOLDER,
  'runtime-control.cancel': LEASE_HOLDER,
  'runtime-control.status': LEASE_HOLDER,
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
  'GET /api/extensions/pending-approvals': 'extension installs waiting for a yes',
  'GET /api/extensions/stale-approvals': 'extension installs waiting for a yes',
  'POST /api/test/fake-inference/v1/chat/completions': 'a test stand-in for a model',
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
export function doorMatches(door: ChatDoor, method: string, path: string): boolean {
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
    PERSON_DOORS.find((door) => doorMatches(door, method, path)) ??
    SEAT_DOORS.find((door) => doorMatches(door, method, path))
  );
}

/** The chat id a seat door names in this path, or `undefined` (the list names none). */
export function chatIdOf(path: string): string | undefined {
  const segment = path.split('/')[3];
  return segment && CHAT_ID.test(segment) && !segment.startsWith(':') ? segment : undefined;
}

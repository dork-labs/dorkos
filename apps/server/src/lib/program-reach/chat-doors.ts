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
 * and outside MCP tool that looks like a chat door and fails on one this table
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
export type ChatDoorAnswer = 'seat' | 'person';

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
 * The outside MCP server's tools that take a chat id or carry a chat's
 * content, by capability id. Enforced where `/mcp` registers each tool
 * (`services/core/external-mcp/capability-mcp-tools.ts`).
 */
export const MCP_CHAT_TOOLS: Readonly<Record<string, ChatDoorAnswer>> = {
  'audit.transcript_read': 'seat',
  // A chat's tree and its work reach the chats around it, seated or not.
  'work-graph.chat_tree': 'person',
  'work-graph.chat_work': 'person',
  // Binding a connection to a chat sends a platform's messages into it.
  'relay.create_binding': 'person',
};

/**
 * Outside MCP tools that name a chat but are no chat door, each with why.
 *
 * @internal Exported for testing.
 */
export const NOT_CHAT_TOOLS: Readonly<Record<string, string>> = {
  'audit.query': 'the audit trail, which every caller may read; a chat id only filters it',
  'audit.account_timeline':
    'the audit trail, which every caller may read; a chat id only filters it',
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

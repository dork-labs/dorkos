/**
 * The lists `list-paging` never counts (DOR-4982). A list GET belongs here
 * only when paging it is wrong or premature, never because paging is work:
 *
 * - `avoid-list`: the architect asked to leave it alone, because a later
 *   roadmap step removes or rebuilds it (relay views, connection events,
 *   per-chat reads).
 * - `order-not-reproducible`: no stable order to page on (live interactions,
 *   search relevance).
 * - `small-fixed`: a small, fixed or one-resource view, bounded by what the
 *   computer holds rather than by use (a few runtimes, one agent's settings).
 * - `read-whole`: a view that only works whole (a graph needs every node and
 *   edge to draw), bounded by what this computer holds.
 * - `waits-later-item`: a later item reshapes it first (the rooms and mini
 *   app inbox lists); it is judged again when that lands.
 *
 * Adding an entry takes a reason and the API lead's review
 * (`contributing/api-reference.md`, "Lists that never page"). The tests in
 * `scripts/__tests__/check-api-lint-list-paging-exemptions.test.ts` fail when
 * an entry has no reason, or when it no longer matches an unpaged list in the
 * committed document (renamed, removed or paged): drop it in that PR. An
 * entry keys on the path only: a change that lets an exempt list grow without
 * bound must drop its entry too.
 *
 * @module scripts/api-lint/list-paging-exemptions
 */
import type { Items } from './rules.ts';

/** Why a list never pages. */
type ListPagingExemptionCategory =
  'avoid-list' | 'order-not-reproducible' | 'small-fixed' | 'read-whole' | 'waits-later-item';

/**
 * Every category, for the tests.
 *
 * @internal Exported for testing.
 */
export const LIST_PAGING_EXEMPTION_CATEGORIES: readonly ListPagingExemptionCategory[] = [
  'avoid-list',
  'order-not-reproducible',
  'small-fixed',
  'read-whole',
  'waits-later-item',
];

/** One list `list-paging` never counts. */
export interface ListPagingExemption {
  /** Always `GET`: only list GETs are judged. */
  readonly method: 'GET';
  /** The path as the OpenAPI document writes it (`{param}`). */
  readonly path: string;
  /** Which kind of list it is. */
  readonly category: ListPagingExemptionCategory;
  /** One line on why. */
  readonly reason: string;
}

const RELAY = 'Relay message view; the one message system (roadmap item 17) retires it.';
const EVENTS = 'Connection events wait for one wake (roadmap item 9).';
const PER_CHAT = "One chat's own read; the architect keeps per-chat reads out of paging.";
const ROOMS = 'Room lists wait for the rooms and mini app rework; paged then if still a list.';
const MESH_PATHS = 'Every agent, unpaged; the A5 paging work pages it.';
const RUNTIME = "One runtime's accounts on this computer: a handful at most.";

const e = (
  path: string,
  category: ListPagingExemptionCategory,
  reason: string
): ListPagingExemption => ({ method: 'GET', path, category, reason });

/**
 * Every list `list-paging` never counts, grouped by category.
 *
 * @internal Exported for testing.
 */
export const LIST_PAGING_EXEMPTIONS: readonly ListPagingExemption[] = [
  // The architect's avoid list.
  e('/api/relay/dead-letters', 'avoid-list', RELAY),
  e('/api/relay/endpoints', 'avoid-list', RELAY),
  e('/api/relay/metrics', 'avoid-list', RELAY),
  e('/api/relay/unclaimed-chats', 'avoid-list', RELAY),
  e('/api/connectors/connections/{connectionId}/events/definitions', 'avoid-list', EVENTS),
  e('/api/connectors/connections/{connectionId}/events/subscriptions', 'avoid-list', EVENTS),
  e('/api/sessions/{sessionId}/canvas', 'avoid-list', PER_CHAT),
  e('/api/sessions/{sessionId}/chat-messages', 'avoid-list', PER_CHAT),
  e('/api/sessions/{sessionId}/limit-history', 'avoid-list', PER_CHAT),
  e('/api/sessions/{sessionId}/messages', 'avoid-list', PER_CHAT),
  e('/api/sessions/{sessionId}/queue', 'avoid-list', PER_CHAT),
  e('/api/sessions/{sessionId}/tasks', 'avoid-list', PER_CHAT),
  // No order that holds still between two pages.
  e(
    '/api/sessions/pending-interactions',
    'order-not-reproducible',
    'Prompts live chats wait on; they come and go between reads.'
  ),
  e('/api/search', 'order-not-reproducible', 'Ranked by relevance, which shifts between reads.'),
  // Small, fixed or one-resource views.
  e(
    '/api/connectors/connections/{connectionId}/events/source',
    'small-fixed',
    "One connection's setup, with the few mini apps here that may receive its events."
  ),
  e(
    '/api/connectors/pull-request-states',
    'small-fixed',
    'One word for each pull request the caller names, 50 at most.'
  ),
  e(
    '/api/agents/{agentId}/heartbeat',
    'small-fixed',
    "One agent's Heartbeat page: its last 50 beats."
  ),
  e(
    '/api/approvals/{id}/full-detail',
    'small-fixed',
    "One card's request text: at most 200,000 characters in all."
  ),
  e('/api/agents/{agentId}/permissions', 'small-fixed', "One agent's state per area and action."),
  e(
    '/api/extensions/step-up-risks',
    'small-fixed',
    'The loaded mini apps that keep step-up off: bounded by what this computer runs (A1 R5).'
  ),
  // B5 (DOR-4978): one mini app's declared keys, its agent list and one forward's answers.
  e(
    '/api/extensions/{id}/secrets',
    'small-fixed',
    "The secrets one mini app's manifest declares: fixed by the app, not by use."
  ),
  e(
    '/api/extensions/{id}/settings',
    'small-fixed',
    "The settings one mini app's manifest declares: fixed by the app, not by use."
  ),
  e(
    '/api/extensions/{id}/forward-agents',
    'small-fixed',
    'The agents one mini app may forward to: at most 20.'
  ),
  e(
    '/api/extensions/{id}/forward/{forwardId}/replies',
    'small-fixed',
    "An agent's answers to one forward: the first 20 at most."
  ),
  // B6 (DOR-4978): the rooms one mini app may use, capped where they are picked.
  e(
    '/api/extensions/{id}/rooms',
    'small-fixed',
    'The rooms a person picked for one mini app: at most 50 (ROOM_ACCESS_MAX).'
  ),
  e(
    '/api/extensions/{id}/room-access',
    'small-fixed',
    "One mini app's picked room ids: at most 50 (ROOM_ACCESS_MAX)."
  ),
  e(
    '/api/canvas/docs/{id}/channel',
    'small-fixed',
    "One document's channel: at most 200 events a read, read on from `since` (DOR-5595)."
  ),
  e(
    '/api/canvas/docs/{id}/file-saves',
    'small-fixed',
    "One document file's latest 25 saves: a fixed window, read under the file's lock."
  ),
  e('/api/canvas/docs/{id}/routes', 'small-fixed', "One document's declared event routes."),
  // B8 (DOR-4978): the DorkOS account's lists, each one bounded read from the service.
  e(
    '/api/cloud/communities',
    'small-fixed',
    "The account's hosted spaces and listed moves: at most 10 service pages (200 each) of each."
  ),
  e(
    '/api/cloud/credits',
    'small-fixed',
    'One credits view: at most one notice per kind, and one per runtime for `signed-in`.'
  ),
  e(
    '/api/cloud/orgs',
    'small-fixed',
    "The account's organizations: the service's first page only (at most 200)."
  ),
  e(
    '/api/cloud/orgs/{orgId}/members',
    'small-fixed',
    "One organization's members: the service's first page only (at most 200)."
  ),
  e(
    '/api/cloud/orgs/{orgId}/seats',
    'small-fixed',
    "One organization's seats: the service's first page only (at most 200)."
  ),
  e(
    '/api/config',
    'small-fixed',
    "This computer's settings: one view; its lists hold a few experiments and dismissals."
  ),
  e(
    '/api/agent-instructions',
    'small-fixed',
    'The prompt blocks for one runtime, place and level: a fixed set the code writes.'
  ),
  e(
    '/api/agents/{agentId}/instructions',
    'small-fixed',
    "One agent's prompt blocks: the same fixed set the code writes."
  ),
  e('/api/config/backups', 'small-fixed', 'The few database backups kept on this computer.'),
  e(
    '/api/connectors/apps/{toolkit}/actions',
    'small-fixed',
    "One app's actions, fixed per service version (up to 2,000 actions); it does not grow with use."
  ),
  e(
    '/api/connectors/mini-app-access',
    'small-fixed',
    'What each installed mini app waits for and holds: one per mini app and service.'
  ),
  e('/api/connectors/providers', 'small-fixed', 'One setup state per provider: a fixed set.'),
  e('/api/connectors/spending', 'small-fixed', "This month's spend limit and spending: one view."),
  e('/api/devices/sign-in-requests', 'small-fixed', 'Open sign-in requests expire in minutes.'),
  e(
    '/api/feedback/mine',
    'small-fixed',
    "This install's own reports; the feedback site answers at most 200."
  ),
  e('/api/harness/status', 'small-fixed', "One project's agent files by agent tool: one table."),
  e('/api/health/deep', 'small-fixed', 'One row per setup check.'),
  e('/api/local-browser/handoff/state', 'small-fixed', "This computer's one browser hand-off."),
  e('/api/local-browser/state', 'small-fixed', 'One browser connection.'),
  e('/api/mcp-config', 'small-fixed', "One folder's MCP servers for one runtime: the few set up."),
  e('/api/mcp-servers', 'small-fixed', 'The few MCP servers a person typed in for every agent.'),
  e('/api/mcp-servers/{name}/allows', 'small-fixed', "One server's standing yes per agent."),
  e('/api/models', 'small-fixed', 'The models a runtime offers: a short fixed list.'),
  e('/api/owner-factors', 'small-fixed', "The owner's few sign-in factors."),
  e('/api/permissions', 'small-fixed', 'The default permissions: one view per area.'),
  e(
    '/api/runs/account-waits',
    'small-fixed',
    'One row per account with agents waiting; each agent once per account.'
  ),
  e(
    '/api/runtimes/doe/credits-models',
    'small-fixed',
    'The models credits offer in one wire format: a short catalog.'
  ),
  e(
    '/api/runtimes/opencode/ollama',
    'small-fixed',
    'The models Ollama has pulled on this computer, bounded by its disk.'
  ),
  e(
    '/api/runtimes/opencode/ollama/models',
    'small-fixed',
    'The coding models DorkOS suggests: a short, fixed list in code.'
  ),
  e('/api/runtimes/{type}/accounts/usage', 'small-fixed', RUNTIME),
  e('/api/runtimes/claude-code/account-eligibility', 'small-fixed', RUNTIME),
  e('/api/runtimes/claude-code/accounts/found', 'small-fixed', RUNTIME),
  e(
    '/api/sessions/{sessionId}/continue-on-runtime',
    'small-fixed',
    'One row per other registered runtime.'
  ),
  e('/api/runtimes/claude-code/signins', 'small-fixed', RUNTIME),
  e('/api/session-relay/devices', 'small-fixed', 'Browsers seen at this computer: a few.'),
  e('/api/session-relay/passkeys', 'small-fixed', "The owner's few passkeys."),
  e('/api/session-relay/presence', 'small-fixed', 'Who uses this computer from the web now.'),
  e('/api/sessions/daily-counts', 'small-fixed', 'One count per day, 31 days at most.'),
  e('/api/sessions/running', 'small-fixed', 'Turns running now, capped by the run limit.'),
  e('/api/subagents', 'small-fixed', 'The subagents one runtime offers: a handful at most.'),
  e(
    '/api/tasks/{id}/connector-reads',
    'small-fixed',
    "One schedule's own connected-app read requests: 20 at most."
  ),
  e(
    '/api/tasks/templates',
    'small-fixed',
    'The schedule templates in the data folder: a short set.'
  ),
  // Read whole by design.
  e(
    '/api/mesh/topology',
    'read-whole',
    'A graph needs every node and edge to draw; bounded by the agents on this computer.'
  ),
  e(
    '/api/marketplace/updates',
    'read-whole',
    'One update check across every installation in view, asked of each source per read.'
  ),
  e(
    '/api/documents/index',
    'read-whole',
    'Wiki links resolve against the whole index; a timed walk capped at 2,000 docs.'
  ),
  e(
    '/api/files/tree',
    'read-whole',
    'The file explorer draws a folder level whole and reads deeper ones as they open.'
  ),
  // Wait for a later item that reshapes them.
  e('/api/mesh/agents/{id}/access', 'waits-later-item', MESH_PATHS),
  e('/api/mesh/agents/paths', 'waits-later-item', MESH_PATHS),
  e('/api/rooms', 'waits-later-item', ROOMS),
  e('/api/rooms/threads', 'waits-later-item', ROOMS),
  e('/api/rooms/{id}/canvas', 'waits-later-item', ROOMS),
  e('/api/rooms/{id}/entries', 'waits-later-item', ROOMS),
  e('/api/rooms/{id}/files', 'waits-later-item', ROOMS),
  e('/api/rooms/{id}/repo/status', 'waits-later-item', ROOMS),
  e('/api/rooms/{id}/sessions', 'waits-later-item', ROOMS),
  e('/api/team/{memberId}/rooms', 'waits-later-item', ROOMS),
  e('/api/extension-decisions', 'waits-later-item', 'The mini app inbox, reshaped with rooms.'),
  e(
    '/api/extensions/{id}/decisions',
    'waits-later-item',
    'The mini app inbox, reshaped with rooms.'
  ),
  // B3 (DOR-4978): the owner's agents and direct messages in a remote space.
  e(
    '/api/communities/{ref}/agents',
    'waits-later-item',
    "The owner's agents in one space, a handful of rows; paging it is later work."
  ),
  e(
    '/api/communities/{ref}/dms',
    'waits-later-item',
    "A space's direct messages, gathered from several reads; paging it is later work."
  ),
  e(
    '/api/communities/{ref}/dms/{roomId}/entries',
    'waits-later-item',
    "One direct message's newest 100 entries, read on from `after`; cursor paging is later work."
  ),
  // B2 (DOR-4978): a remote space's channels and one channel's roster, read live from the space.
  e(
    '/api/communities/{ref}/rooms',
    'waits-later-item',
    "A space's rooms, read live from the space, which doesn't page them here; paging is later work."
  ),
  e(
    '/api/communities/{ref}/rooms/{roomId}/members',
    'waits-later-item',
    "One room's roster in a space, read live from the space; paging it is later work."
  ),
  // B4 (DOR-4978): the owner's space connections, their order, and two per-space reads.
  e(
    '/api/community-connections',
    'waits-later-item',
    "The owner's space connections, each checked live; DOR-5518 moves it once the space opens."
  ),
  e(
    '/api/community-connections/navigation',
    'small-fixed',
    "The owner's saved order and places: at most 100 spaces and 100 saved rooms."
  ),
  e(
    '/api/community-connections/{ref}/answer-in',
    'small-fixed',
    'The channels in one space that wake agents without a mention: at most 20.'
  ),
  e(
    '/api/community-connections/{ref}/disconnect-impact',
    'small-fixed',
    'The agents this computer added to one space: bounded by the agents on this computer.'
  ),
  // B10 (DOR-4978): the operator's debug reads and the load gate's waiting line.
  e(
    '/api/debug/dispatches',
    'small-fixed',
    'Incident read: the last 256 dispatches at most, beside the claims and holds live now.'
  ),
  e('/api/debug/refusals', 'small-fixed', 'Incident read: the last 256 refusals at most.'),
  e(
    '/api/telemetry-destinations',
    'small-fixed',
    'Where usage data goes: at most five destinations, one view.'
  ),
  e(
    '/api/debug/phantom-cancellations',
    'small-fixed',
    'Counters since boot and the last 64 cancelled batches at most.'
  ),
  e(
    '/api/debug/projectors',
    'small-fixed',
    'One row per chat stream in memory now; an idle one is dropped, so it is the recent chats.'
  ),
  e(
    '/api/debug/rooms/{roomId}/bindings',
    'small-fixed',
    "One room's agent chats: one row per bound agent chat."
  ),
  e(
    '/api/system/load-gate/waiting',
    'small-fixed',
    'The heavy jobs waiting on this computer: a handful, never past the 512 entries a check reads.'
  ),
  // B7 (DOR-4978): one chat connection's event log and seen chats, and Relay's message views.
  e(
    '/api/relay/adapters/{id}/events',
    'small-fixed',
    "One connection's event log: at most 500 a read, all DorkOS keeps per connection."
  ),
  e(
    '/api/relay/adapters/{id}/chats',
    'small-fixed',
    'The chats one connection saw recently: at most 500 a read, 100 by default.'
  ),
  e(
    '/api/relay/conversations',
    'waits-later-item',
    'Relay message view; DOR-5519 removes it with its callers when Relay joins the one message system.'
  ),
  e(
    '/api/relay/dead-letters/aggregated',
    'waits-later-item',
    'Relay message view; DOR-5519 removes it with its callers when Relay joins the one message system.'
  ),
  e(
    '/api/relay/messages/{messageId}/trace',
    'waits-later-item',
    'Relay message view; DOR-5519 removes it with its callers when Relay joins the one message system.'
  ),
];

const labelOf = (x: ListPagingExemption) => `${x.method} ${x.path}`;

/**
 * The findings less every exempt list; a group left empty is dropped.
 *
 * @param items - What `listPagingItems` found.
 * @param exemptions - The lists never counted.
 */
export function withoutExemptLists(
  items: Items,
  exemptions: readonly ListPagingExemption[] = LIST_PAGING_EXEMPTIONS
): Items {
  const exempt = new Set(exemptions.map(labelOf));
  const kept: Items = {};
  for (const [unit, labels] of Object.entries(items)) {
    const left = labels.filter((l) => !exempt.has(l));
    if (left.length > 0) kept[unit] = left;
  }
  return kept;
}

/**
 * Exemptions that match no unpaged list: renamed, removed or paged since.
 *
 * @param items - What `listPagingItems` found, before exemptions.
 * @param exemptions - The lists never counted.
 * @internal Exported for testing.
 */
export function staleExemptions(
  items: Items,
  exemptions: readonly ListPagingExemption[] = LIST_PAGING_EXEMPTIONS
): string[] {
  const found = new Set(Object.values(items).flat());
  return exemptions.map(labelOf).filter((l) => !found.has(l));
}

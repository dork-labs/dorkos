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
export type ListPagingExemptionCategory =
  'avoid-list' | 'order-not-reproducible' | 'small-fixed' | 'read-whole' | 'waits-later-item';

/** Every category, for the tests. */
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
const MESH_PATHS =
  'Every agent, unpaged; the A5 paging work pages it with the reads routes/mesh.ts:6 names.';
const RUNTIME = "One runtime's accounts on this computer: a handful at most.";

const e = (
  path: string,
  category: ListPagingExemptionCategory,
  reason: string
): ListPagingExemption => ({ method: 'GET', path, category, reason });

/** Every list `list-paging` never counts, grouped by category. */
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
    '/api/agents/{agentId}/heartbeat',
    'small-fixed',
    "One agent's Heartbeat page: its last 50 beats."
  ),
  e('/api/agents/{agentId}/permissions', 'small-fixed', "One agent's state per area and action."),
  e(
    '/api/extensions/step-up-risks',
    'small-fixed',
    'The loaded mini apps that keep step-up off: bounded by what this computer runs (A1 R5).'
  ),
  e(
    '/api/agents/{agentId}/work-queue',
    'small-fixed',
    "One agent's queue: at most 200 waiting, what runs, and the last 20 ended."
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
 */
export function staleExemptions(
  items: Items,
  exemptions: readonly ListPagingExemption[] = LIST_PAGING_EXEMPTIONS
): string[] {
  const found = new Set(Object.values(items).flat());
  return exemptions.map(labelOf).filter((l) => !found.has(l));
}

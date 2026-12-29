/**
 * Every write the server serves, decided for an agent computer (DOR-2940).
 *
 * Each write route in the route census (`http/__tests__/route-census.baseline.json`,
 * which `route-census.test.ts` holds equal to the real app) is classified here
 * exactly once, with a reason: open to agents (`AGENT_COMPUTER_WRITES`),
 * decided by its own authorizer (`/mcp`, A2A), or refused (`REFUSED`). A new
 * write route fails this file until someone puts it on one side. Then the
 * real gate is asked about every route, so the table cannot be right while
 * the gate disagrees.
 *
 * @vitest-environment node
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentIdentity } from '../../connections-lease/index.js';
import { MOVED_REFUSED } from './agent-writes-census.fixtures.js';

type Role = 'computer' | 'hub' | 'agent-computer';
const role = vi.hoisted(() => ({ value: 'agent-computer' as Role }));
vi.mock('../../../../lib/server-role.js', () => ({ currentServerRole: () => role.value }));
vi.mock('../../../../lib/logger.js', () => ({
  logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const { AGENT_COMPUTER_WRITES, agentComputerRouteRefusal } = await import('../agent-writes.js');
const { decideAgentComputerGate } = await import('../agent-gate.js');

/** Who holds a token, as the session gate hands it in. */
const resolveToken = async (token: string): Promise<AgentIdentity | undefined> =>
  token === 'agent-live'
    ? { agentPath: '/agents/a', displayName: 'A', createdAt: '2026-01-01T00:00:00.000Z' }
    : undefined;

const BASELINE = fileURLToPath(
  new URL('../../../../http/__tests__/route-census.baseline.json', import.meta.url)
);

/** Every route the server serves that is not a plain read. */
const WRITE_ROUTES: readonly string[] = (
  JSON.parse(readFileSync(BASELINE, 'utf8')) as { routes: string[] }
).routes.filter((route) => !route.startsWith('GET '));

/** Writes their own authorizer decides (`middleware/mcp-auth.ts`), never this table. */
const OWN_AUTHORIZER: ReadonlyMap<string, string> = new Map([
  ['ALL /mcp', 'the MCP endpoint; its actions meet the capability gates'],
  ['POST /mcp', 'the MCP endpoint; its actions meet the capability gates'],
  ['DELETE /mcp', 'the MCP endpoint; its actions meet the capability gates'],
  ['POST /a2a', 'A2A, decided as /mcp is'],
  ['POST /a2a/agents/:id', 'A2A, decided as /mcp is'],
]);

/**
 * Writes that change what agents may do in a person's connected app. These are
 * refused to agents, and they must stay that way: an agent must never widen its
 * own access.
 */
const PERSON_ONLY_GRANTS: readonly string[] = [
  'DELETE /api/connectors/connections/:connectionId/exclusions/:agentId',
  'PUT /api/connectors/connections/:connectionId/exclusions/:agentId',
  'POST /api/connectors/access-changes/:changeId/reversal',
  // Letting agents that only read an app write back to it without asking (DOR-4794).
  'PUT /api/connectors/connections/:connectionId/writes-back',
  'DELETE /api/connectors/connections/:connectionId/agent-allowances/:agentId',
  'PUT /api/connectors/connections/:connectionId/agent-allowances/:agentId',
];

/** Every write an agent computer refuses to agents, by why. */
const REFUSED: readonly (readonly [reason: string, routes: readonly string[]])[] = [
  [
    'owner-only browser viewing; no agent credential reaches page pixels',
    [
      'ALL /api/browser-viewers/*',
      'POST /api/browser-viewers',
      'POST /api/browser-viewers/:viewerId/frame',
      'POST /api/browser-viewers/:viewerId/take-over',
      'POST /api/browser-viewers/:viewerId/input',
      'POST /api/browser-viewers/:viewerId/hand-back',
      'POST /api/browser-viewers/:viewerId/copies',
      'POST /api/browser-viewers/:viewerId/paste',
      'POST /api/browser-viewers/:viewerId/files',
      'DELETE /api/browser-viewers/:viewerId',
    ],
  ],
  [
    'setup is the hub’s',
    [
      'ALL /api/admin/*',
      'POST /api/admin/resets',
      'POST /api/admin/reset-tokens',
      'POST /api/admin/restart',
    ],
  ],
  [
    'a work queue’s routes are a person’s; agents use their own tools, over /mcp',
    ['PATCH /api/agents/:agentId/work-queue', 'PUT /api/work-queues/stopped'],
  ],
  [
    'whether a promise was kept is the answer of the person it was made to (DOR-3034)',
    ['PUT /api/todo-promises/:id/confirmation'],
  ],
  ["a person's; agents use todo_promise_update", ['PATCH /api/todo-promises/:id']],
  [
    "a person's promise for an agent (todos.add_promise_for_agent, person-only); agents use their own tools",
    ['POST /api/agents/:agentId/todo-promises'],
  ],
  [
    'an agent makes and changes to-dos with its own tools, which carry its turn’s power; the mount refuses an agent’s write (DOR-3088)',
    ['POST /api/todos', 'PATCH /api/todos/:id', 'POST /api/todos/:id/runs'],
  ],
  ['no person signs in or up here', ['ALL /api/auth/*']],
  ['middleware in front of the routes it guards', ['ALL /api/canvas/docs/*']],
  [
    'the DorkOS account is the hub’s (also sealed)',
    [
      'ALL /api/cloud/communities/*',
      'POST /api/cloud/account/deletion',
      'POST /api/cloud/account/exports',
      'POST /api/cloud/billing/:page',
      'POST /api/cloud/communities',
      'POST /api/cloud/communities/:communityId/claim-link',
      'POST /api/cloud/communities/:communityId/keep',
      'POST /api/cloud/communities/:communityId/restorations',
      'POST /api/cloud/communities/moves',
      'POST /api/cloud/communities/moves/:moveId/cancel',
      'PUT /api/cloud/communities/moves/:moveId/file',
      'POST /api/cloud/credits/notices/dismiss',
      'POST /api/cloud/credits/undo-filled',
      'DELETE /api/cloud/link-flows/current',
      'POST /api/cloud/account-link/checks',
      'POST /api/cloud/link-flows',
      'POST /api/cloud/seats/:seatId/assign',
      'DELETE /api/cloud/seats/:seatId/assignment',
      'DELETE /api/cloud/account-link',
      'PUT /api/cloud/credits/default',
    ],
  ],
  ...MOVED_REFUSED,
  [
    'a person’s window or own browser, which nobody opens here',
    [
      // The first-run sharing card says it rendered (DOR-4999).
      'POST /api/sharing-card/shown',
      'ALL /api/docs',
      'ALL /api/docs/*',
      'ALL /api/feedback/*',
      'ALL /api/local-browser/*',
      'PATCH /api/notifications/:id',
      'POST /api/diff/baseline/advance',
      'POST /api/diff/revert',
      'POST /api/direct-chats',
      'POST /api/errors',
      'POST /api/feedback',
      'POST /api/files/reveal',
      'POST /api/local-browser/disconnect',
      'POST /api/local-browser/history',
      'POST /api/local-browser/navigate',
      'POST /api/local-browser/windows',
      'POST /api/local-browser/pause',
      'POST /api/local-browser/take-over',
      'POST /api/local-browser/resume',
      'POST /api/local-browser/tabs/:id/select',
      'POST /api/local-browser/profiles',
      'DELETE /api/local-browser/profiles/:id',
      'POST /api/local-browser/profiles/:id/forget-sign-ins',
      'POST /api/local-browser/profiles/:id/agents',
      'DELETE /api/local-browser/profiles/:id/agents/:agentId',
      'POST /api/local-browser/sign-in-window',
      'DELETE /api/local-browser/sign-in-window',
      'POST /api/local-browser/handoff/hand-back',
      'DELETE /api/local-browser/handoff',
      'PATCH /api/notifications',
      'POST /api/workbench/port-checks',
      'POST /api/workbench/sign',
      'POST /api/your-browser/profile-scans',
      'PUT /api/read-cursors/:kind/:id',
      'POST /api/sessions/:sessionId/stream-health',
      'POST /api/workbench/bridge',
      // A comment the person typed in a mini app, forwarded as their words,
      // and the choice of who may receive it (DOR-3325): signed-in person only.
      'POST /api/extensions/:id/forward',
      'POST /api/extensions/:id/forward/pending/:pendingId/allow',
      'DELETE /api/extensions/:id/forward/pending/:pendingId',
      'PUT /api/extensions/:id/forward-agents',
    ],
  ],
  [
    'extensions are the hub’s',
    [
      'ALL /api/ext/:id',
      'ALL /api/ext/:id/*',
      'DELETE /api/extensions/:id/secrets/:key',
      'DELETE /api/extensions/:id/settings/:key',
      'DELETE /api/extensions/trusted-sources',
      'POST /api/extension-decisions/:id/action',
      'POST /api/extension-decisions/:id/offer',
      // A frame's caller token, for one app calling another (DOR-3293).
      'POST /api/extension-frame/caller-token',
      'PUT /api/extensions/:id/run-approval',
      'POST /api/extensions/:id/decisions/:decisionId/action',
      'DELETE /api/extensions/:id/enabled',
      'POST /api/extensions/:id/dismiss-approval',
      'PUT /api/extensions/:id/enabled',
      'POST /api/extensions/:id/forget',
      'POST /api/extensions/:id/init-server',
      // A frame's video link and the route it plays on (DOR-4321).
      'POST /api/extensions/:id/media-tickets',
      'ALL /api/extensions/media/:ticket',
      'POST /api/extensions/:id/move-out',
      'DELETE /api/extensions/:id/installation',
      // Only a person may reset the stop budget with Restart (DOR-4785).
      'POST /api/extensions/:id/restart',
      'DELETE /api/extensions/:id/run-approval',
      'POST /api/extensions/:id/start-work',
      'POST /api/extensions/approve-set',
      'POST /api/extensions/cwd-changed',
      'POST /api/extensions/rescans',
      'POST /api/extensions/trusted-sources',
      'PUT /api/extensions/:id/data',
      // An app's screen data, bound to the app like /data (DOR-3293).
      'PUT /api/extensions/:id/prefs',
      'PUT /api/extensions/:id/project-settings',
      'PUT /api/extensions/:id/secrets/:key',
      'PUT /api/extensions/:id/settings/:key',
      'POST /api/extensions/:id/rooms/:roomId/threads/:entryId/replies',
      'PUT /api/extensions/:id/room-access',
      'PUT /api/extensions/:id/rooms/:roomId/threads/:entryId/read-cursor',
    ],
  ],
  [
    'a hub’s own routes, not an agent computer’s',
    [
      'ALL /api/hub/computers/*',
      'DELETE /api/hub/computers/:computerId',
      'POST /api/hub/computers/:computerId/sessions/:sessionId/answers',
      'POST /api/hub/computers/:computerId/sessions/:sessionId/interrupt',
      'POST /api/hub/computers/:computerId/sessions/:sessionId/messages',
      'POST /api/hub/computers/link-code',
      ...['link', 'relay-challenges', 'relay-secrets'].map((p) => `POST /api/hub/${p}`),
    ],
  ],
  [
    'where work runs is the hub’s',
    [
      'ALL /api/session-locations/*',
      'DELETE /api/workspaces/:id',
      'POST /api/directory',
      'POST /api/discovery/scans',
      'POST /api/session-locations',
      'POST /api/session-locations/:id/chats',
      'POST /api/session-locations/chats',
      'POST /api/workspaces',
      'POST /api/workspaces/:id/pin',
      'POST /api/workspaces/ports',
    ],
  ],
  [
    'remote access and sign-in are the hub’s',
    [
      'ALL /api/sign-in-landings/*',
      'DELETE /api/session-relay/hub-link',
      'PATCH /api/session-relay/level',
      'POST /api/desktop/sign-in',
      'POST /api/lan-access',
      'ALL /api/person-session/*',
      'POST /api/person-session',
      // "Confirm it's you" before one action (DOR-3234): a person's password, never an agent's.
      'ALL /api/step-up/*',
      'DELETE /api/step-up/:heldActionId',
      'POST /api/step-up/:heldActionId/change-password',
      'POST /api/step-up/:heldActionId/password',
      'POST /api/remote-access/closures',
      'POST /api/remote-access/enrolment',
      'POST /api/remote-access/mode',
      'POST /api/remote-access/withdraw',
      'POST /api/session-relay/hub-link',
      'POST /api/session-relay/pause',
      'POST /api/session-relay/presence/end',
      'POST /api/session-relay/resume',
      'POST /api/sign-in-landings/:id/retries',
      'PUT /api/tunnel',
      'DELETE /api/tunnel',
      'ALL /api/devices/*',
      'DELETE /api/devices/sessions/:id',
      'DELETE /api/devices/sessions',
      // Network sign-in codes, a device's switch and the owner's sign-in checks (DOR-4744, DOR-3647).
      'POST /api/devices/sign-in-requests/:id/decision',
      'PUT /api/devices/sessions/:id/runs-agents',
      'ALL /api/owner-factors/*',
      'DELETE /api/owner-factors/:id',
      'POST /api/owner-factors/authenticator-setups',
      'POST /api/owner-factors/authenticators',
      'POST /api/owner-factors/passkeys',
      'POST /api/owner-factors/passkeys/options',
      'POST /api/owner-sign-in/passkey/finish',
      'POST /api/owner-sign-in/passkey/options',
      'POST /api/network-sign-in/finish',
      'POST /api/network-sign-in/start',
      'DELETE /api/session-relay/passkeys',
      'DELETE /api/session-relay/passkeys/:credentialId',
      'POST /api/session-relay/passkeys/registrations',
      'POST /api/session-relay/passkeys/options',
    ],
  ],
  [
    'a person’s decision on a session (approving, settings, continuing) or the window',
    [
      'ALL /api/sessions/:id/*',
      'DELETE /api/sessions/:sessionId/canvas/:documentId',
      'PATCH /api/sessions/:sessionId',
      'PATCH /api/sessions/:sessionId/canvas/:documentId',
      // Answering, stopping a chat or a task, and reading its queue are a person's (DOR-4982, DOR-4978).
      'POST /api/sessions/:sessionId/answers',
      'POST /api/sessions/:sessionId/interrupt',
      'DELETE /api/sessions/:sessionId/tasks/:taskId',
      'POST /api/sessions/:sessionId/background-stops',
      'POST /api/sessions/:sessionId/canvas',
      'POST /api/sessions/:sessionId/canvas/:documentId/editing',
      'POST /api/sessions/:sessionId/command-intents/:intent',
      'POST /api/sessions/:sessionId/continue',
      'POST /api/sessions/:sessionId/continue-on-runtime',
      'DELETE /api/sessions/:sessionId/continue',
      'POST /api/sessions/:sessionId/devtools/action',
      'POST /api/sessions/:sessionId/devtools/ingest',
      'POST /api/sessions/:id/devtools/recording',
      'POST /api/sessions/:sessionId/fork',
      'POST /api/sessions/:sessionId/mcp-app/resource',
      'POST /api/sessions/:sessionId/opened',
      'POST /api/sessions/:sessionId/process/switch',
      'POST /api/sessions/:sessionId/queue/:messageId/steer',
      'POST /api/sessions/:sessionId/reload-plugins',
      'POST /api/sessions/:sessionId/ui-action',
      'POST /api/sessions/:sessionId/wait',
    ],
  ],
  [
    'test-mode controls, never an agent’s',
    [
      'ALL /api/test/mcp-oauth/mcp',
      'POST /api/test/agent-token',
      'POST /api/test/canonical-id',
      'POST /api/test/community-connection-change',
      'POST /api/test/composio/emit',
      'POST /api/test/composio/events-state',
      'POST /api/test/connectors/execute-read',
      'POST /api/test/connectors/request',
      'POST /api/test/fake-inference/v1/chat/completions',
      'POST /api/test/finish-turn',
      'POST /api/test/heartbeat/beat',
      'POST /api/test/interrupt-outcome',
      'POST /api/test/mcp-oauth/register',
      'POST /api/test/mcp-oauth/token',
      'POST /api/test/persistent',
      'POST /api/test/probe-mcp-oauth-server',
      'POST /api/test/reap',
      'POST /api/test/reset',
      'POST /api/test/room-worktree-commit',
      'POST /api/test/scenario',
      'POST /api/test/seed-agent',
      'POST /api/test/seed-approval',
      'POST /api/test/seed-bridge',
      'POST /api/test/seed-oauth-mcp-agent',
      'POST /api/test/step',
      'DELETE /api/test/account-world',
      'PUT /api/test/account-world',
      'POST /api/test/doc-routes/configure',
    ],
  ],
  [
    'what is installed is the hub’s',
    [
      'DELETE /api/marketplace/cache',
      'DELETE /api/marketplace/sources',
      'DELETE /api/templates/:id',
      'POST /api/harness/adopt',
      'POST /api/harness/syncs',
      'POST /api/marketplace/cache/prune',
      'POST /api/marketplace/dev-links',
      'DELETE /api/marketplace/dev-links/:name',
      'POST /api/marketplace/dev-links/previews',
      'POST /api/marketplace/held-back/:name/decision',
      'POST /api/marketplace/held-back/:name/review',
      'POST /api/marketplace/update-notices/skip',
      'POST /api/marketplace/packages/:name/check-files',
      'POST /api/marketplace/packages/:name/install',
      'POST /api/marketplace/packages/:name/keep-files',
      'POST /api/marketplace/packages/:name/previews',
      'POST /api/marketplace/packages/:name/reversal',
      'POST /api/marketplace/packages/:name/uninstall',
      'POST /api/marketplace/packages/:name/update-checks',
      'POST /api/marketplace/sources',
      'POST /api/marketplace/sources/refreshes',
      'POST /api/marketplace/updates',
      'DELETE /api/mcp-servers/:name',
      'PATCH /api/mcp-servers/:name',
      'POST /api/mcp-servers',
      'POST /api/mcp-servers/check-args',
      // Starts the server to read its tools, so it stays the hub's (DOR-4118).
      'POST /api/mcp-servers/:name/tools',
      'PUT /api/mcp-servers/:name',
      // One agent's own MCP servers (the capability mount): each runs or
      // changes what that agent's sessions start, so it is the hub's too.
      'DELETE /api/agents/:agentId/mcp-servers/:name',
      'PATCH /api/agents/:agentId/mcp-servers/:name',
      'POST /api/agents/:agentId/mcp-servers',
      'DELETE /api/agents/:agentId/mcp-servers/:name/enabled',
      'PUT /api/agents/:agentId/mcp-servers/:name/enabled',
      'POST /api/agents/:agentId/mcp-servers/:name/import',
      'POST /api/agents/:agentId/mcp-servers/:name/checks',
      'PUT /api/agents/:agentId/mcp-servers/:name/client',
      'POST /api/shapes/:name/applications',
      'POST /api/shapes/:name/fork',
      'POST /api/templates',
    ],
  ],
  [
    'who the agents are is the hub’s',
    [
      'DELETE /api/mesh/agents/:id',
      'DELETE /api/mesh/agents/:id/data',
      'DELETE /api/mesh/denied',
      'PATCH /api/agents/:agentId/permissions',
      'PUT /api/agents/:agentId/send-policy',
      'PATCH /api/agents/current',
      // Whether an agent is paused is the home's to say; an agent here asks its home.
      'POST /api/agents/:agentId/pause',
      'POST /api/agents/:agentId/resume',
      'PATCH /api/mesh/agents/:id',
      'POST /api/agents',
      'POST /api/agents/current/migrate-persona',
      'POST /api/mesh/agents',
      'POST /api/mesh/denied',
      'PUT /api/mesh/topology/access',
    ],
  ],
  [
    'settings are the hub’s',
    [
      'DELETE /api/config/backups/:name',
      'DELETE /api/profile/avatar',
      'DELETE /api/profile/identities/:authorId',
      'DELETE /api/push/subscriptions/:id',
      'PATCH /api/config',
      'PATCH /api/profile',
      'PATCH /api/config/backups/:name',
      'POST /api/config/mcp/reveal-token',
      'POST /api/config/mcp/rotate-token',
      'POST /api/onboarding/first-run',
      'POST /api/onboarding/welcome',
      'POST /api/profile/avatar',
      'POST /api/profile/identities/:authorId',
      'POST /api/push/subscriptions',
      'PUT /api/config/agents/defaultAgent',
      'PUT /api/heartbeats/triage-credits',
    ],
  ],
  [
    'a room’s members, settings, repo and watchers are a person’s',
    [
      'DELETE /api/rooms/:id/follow',
      'DELETE /api/rooms/:id/members/:authorId',
      'PATCH /api/rooms/:id',
      'PATCH /api/rooms/:id/members/:authorId',
      'PATCH /api/rooms/authors/:authorId/handle',
      'POST /api/rooms',
      'POST /api/rooms/:id/canvas/viewing',
      'POST /api/rooms/:id/follow/view',
      'POST /api/rooms/:id/holds/:authorId/promote',
      'POST /api/rooms/:id/members',
      'POST /api/rooms/:id/repo',
      'POST /api/rooms/:id/repo/main/repair',
      'POST /api/rooms/:id/repo/merge',
      'PUT /api/rooms/:id/canvas/documents/:documentId/diff',
      'PUT /api/rooms/:id/follow',
      'POST /api/rooms/:id/members/:authorId/reseat',
    ],
  ],
  [
    'schedules are the hub’s',
    [
      'ALL /api/tasks',
      'ALL /api/tasks/*',
      'DELETE /api/tasks/:id',
      'PATCH /api/tasks/:id',
      'POST /api/tasks',
      'POST /api/tasks/:id/approve-file',
      'POST /api/tasks/:id/connector-reads',
      'POST /api/tasks/:id/trigger',
      'POST /api/tasks/:id/undo-agent-mode',
      'PATCH /api/tasks/runs/:id',
    ],
  ],
  [
    'permissions and approvals are a person’s',
    [
      'POST /api/system/shell-check/continue',
      'PATCH /api/permissions/defaults',
      'POST /api/approvals/:id/ask-again',
      'POST /api/approvals/:id/decision',
      'POST /api/approvals/:id/dismiss-suggestion',
      'POST /api/permissions/history/:eventId/reversal',
      'POST /api/permissions/trusted-sources',
      'DELETE /api/permissions/trusted-sources/:entryId',
      'PUT /api/agents/:agentId/owner-made',
      'POST /api/permissions/owner-made/answer',
      'POST /api/permissions/owner-made/moved',
      // The Outside text switch (fewer-asks §7.1): a person's, never an agent's.
      'PUT /api/permissions/outside-text',
      'PUT /api/agents/:agentId/permissions/outside-text',
      // Undo of an agent's standing yes on a global MCP server (DOR-4118).
      'DELETE /api/mcp-servers/:name/allows',
      'PUT /api/permissions/preset',
      'PUT /api/canvas/docs/:id/routes/:routeId/grant',
      'POST /api/canvas/docs/:id/routes/:routeId/review',
      'DELETE /api/canvas/docs/:id/routes/:routeId/grant',
      'PATCH /api/canvas/docs/:id/work/:batchId',
      'POST /api/canvas/docs/:id/work/:batchId/replay',
    ],
  ],
  [
    'the waiting line of heavy jobs is a person’s to reorder (DOR-4209)',
    [
      'POST /api/system/load-gate/jobs/:jobId/front',
      'POST /api/system/load-gate/jobs/:jobId/let-through',
      'POST /api/system/load-gate/jobs/:jobId/urgent',
    ],
  ],
  [
    'runtime sign-ins are the hub’s',
    [
      'POST /api/runtimes/:type/credential',
      'POST /api/runtimes/:type/credential/checks',
      'POST /api/runtimes/:type/login',
      'POST /api/runtimes/claude-code/accounts/:id/usage-checks',
      'POST /api/runtimes/claude-code/accounts/found/dismiss',
      'POST /api/runtimes/claude-code/project-accounts/without-credits',
      'POST /api/runtimes/claude-code/provision',
      'POST /api/runtimes/codex/provision',
      'POST /api/runtimes/doe/credential',
      'POST /api/runtimes/opencode/ollama/provision',
      'POST /api/runtimes/opencode/ollama/pull',
      'POST /api/runtimes/opencode/openrouter/key',
      'POST /api/runtimes/opencode/openrouter/oauth-flows',
      'POST /api/runtimes/opencode/provider/credential',
      'POST /api/runtimes/opencode/provider/credential/checks',
      'POST /api/runtimes/opencode/provision',
      'PUT /api/runtimes/claude-code/accounts/:id/only-projects',
      'PUT /api/runtimes/claude-code/project-accounts',
      'PUT /api/runtimes/doe/inference',
      'PUT /api/runtimes/claude-code/accounts/:id/no-auto-move',
      'PUT /api/runtimes/claude-code/accounts/:id/agents-may-pick',
      'DELETE /api/runtimes/claude-code/signins/folders/:id',
      'DELETE /api/runtimes/claude-code/signins/organizations/:id',
      'PUT /api/runtimes/claude-code/signins/:id/confirmation',
      'POST /api/runtimes/claude-code/signins/folders',
      'POST /api/runtimes/claude-code/signins/organizations',
    ],
  ],
  [
    'person-only grant policy: an agent must never set or lift an exclusion (DOR-3961), turn writing back on (DOR-4794) or set an allowance (DOR-5645)',
    [
      'DELETE /api/connectors/connections/:connectionId/exclusions/:agentId',
      'PUT /api/connectors/connections/:connectionId/exclusions/:agentId',
      'PUT /api/connectors/connections/:connectionId/writes-back',
      'DELETE /api/connectors/connections/:connectionId/agent-allowances/:agentId',
      'PUT /api/connectors/connections/:connectionId/agent-allowances/:agentId',
    ],
  ],
  [
    'person-only Undo of an agent’s access change (spec agent-grant-autonomy); it can re-widen access',
    ['POST /api/connectors/access-changes/:changeId/reversal'],
  ],
];

/** The write methods an `ALL` route answers. */
const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;

/** One concrete request a census route serves: each parameter or wildcard filled in. */
function requestsFor(route: string): [method: string, path: string][] {
  const [method, pattern] = route.split(' ') as [string, string];
  const concrete = pattern
    .split('/')
    .map((segment) => (segment.startsWith(':') ? 'p1' : segment === '*' ? 'x' : segment))
    .join('/');
  return (method === 'ALL' ? WRITE_METHODS : [method]).map((m) => [m, concrete]);
}

const AS_AGENT = { host: '127.0.0.1:4242', 'x-dorkos-agent': 'agent-live' };
const refused = REFUSED.flatMap(([, routes]) => routes);
/** The write routes an agent computer serves, and every route the census names. */
const open = [...AGENT_COMPUTER_WRITES.keys(), ...OWN_AUTHORIZER.keys()];
const classified = [...open, ...refused];

beforeEach(() => {
  role.value = 'agent-computer';
});

describe('the write census', () => {
  it('classifies every write route exactly once', () => {
    const unclassified = WRITE_ROUTES.filter((route) => !classified.includes(route));
    // A new write route lands here: add it to AGENT_COMPUTER_WRITES with why an
    // agent needs it, or to REFUSED with why it is the hub's or a person's.
    expect(unclassified).toEqual([]);
    expect(classified.filter((route, i) => classified.indexOf(route) !== i)).toEqual([]);
  });

  it('names only routes the server serves', () => {
    expect(classified.filter((route) => !WRITE_ROUTES.includes(route))).toEqual([]);
  });

  it('keeps every person-only grant route refused, never open to agents', () => {
    for (const route of PERSON_ONLY_GRANTS) {
      expect(open, route).not.toContain(route);
      expect(refused, route).toContain(route);
    }
  });

  it('gives every open write a reason', () => {
    for (const [route, reason] of AGENT_COMPUTER_WRITES) expect(reason, route).not.toBe('');
  });
});

describe('the gate, asked about every write route', () => {
  it.each(open)('lets an agent %s', async (route) => {
    for (const [method, path] of requestsFor(route)) {
      const decision = await decideAgentComputerGate(method, path, AS_AGENT, resolveToken);
      expect(decision.allowed, `${method} ${path}`).toBe(true);
    }
  });

  it.each(refused)('refuses an agent %s', async (route) => {
    for (const [method, path] of requestsFor(route)) {
      const decision = await decideAgentComputerGate(method, path, AS_AGENT, resolveToken);
      expect(decision.allowed, `${method} ${path}`).toBe(false);
    }
  });

  it('refuses with one code, never asking again', async () => {
    expect(
      await decideAgentComputerGate('POST', '/api/relay/adapters', AS_AGENT, resolveToken)
    ).toEqual({
      allowed: false,
      refusal: {
        error: 'This is an agent computer. Only its hub makes this change.',
        code: 'AGENT_COMPUTER_HUB_OWNED',
      },
    });
  });

  it('refuses a write method it has never heard of, and no read', () => {
    expect(agentComputerRouteRefusal('PROPFIND', '/api/files')).not.toBeNull();
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      expect(agentComputerRouteRefusal(method, '/api/config'), method).toBeNull();
    }
  });

  it('refuses no write on another role', () => {
    for (const value of ['computer', 'hub'] as const) {
      role.value = value;
      for (const [method, path] of refused.flatMap(requestsFor)) {
        expect(agentComputerRouteRefusal(method, path), `${value} ${method} ${path}`).toBeNull();
      }
    }
  });
});

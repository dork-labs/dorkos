/**
 * The network level's one list (F4 part 3, DOR-2969): every refused route, for
 * every caller kind, with every way a router might spell its path, and the
 * surfaces a network sign-in keeps.
 */
import { describe, expect, it } from 'vitest';

import {
  matchNetworkRefusedRoute,
  NOT_FROM_NETWORK,
  NETWORK_REFUSED_ROUTES,
  networkLevelRefusal,
  type NetworkRefusedSurface,
} from '../sessions/network-level.js';
import type { RequestIngress } from '../../remote/ingress-mark.js';

/** One request each refused route must refuse: its method and path. */
const REFUSED: readonly [NetworkRefusedSurface, string, string][] = [
  ['host', 'POST', '/api/your-browser/profile-scans'],
  ['terminal', 'POST', '/api/terminal'],
  ['terminal', 'DELETE', '/api/terminal/term-1'],
  ['terminal', 'GET', '/api/terminal/term-1/socket'],
  ['file-writes', 'PUT', '/api/files/content'],
  ['file-writes', 'POST', '/api/files'],
  ['file-writes', 'DELETE', '/api/files'],
  ['file-writes', 'POST', '/api/files/rename'],
  ['file-writes', 'POST', '/api/files/copies'],
  ['file-writes', 'POST', '/api/files/reveal'],
  ['file-writes', 'PUT', '/api/rooms/r1/files/content'],
  ['file-writes', 'POST', '/api/rooms/r1/files'],
  ['file-writes', 'PATCH', '/api/rooms/r1/files'],
  ['file-writes', 'DELETE', '/api/rooms/r1/files'],
  ['file-writes', 'POST', '/api/rooms/r1/files/from-attachment'],
  ['file-writes', 'POST', '/api/canvas/docs/d1/file-saves/e1/recover'],
  ['api-keys', 'POST', '/api/auth/api-key/create'],
  ['api-keys', 'POST', '/api/auth/api-key/update'],
  ['api-keys', 'POST', '/api/auth/api-key/delete'],
  ['api-keys', 'GET', '/api/auth/api-key/list'],
  // A program is a key with its settings (DOR-5313).
  ['api-keys', 'POST', '/api/programs'],
  ['api-keys', 'GET', '/api/programs'],
  ['api-keys', 'PATCH', '/api/programs/key-1'],
  ['mcp', 'POST', '/mcp'],
  ['a2a', 'POST', '/a2a'],
  ['a2a', 'POST', '/a2a/agents/a1'],
  ['a2a', 'GET', '/a2a/agents/a1/card'],
  ['front-door', 'POST', '/api/remote-access/enrolment'],
  ['front-door', 'POST', '/api/remote-access/mode'],
  ['front-door', 'POST', '/api/remote-access/withdraw'],
  ['front-door', 'PUT', '/api/tunnel'],
  ['front-door', 'DELETE', '/api/tunnel'],
  ['front-door', 'POST', '/api/lan-access'],
  ['front-door', 'POST', '/api/session-relay/hub-link'],
  ['front-door', 'PATCH', '/api/session-relay/level'],
  ['front-door', 'DELETE', '/api/session-relay/hub-link'],
  ['front-door', 'POST', '/api/session-relay/passkeys/options'],
  ['front-door', 'POST', '/api/session-relay/passkeys/registrations'],
  ['front-door', 'DELETE', '/api/session-relay/passkeys/cred-1'],
  ['front-door', 'DELETE', '/api/session-relay/passkeys'],
  ['front-door', 'POST', '/api/runtimes/claude-code/credential'],
  ['front-door', 'POST', '/api/runtimes/codex/login'],
  ['front-door', 'POST', '/api/runtimes/opencode/openrouter/key'],
  ['front-door', 'POST', '/api/runtimes/opencode/provider/credential'],
  ['front-door', 'PUT', '/api/runtimes/doe/inference'],
  ['front-door', 'POST', '/api/marketplace/sources'],
  ['front-door', 'DELETE', '/api/marketplace/sources'],
  ['front-door', 'POST', '/api/extensions/trusted-sources'],
  ['front-door', 'DELETE', '/api/extensions/trusted-sources'],
  ['front-door', 'POST', '/api/auth/change-password'],
  ['front-door', 'POST', '/api/auth/set-password'],
  ['front-door', 'POST', '/api/auth/change-email'],
  ['host', 'GET', '/api/runtime-control/capabilities'],
  ['host', 'POST', '/api/admin/reset-tokens'],
  ['host', 'POST', '/api/admin/resets'],
  ['host', 'POST', '/api/admin/restart'],
  ['host', 'POST', '/api/harness/syncs'],
  ['host', 'POST', '/api/harness/adopt'],
  ['host', 'POST', '/api/workspaces'],
  ['host', 'POST', '/api/directory'],
  ['host', 'POST', '/api/extensions/rescans'],
  ['host', 'PUT', '/api/extensions/x1/enabled'],
  ['host', 'POST', '/api/extensions/x1/restart'],
  ['host', 'PUT', '/api/extensions/x1/run-approval'],
  // Removing an extension and forgetting what it was allowed (DOR-3541, DOR-3372).
  ['host', 'DELETE', '/api/extensions/x1/installation'],
  ['host', 'POST', '/api/extensions/x1/forget'],
  // Allowing a plugin's extensions as one set (DOR-3583).
  ['host', 'POST', '/api/extensions/approve-set'],
  ['host', 'PUT', '/api/extensions/x1/secrets/token'],
  ['host', 'PUT', '/api/extensions/x1/settings/mode'],
  ['host', 'POST', '/api/marketplace/packages/p1/install'],
  ['host', 'POST', '/api/marketplace/packages/p1/uninstall'],
  ['host', 'POST', '/api/marketplace/updates'],
  ['host', 'POST', '/api/marketplace/dev-links'],
  ['host', 'POST', '/api/marketplace/held-back/p1/decision'],
  ['host', 'POST', '/api/mcp-servers'],
  ['host', 'DELETE', '/api/mcp-servers/github'],
  ['host', 'POST', '/api/shapes/s1/applications'],
  ['host', 'DELETE', '/api/workspaces/w1'],
  ['host', 'POST', '/api/agents'],
  ['host', 'POST', '/api/agents/current/migrate-persona'],
  ['host', 'POST', '/api/templates'],
  ['host', 'DELETE', '/api/templates/t1'],
  ['host', 'POST', '/api/mesh/agents'],
  ['host', 'DELETE', '/api/mesh/agents/a1/data'],
  ['host', 'PUT', '/api/mesh/topology/access'],
  ['front-door', 'POST', '/api/cloud/link-flows'],
  ['front-door', 'DELETE', '/api/cloud/account-link'],
  ['front-door', 'POST', '/api/relay/adapters'],
  ['front-door', 'PATCH', '/api/relay/adapters/a1/config'],
  ['front-door', 'POST', '/api/relay/bindings'],
  // Changing and widening a chat route (A1 ruling R6): refused before the mount, as before.
  ['front-door', 'PATCH', '/api/relay/bindings/b1'],
  ['front-door', 'POST', '/api/relay/bindings/widenings'],
  ['front-door', 'POST', '/api/relay/unclaimed-chats/c1/binding'],
  ['front-door', 'POST', '/api/connectors/connections'],
  ['front-door', 'POST', '/api/connectors/executions'],
  ['front-door', 'POST', '/api/connectors/agent-requests/r1/decision'],
  ['file-writes', 'POST', '/api/rooms/r1/repo/merge'],
  ['file-writes', 'PUT', '/api/rooms/r1/canvas/d1/diff'],
  ['file-writes', 'POST', '/api/diff/revert'],
  ['api-keys', 'POST', '/api/config/mcp/reveal-token'],
  ['api-keys', 'POST', '/api/config/mcp/rotate-token'],
  ['front-door', 'PUT', '/api/connectors/providers/composio/credential'],
  ['publishing', 'POST', '/api/pages/p1/versions'],
  ['host', 'POST', '/api/agents/agent-1/todo-promises'],
  ['sign-out-all', 'DELETE', '/api/devices/sessions'],
  ['sign-out-all', 'POST', '/api/auth/revoke-sessions'],
  ['sign-out-all', 'POST', '/api/auth/revoke-other-sessions'],
  ['front-door', 'GET', '/api/devices/sign-in-requests'],
  ['front-door', 'POST', '/api/devices/sign-in-requests/abc/decision'],
  ['front-door', 'PUT', '/api/devices/sessions/abc/runs-agents'],
  ['front-door', 'GET', '/api/owner-factors'],
  ['front-door', 'POST', '/api/owner-factors/passkeys/options'],
  ['spending', 'PUT', '/api/community-connections/c_123/teammate-spend'],
  ['spending', 'PUT', '/api/connectors/spending/limit'],
  ['spending', 'PUT', '/api/connectors/spending/prices/tavily'],
  ['work-queue', 'PATCH', '/api/agents/a_123/work-queue'],
  ['work-queue', 'POST', '/api/agents/a_123/work-queue/items'],
  ['work-queue', 'PUT', '/api/agents/a_123/work-queue/order'],
  ['work-queue', 'DELETE', '/api/agents/a_123/work-queue/items/i_1'],
  ['work-queue', 'PATCH', '/api/agents/a_123/work-queue/items/i_1'],
  ['work-queue', 'PUT', '/api/work-queues/stopped'],
];

/** What a network sign-in keeps: chat, reading, and approvals. */
const ALLOWED: readonly [string, string][] = [
  ['POST', '/api/sessions/s1/messages'],
  ['GET', '/api/sessions/s1/events'],
  ['GET', '/api/sessions'],
  ['POST', '/api/rooms/r1/messages'],
  ['POST', '/api/rooms/r1/attachments'],
  ['POST', '/api/uploads'],
  ['POST', '/api/approvals/a1/decide'],
  ['GET', '/api/files/content'],
  ['GET', '/api/files/tree'],
  ['GET', '/api/rooms/r1/files'],
  ['GET', '/api/rooms/r1/files/content'],
  ['GET', '/api/remote-access/report'],
  ['GET', '/api/tunnel/status'],
  ['GET', '/api/lan-access'],
  ['GET', '/api/community-connections/c_123/teammate-spend'],
  ['GET', '/api/session-relay/status'],
  ['GET', '/api/runtimes/opencode/provider'],
  ['GET', '/api/marketplace/sources'],
  ['GET', '/api/devices/sessions'],
  ['DELETE', '/api/devices/sessions/d1'],
  ['PATCH', '/api/config'],
  ['POST', '/api/auth/sign-out'],
  ['GET', '/api/auth/get-session'],
  ['POST', '/api/auth/sign-in/email'],
  ['GET', '/api/terminals-guide'],
  ['GET', '/api/filesystem'],
  ['POST', '/api/workspaces/ports'],
  ['POST', '/api/workspaces/w1/pin'],
  ['POST', '/api/mesh/agents/a1/heartbeat'],
  ['POST', '/api/relay/messages'],
  ['DELETE', '/api/connectors/holds/h1'],
  ['DELETE', '/api/cloud/link-flows/current'],
  ['POST', '/api/agents/lookups'],
  ['POST', '/api/extensions/cwd-changed'],
  ['PUT', '/api/extensions/x1/data'],
  ['POST', '/api/marketplace/packages/p1/previews'],
  ['GET', '/api/mcp-servers'],
  ['GET', '/api/extensions'],
  ['GET', '/api/harness/status'],
];

const NETWORK = {
  headers: { host: '192.168.1.20:4243' },
  peerAddress: '192.168.1.31',
  ingress: 'lan' as const,
};

/** A caller's facts, with any extra headers. */
function via(ingress: RequestIngress, headers: Record<string, string> = {}) {
  const host = ingress === 'lan' ? NETWORK.headers.host : 'localhost:4242';
  const peer = ingress === 'lan' ? NETWORK.peerAddress : '127.0.0.1';
  return { headers: { host, ...headers }, peerAddress: peer, ingress };
}

describe('the network level', () => {
  it('has a refused request for every route in the list, so the list cannot grow untested', () => {
    NETWORK_REFUSED_ROUTES.forEach((route, index) => {
      const covered = REFUSED.some(
        ([, method, path]) => matchNetworkRefusedRoute(method, [path], false) === route
      );
      expect(covered, `route ${index} (${route.surface}, ${route.pattern})`).toBe(true);
    });
  });

  it.each(REFUSED)('refuses %s: %s %s over the network', (surface, method, path) => {
    const refusal = networkLevelRefusal({ method, paths: [path], facts: via('lan') });
    expect(refusal).toMatchObject({ status: 403, code: NOT_FROM_NETWORK, surface });
    expect(refusal!.error).toMatch(/[.]$/);
  });

  it.each(REFUSED)('lets %s through from every other route: %s %s', (_surface, method, path) => {
    for (const ingress of ['direct', 'own-tunnel', 'managed', 'relay'] as const) {
      expect(networkLevelRefusal({ method, paths: [path], facts: via(ingress) }), ingress).toBe(
        undefined
      );
    }
  });

  it.each(ALLOWED)('keeps %s %s for a network sign-in', (method, path) => {
    expect(networkLevelRefusal({ method, paths: [path], facts: via('lan') })).toBe(undefined);
  });

  it('refuses every spelling a lenient router might accept', () => {
    for (const path of [
      '/API/Terminal',
      '/api//terminal',
      '/api/terminal/',
      '/api/terminal?cwd=/tmp',
      '/api/auth/API-KEY/list',
    ]) {
      expect(
        networkLevelRefusal({ method: 'POST', paths: [path], facts: via('lan') }),
        path
      ).toMatchObject({
        code: NOT_FROM_NETWORK,
      });
    }
  });

  it('refuses when any spelling of the path matches, the decoded one included', () => {
    const refusal = networkLevelRefusal({
      method: 'POST',
      paths: ['/api/%74erminal', '/api/terminal'],
      facts: via('lan'),
    });
    expect(refusal).toMatchObject({ surface: 'terminal' });
  });

  it('leaves /mcp and A2A to their own key, and refuses them by cookie alone', () => {
    for (const path of ['/mcp', '/a2a', '/a2a/agents/a1']) {
      const bearer = via('lan', { authorization: 'Bearer key' });
      expect(networkLevelRefusal({ method: 'POST', paths: [path], facts: bearer })).toBe(undefined);
      // A bearer riding beside a session cookie is no key-only request.
      const both = via('lan', {
        authorization: 'Bearer x',
        cookie: 'better-auth.session_token=x',
      });
      expect(networkLevelRefusal({ method: 'POST', paths: [path], facts: both })).toMatchObject({
        code: NOT_FROM_NETWORK,
      });
      const cookie = via('lan', { cookie: 'better-auth.session_token=x' });
      expect(networkLevelRefusal({ method: 'POST', paths: [path], facts: cookie })).toMatchObject({
        code: NOT_FROM_NETWORK,
      });
    }
  });

  it('holds an API key on the network listener to the same level everywhere else', () => {
    const key = via('lan', { authorization: 'Bearer key' });
    expect(
      networkLevelRefusal({ method: 'POST', paths: ['/api/terminal'], facts: key })
    ).toMatchObject({
      code: NOT_FROM_NETWORK,
    });
  });

  it('never refuses a read of a write-only rule', () => {
    for (const route of NETWORK_REFUSED_ROUTES.filter((r) => r.methods === 'writes')) {
      const sample = REFUSED.find(([, m, p]) => matchNetworkRefusedRoute(m, [p], false) === route)!;
      for (const method of ['GET', 'HEAD', 'OPTIONS']) {
        expect(matchNetworkRefusedRoute(method, [sample[2]], false)).not.toBe(route);
      }
    }
  });

  // DOR-4982 batch 1 renamed these paths: each new one answers the network exactly as the old one did.
  it.each([
    [undefined, 'GET /api/audit/verify', 'GET /api/audit/integrity'],
    [undefined, 'GET /api/documents/resolve', 'GET /api/documents/lookup'],
    [undefined, 'GET /api/projects/resolve', 'GET /api/projects/lookup'],
    [undefined, 'GET /api/workspaces/scan', 'GET /api/workspaces/disk-checkouts'],
    [
      undefined,
      'GET /api/hub/computers/c/sessions/s/stream',
      'GET /api/hub/computers/c/sessions/s/events',
    ],
    [undefined, 'PATCH /api/notifications/n/read', 'PATCH /api/notifications/n'],
    [undefined, 'POST /api/notifications/read-all', 'PATCH /api/notifications'],
    [undefined, 'POST /api/config/backups/b.db/move', 'PATCH /api/config/backups/b.db'],
    [undefined, 'POST /api/tasks/runs/r/cancel', 'PATCH /api/tasks/runs/r'],
    [undefined, 'POST /api/sessions/s/continue/cancel', 'DELETE /api/sessions/s/continue'],
    [undefined, 'POST /api/todo-promises/p/confirm', 'PUT /api/todo-promises/p/confirmation'],
    [undefined, 'POST /api/workbench/probe', 'POST /api/workbench/port-checks'],
    [
      'work-queue',
      'POST /api/agents/a/work-queue/items/i/requeue',
      'PATCH /api/agents/a/work-queue/items/i',
    ],
    ['work-queue', 'PUT /api/work-queues/stop', 'PUT /api/work-queues/stopped'],
    // Batch 3. Approvals, canvas routes and permission reversals keep their own
    // the network checks in the route; the central list answers them as it did before.
    [undefined, 'POST /api/approvals/a/grant', 'POST /api/approvals/a/decision'],
    [undefined, 'POST /api/approvals/a/deny', 'POST /api/approvals/a/decision'],
    [
      'front-door',
      'POST /api/devices/sign-in-requests/r/approve',
      'POST /api/devices/sign-in-requests/r/decision',
    ],
    [
      'front-door',
      'POST /api/devices/sign-in-requests/r/decline',
      'POST /api/devices/sign-in-requests/r/decision',
    ],
    [
      undefined,
      'POST /api/canvas/docs/d/routes/r/approve',
      'PUT /api/canvas/docs/d/routes/r/grant',
    ],
    [
      undefined,
      'POST /api/canvas/docs/d/routes/r/revoke',
      'DELETE /api/canvas/docs/d/routes/r/grant',
    ],
    [undefined, 'POST /api/canvas/docs/d/work/b/clear', 'PATCH /api/canvas/docs/d/work/b'],
    [
      undefined,
      'POST /api/connectors/mini-app-access/m/revoke',
      'DELETE /api/connectors/mini-app-access/m',
    ],
    [
      'front-door',
      'POST /api/connectors/access-changes/c/undo',
      'POST /api/connectors/access-changes/c/reversal',
    ],
    [undefined, 'POST /api/permissions/history/e/undo', 'POST /api/permissions/history/e/reversal'],
    // DOR-4982 batch 3: every answer to a chat goes through one door.
    [undefined, 'POST /api/sessions/s/approve', 'POST /api/sessions/s/answers'],
    [undefined, 'POST /api/sessions/s/deny', 'POST /api/sessions/s/answers'],
    [undefined, 'POST /api/sessions/s/batch-approve', 'POST /api/sessions/s/answers'],
    [undefined, 'POST /api/sessions/s/batch-deny', 'POST /api/sessions/s/answers'],
    [undefined, 'POST /api/sessions/s/submit-answers', 'POST /api/sessions/s/answers'],
    [undefined, 'POST /api/sessions/s/submit-elicitation', 'POST /api/sessions/s/answers'],
  ])('answers the network with %s for %s and its rename %s', (surface, before, after) => {
    const match = (line: string) => {
      const [method, path] = line.split(' ') as [string, string];
      return matchNetworkRefusedRoute(method, [path], false);
    };
    expect(match(before)?.surface).toBe(surface);
    expect(match(after)).toBe(match(before));
  });

  // DOR-4982 batch 2. Each renamed write answers the network exactly as its old path did. The
  // old paths are gone from the list, so each is read against its rule as it stood.
  const BEFORE_BATCH_2: readonly [RegExp, NetworkRefusedSurface][] = [
    [/^\/api\/your-browser\/scan$/, 'host'],
    [
      /^\/api\/(?:harness\/(?:sync|adopt)|workspaces|directory|agents|agents\/create|agents\/current\/migrate-persona)$/,
      'host',
    ],
    [
      /^\/api\/marketplace\/(?:packages\/[^/]+\/(?:install|uninstall|update|keep-files)|held-back\/[^/]+\/decision|updates|dev-links)(?:\/|$)/,
      'host',
    ],
    [/^\/api\/shapes\/[^/]+\/apply$/, 'host'],
    [/^\/api\/(?:marketplace\/sources|extensions\/trusted-sources)(?:\/|$)/, 'front-door'],
    [/^\/api\/(?:templates(?:\/|$)|mesh\/(?!agents\/[^/]+\/heartbeat$))/, 'host'],
    [/^\/api\/rooms\/[^/]+\/files(?:\/|$)/, 'file-writes'],
  ];
  const beforeBatch2 = (method: string, path: string) =>
    ['GET', 'HEAD', 'OPTIONS'].includes(method)
      ? undefined
      : BEFORE_BATCH_2.find(([pattern]) => pattern.test(path))?.[1];
  it.each([
    ['host', 'POST /api/harness/sync', 'POST /api/harness/syncs'],
    ['host', 'POST /api/shapes/s/apply', 'POST /api/shapes/s/applications'],
    ['host', 'POST /api/your-browser/scan', 'POST /api/your-browser/profile-scans'],
    [
      'host',
      'POST /api/marketplace/packages/p/update',
      'POST /api/marketplace/packages/p/update-checks',
    ],
    ['host', 'POST /api/marketplace/dev-links/preview', 'POST /api/marketplace/dev-links/previews'],
    ['host', 'POST /api/marketplace/dev-links/p/unlink', 'DELETE /api/marketplace/dev-links/p'],
    [
      'front-door',
      'POST /api/marketplace/sources/s/refresh',
      'POST /api/marketplace/sources/refreshes',
    ],
    [
      'front-door',
      'POST /api/marketplace/sources/refresh',
      'POST /api/marketplace/sources/refreshes',
    ],
    ['host', 'POST /api/mesh/deny', 'POST /api/mesh/denied'],
    // A5: the create door moved onto the collection the in-place create left.
    ['host', 'POST /api/agents/create', 'POST /api/agents'],
    ['host', 'POST /api/mesh/discover', 'POST /api/discovery/scans'],
    [undefined, 'POST /api/discovery/scan', 'POST /api/discovery/scans'],
    [undefined, 'GET /api/rooms/r/export', 'GET /api/rooms/r/history'],
    ['file-writes', 'POST /api/rooms/r/files/upload', 'POST /api/rooms/r/files'],
    ['file-writes', 'POST /api/rooms/r/files/move', 'PATCH /api/rooms/r/files'],
    ['file-writes', 'POST /api/rooms/r/files/delete', 'DELETE /api/rooms/r/files'],
  ])('answered the network with %s for %s, as its rename %s answers', (surface, before, after) => {
    const [oldMethod, oldPath] = before.split(' ') as [string, string];
    const [newMethod, newPath] = after.split(' ') as [string, string];
    expect(beforeBatch2(oldMethod, oldPath)).toBe(surface);
    // Folded into the discovery stream, the old Mesh scan's door is the one place a
    // path's answer moves: it is the same scan the stream already ran from the network.
    const now = matchNetworkRefusedRoute(newMethod, [newPath], false)?.surface;
    expect(now).toBe(before === 'POST /api/mesh/discover' ? undefined : surface);
  });

  it('refuses nothing new after the batch 2 edits', () => {
    for (const [method, path] of [
      ['POST', '/api/harness/adopt'],
      ['POST', '/api/agents'],
      ['POST', '/api/marketplace/packages/p/install'],
      ['POST', '/api/marketplace/packages/p/keep-files'],
      ['POST', '/api/shapes/s/fork'],
      ['GET', '/api/harness/status'],
    ] as const) {
      expect(matchNetworkRefusedRoute(method, [path], false)?.surface).toBe(
        beforeBatch2(method, path)
      );
    }
  });

  // DOR-4982 batch 4. Each rename answers the network as its old path did, read against the
  // list as it stood: two rules named old paths (extensions, unclaimed chats); the
  // tunnel, runtimes, relay and connectors rules are prefixes and did not change.
  const OLD_RULES: Record<string, RegExp> = {
    [String.raw`^\/api\/extensions\/(?:rescans|approve-set|[^/]+\/(?:enabled|init-server|restart|run-approval|dismiss-approval|installation|forget|move-out|secrets|settings|project-settings|room-access|forward-agents|forward\/pending))(?:\/|$)`]:
      /^\/api\/extensions\/(?:reload|approve-set|[^/]+\/(?:enable|disable|init-server|restart|approve|revoke|dismiss-approval|remove|forget|move-out|secrets|settings|project-settings|room-access|forward-agents|forward\/pending))(?:\/|$)/,
    [String.raw`^\/api\/relay\/(?:adapters|bindings|endpoints|unclaimed-chats\/[^/]+\/binding)(?:\/|$)`]:
      /^\/api\/relay\/(?:adapters|bindings|endpoints|unclaimed-chats\/[^/]+\/claim)(?:\/|$)/,
  };
  const BEFORE_BATCH_4 = NETWORK_REFUSED_ROUTES.map((route) => ({
    ...route,
    pattern: OLD_RULES[route.pattern.source] ?? route.pattern,
  }));
  it('reads the two edited rules', () => {
    const sources = NETWORK_REFUSED_ROUTES.map((route) => route.pattern.source);
    for (const source of Object.keys(OLD_RULES)) {
      expect(sources).toContain(source);
    }
  });
  const beforeBatch4 = (line: string) => {
    const [method, path] = line.split(' ') as [string, string];
    const write = !['GET', 'HEAD', 'OPTIONS'].includes(method);
    return BEFORE_BATCH_4.find(
      (route) =>
        (route.methods === 'all' || (route.methods === 'writes' ? write : method === 'DELETE')) &&
        route.pattern.test(path)
    )?.surface;
  };
  const nowAnswer = (line: string) => {
    const [method, path] = line.split(' ') as [string, string];
    return matchNetworkRefusedRoute(method, [path], false)?.surface;
  };
  it.each([
    ['host', 'POST /api/extensions/x1/enable', 'PUT /api/extensions/x1/enabled'],
    ['host', 'POST /api/extensions/x1/disable', 'DELETE /api/extensions/x1/enabled'],
    ['host', 'POST /api/extensions/x1/approve', 'PUT /api/extensions/x1/run-approval'],
    ['host', 'POST /api/extensions/x1/revoke', 'DELETE /api/extensions/x1/run-approval'],
    ['host', 'POST /api/extensions/x1/remove', 'DELETE /api/extensions/x1/installation'],
    ['host', 'POST /api/extensions/reload', 'POST /api/extensions/rescans'],
    [
      'front-door',
      'POST /api/connectors/reconciliation/apply',
      'POST /api/connectors/reconciliation/revisions',
    ],
    ['front-door', 'POST /api/relay/adapters/a1/enable', 'PUT /api/relay/adapters/a1/enabled'],
    ['front-door', 'POST /api/relay/adapters/a1/disable', 'DELETE /api/relay/adapters/a1/enabled'],
    ['front-door', 'POST /api/relay/adapters/test', 'POST /api/relay/adapters/config-tests'],
    ['front-door', 'POST /api/relay/bindings/b1/move', 'PATCH /api/relay/bindings/b1'],
    [
      'front-door',
      'POST /api/relay/unclaimed-chats/c1/claim',
      'POST /api/relay/unclaimed-chats/c1/binding',
    ],
    [
      'front-door',
      'POST /api/runtimes/claude-code/accounts/a1/probe',
      'POST /api/runtimes/claude-code/accounts/a1/usage-checks',
    ],
    [
      'front-door',
      'POST /api/runtimes/claude-code/signins/a1/accept',
      'PUT /api/runtimes/claude-code/signins/a1/confirmation',
    ],
    [
      'front-door',
      'POST /api/runtimes/opencode/openrouter/oauth/start',
      'POST /api/runtimes/opencode/openrouter/oauth-flows',
    ],
    ['front-door', 'POST /api/tunnel/start', 'PUT /api/tunnel'],
    ['front-door', 'POST /api/tunnel/stop', 'DELETE /api/tunnel'],
  ])('answered the network with %s for %s, as %s answers now', (surface, before, after) => {
    expect(beforeBatch4(before)).toBe(surface);
    expect(nowAnswer(after)).toBe(surface);
  });

  it('refuses nothing new after the batch 4 edits', () => {
    for (const line of [
      'POST /api/extensions/cwd-changed',
      'PUT /api/extensions/x1/data',
      'PUT /api/extensions/x1/prefs',
      'GET /api/extensions/x1/bundle',
      'POST /api/extensions/trusted-sources',
      'DELETE /api/extensions/trusted-sources',
      'POST /api/extensions/approve-set',
      'POST /api/extensions/x1/dismiss-approval',
      'POST /api/relay/unclaimed-chats/c1/ignore',
      'POST /api/relay/messages',
      'GET /api/tunnel/status',
    ]) {
      expect(nowAnswer(line)).toBe(beforeBatch4(line));
    }
  });

  it('writes every reason as one short plain sentence', () => {
    for (const route of NETWORK_REFUSED_ROUTES) {
      expect(route.reason).toMatch(/^[A-Z].*\.$/);
      expect(route.reason.split(/\s+/).length).toBeLessThanOrEqual(15);
      expect(route.reason).not.toMatch(/\bwe\b/i);
    }
  });
});

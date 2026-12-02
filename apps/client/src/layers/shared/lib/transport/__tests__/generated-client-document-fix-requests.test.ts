/**
 * The calls that moved onto the generated API client once the API document
 * described their routes (DOR-5473) send the requests their hand-written calls
 * did: method, URL and body, JSON typing and the cookie. Where the client was
 * the wrong side, the change is noted on the pin.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createConnectorMethods } from '../connector-methods';
import { createGlobalMcpMethods } from '../global-mcp-methods';
import { createLocalBrowserMethods } from '../local-browser-methods';
import { createMarketplaceMethods } from '../marketplace-methods';
import { createMeshMethods } from '../mesh-methods';
import { createRelayMethods } from '../relay-methods';
import { createRemoteAccessMethods } from '../remote-access-methods';
import { createSessionMethods } from '../session-methods';
import { createSignInLandingMethods } from '../sign-in-landing-methods';
import { createSystemMethods } from '../system-methods';
import { createTasksMethods } from '../task-methods';
import { createWorkspaceMethods } from '../workspace-methods';
import { answer } from './request-stub';

afterEach(() => vi.unstubAllGlobals());

const conn = createConnectorMethods('/api');
const globalMcp = createGlobalMcpMethods('/api');
const remote = createRemoteAccessMethods('/api');
const landings = createSignInLandingMethods('/api');
const workspaces = createWorkspaceMethods('/api');
const browser = createLocalBrowserMethods('/api', () => 'window-1');
const market = createMarketplaceMethods('/api');
const mesh = createMeshMethods('/api');
const relay = createRelayMethods('/api', () => 'window-1');
const chats = createSessionMethods('/api', () => 'window-1', new Map(), new Map());
const system = createSystemMethods('/api');
const tasks = createTasksMethods('/api');
const S = '/api/sessions/s1';
const doe = {
  source: 'api-key',
  provider: 'p',
  protocol: 'anthropic-messages',
  endpoint: 'https://example.test',
  model: 'm',
  contextWindow: 1,
  maxOutputTokens: 1,
} as const;

const sent: Record<string, () => Promise<unknown>> = {
  [`GET ${S}?cwd=%2Fp`]: () => chats.getSession('s1', '/p'),
  [`GET ${S}`]: () => chats.getSession('s1'),
  [`GET ${S}/tasks?cwd=%2Fp`]: () => chats.getTasks('s1', '/p'),
  [`PATCH ${S}?cwd=%2Fp {"model":"m"}`]: () => chats.updateSession('s1', { model: 'm' }, '/p'),
  'POST /api/local-browser/profiles/p%201/agents?sessionId=c1 {"agentId":"a"}': () =>
    browser.bindLocalBrowserProfile('p 1', 'a', 'c1'),
  // The route reads no chat, so the chat is no longer sent.
  'DELETE /api/local-browser/profiles/p%201/agents/a%201': () =>
    browser.unbindLocalBrowserProfile('p 1', 'a 1'),
  'GET /api/relay/messages?subject=s&status=failed&cursor=c&limit=5': () =>
    relay.listRelayMessages({ subject: 's', status: 'failed', cursor: 'c', limit: 5 }),
  'GET /api/relay/messages': () => relay.listRelayMessages(),
  'POST /api/relay/endpoints {"subject":"relay.x"}': () => relay.registerRelayEndpoint('relay.x'),
  'GET /api/relay/metrics': () => relay.getRelayMetrics(),
  'GET /api/relay/dead-letters?endpointHash=h': () =>
    relay.listRelayDeadLetters({ endpointHash: 'h' }),
  'POST /api/relay/adapters/config-tests {"type":"telegram","config":{"token":"x"}}': () =>
    relay.testRelayAdapterConnection('telegram', { token: 'x' }),
  'PATCH /api/relay/bindings/b%2F1 {"label":"x"}': () => relay.updateBinding('b/1', { label: 'x' }),
  [`POST /api/runtimes/doe/credential {"inference":${JSON.stringify(doe)},"secret":"k"}`]: () =>
    system.storeDoeCredential(doe, 'k'),
  'POST /api/runtimes/a%2Fb/credential {"secret":"k"}': () =>
    system.storeRuntimeCredential('a/b', 'k'),
  'POST /api/runtimes/opencode/provider/credential {"providerId":"p","secret":"k","baseURL":null}':
    () => system.storeProviderCredential('p', 'k'),
  'POST /api/runtimes/opencode/openrouter/key {"key":"k"}': () => system.storeOpenRouterKey('k'),
  'POST /api/tasks/t%201/undo-agent-mode {"notificationId":"n1"}': () =>
    tasks.undoAgentTaskMode('t 1', 'n1'),
  // The route reads no filter, so none is sent.
  'GET /api/marketplace/packages?limit=200': () => market.listMarketplacePackages(),
  'POST /api/agents {"name":"a","directory":"/p"}': () =>
    mesh.createAgent({ name: 'a', directory: '/p' }),
  'GET /api/mesh/agents/paths': () => mesh.listMeshAgentPaths(),
  // The defaulted fields stay out: the route fills them in.
  'POST /api/tasks {"name":"n","description":"d","prompt":"p","target":"global"}': () =>
    tasks.createTask({ name: 'n', description: 'd', prompt: 'p', target: 'global' }),
  'POST /api/relay/bindings {"adapterId":"ad","agentId":"a"}': () =>
    relay.createBinding({ adapterId: 'ad', agentId: 'a' }),
  'POST /api/runtimes/opencode/openrouter/oauth-flows': () => system.startOpenRouterOAuth(),
  'PUT /api/tunnel': () => system.startTunnel(),
  // The routes read no body, so these no longer send a `{}` one.
  'POST /api/connectors/connections/c%2F1/pause': () => conn.pauseConnectorConnection('c/1'),
  'POST /api/connectors/connections/c%2F1/resume': () => conn.resumeConnectorConnection('c/1'),
  'DELETE /api/connectors/connections/c%2F1/listing': () => conn.removeConnectorConnection('c/1'),
  'POST /api/connectors/access-changes/x%2F1/reversal': () => conn.undoAccessChange('x/1'),
  // Host settings and sign-in (DOR-4978 B11). Three paths name a thing now, not an action.
  'GET /api/config': () => system.getConfig(),
  'DELETE /api/tunnel': () => system.stopTunnel(),
  'GET /api/mcp-config?path=%2Fmy+repo': () => system.getMcpConfig('/my repo'),
  'GET /api/mcp-config?path=%2Fp&runtime=codex': () =>
    system.getMcpConfig('/p', { runtime: 'codex' }),
  'PATCH /api/mcp-servers/a%2Fb {"enabled":false}': () =>
    globalMcp.patchGlobalMcpServer('a/b', { enabled: false }),
  'POST /api/remote-access/closures': () => remote.closeRemoteAccess(),
  'POST /api/remote-access/withdraw': () => remote.withdrawRemoteAccess(),
  'GET /api/sign-in-landings/l%2F1': () => landings.getSignInLanding('l/1'),
  // The route reads no body, so this no longer sends a `{}` one.
  'POST /api/sign-in-landings/l%2F1/retries': () => landings.retrySignIn('l/1'),
  'GET /api/workspaces/lookup?path=%2Fmy+repo': () => workspaces.resolveWorkspace('/my repo'),
};

describe('calls the API document now describes', () => {
  it.each(Object.entries(sent))('%s', async (request, call) => {
    const fetchMock = answer({});
    // `{}` may not parse as the method's answer; only the request matters here.
    await call().catch(() => undefined);
    const [url, init] = fetchMock.mock.calls[0]!;
    const headers = new Headers(init?.headers);
    const body = init?.body === undefined ? '' : ` ${String(init.body)}`;
    expect(`${init?.method ?? 'GET'} ${String(url)}${body}`).toBe(request);
    expect(headers.get('X-Client-Id')).toBeNull();
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(init?.credentials).toBe('include');
  });
});

it('reads the next marketplace page at its cursor', async () => {
  const fetchMock = vi.fn(async (url: unknown) =>
    Response.json({ packages: [], nextCursor: String(url).includes('cursor') ? null : 'c' })
  );
  vi.stubGlobal('fetch', fetchMock);
  await market.listMarketplacePackages();
  expect(String(fetchMock.mock.calls[1]![0])).toBe('/api/marketplace/packages?cursor=c&limit=200');
});

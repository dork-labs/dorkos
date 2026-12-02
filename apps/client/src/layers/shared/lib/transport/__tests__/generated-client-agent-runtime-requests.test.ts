/**
 * The agent, mesh, runtime, connector-request and feedback calls that moved
 * onto the generated API client once the API document described their routes
 * (DOR-4978 batch B12) send the requests their hand-written calls did: method,
 * URL and body, JSON typing and the cookie. Three paths were renamed in the same
 * change (`/agents/lookups`, and `credential/checks` twice); the pins hold the
 * new names.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createConnectorMethods } from '../connector-methods';
import { createFeedbackMethods } from '../feedback-methods';
import { createInstructionsMethods } from '../instructions-methods';
import { createMeshMethods } from '../mesh-methods';
import { createSystemMethods } from '../system-methods';
import { answer } from './request-stub';

afterEach(() => vi.unstubAllGlobals());

const conn = createConnectorMethods('/api');
const feedback = createFeedbackMethods('/api');
const told = createInstructionsMethods('/api');
const mesh = createMeshMethods('/api');
const system = createSystemMethods('/api');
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
  // What was not chosen stays out of the query.
  'GET /api/agent-instructions': () => told.getAgentInstructionsTemplate({}),
  'GET /api/agent-instructions?runtime=codex&place=room&level=ask': () =>
    told.getAgentInstructionsTemplate({ runtime: 'codex', place: 'room', level: 'ask' }),
  'GET /api/agents/a%201/instructions?level=act': () =>
    told.getAgentInstructionsPreview('a 1', { level: 'act' }),
  'POST /api/agents/lookups {"paths":["/p"]}': () => mesh.resolveAgents(['/p']),
  // A space in the folder now goes as `+`, which the route reads as a space.
  'PATCH /api/agents/current?path=%2Fp+a {"name":"n"}': () =>
    mesh.updateAgentByPath('/p a', { name: 'n' }),
  'GET /api/mesh/agents/a%2F1/access': () => mesh.getMeshAgentAccess('a/1'),
  'GET /api/mesh/agents/a%2F1/health': () => mesh.getMeshAgentHealth('a/1'),
  'POST /api/mesh/agents/a1/heartbeat {}': () => mesh.sendMeshHeartbeat('a1'),
  'POST /api/mesh/agents/a1/heartbeat {"event":"e"}': () => mesh.sendMeshHeartbeat('a1', 'e'),
  // The list's paged reads are pinned in `connector-resource-methods.test.ts`.
  'GET /api/connectors/agent-requests/r%2F1': () => conn.getConnectorAgentRequest('r/1'),
  'POST /api/feedback {"kind":"bug","message":"m"}': () =>
    feedback.sendFeedback({ kind: 'bug', message: 'm' }),
  'GET /api/feedback/mine': () => feedback.listMyFeedback(),
  'GET /api/feedback/room-transcript?roomId=r1': () => feedback.previewRoomTranscript('r1'),
  [`PUT /api/runtimes/doe/inference ${JSON.stringify(doe)}`]: () => system.setDoeInference(doe),
  'GET /api/runtimes/doe/credits-models?protocol=anthropic-messages': () =>
    system.getDoeCreditsModels('anthropic-messages'),
  'GET /api/runtimes/opencode/ollama': () => system.detectOllama(),
  'GET /api/runtimes/opencode/ollama/models': () => system.getOllamaModelCatalog(),
  // A null key is left out: the route then tries the saved one.
  'POST /api/runtimes/opencode/provider/credential/checks {"providerId":"p","baseURL":null}': () =>
    system.checkProviderCredential('p', null),
  'POST /api/runtimes/opencode/provider/credential/checks {"providerId":"p","secret":"k","baseURL":"https://x.test"}':
    () => system.checkProviderCredential('p', 'k', 'https://x.test'),
  'POST /api/runtimes/a%2Fb/credential/checks {}': () => system.checkRuntimeCredential('a/b', null),
  'POST /api/runtimes/codex/credential/checks {"secret":"k"}': () =>
    system.checkRuntimeCredential('codex', 'k'),
};

describe('agent, runtime and feedback calls on the generated client', () => {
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

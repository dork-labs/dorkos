/**
 * `agent_send`, `runs_get` and `runs_halt` on the outside MCP server (spec
 * `send-to-an-agent` §4.7, §9.4, §12.3, D11): projected from the same
 * capabilities as the HTTP doors, with `context.caller` from the `/mcp` gate's
 * decision and from nothing a tool argument says. P1, P38 and P39 through MCP,
 * P27 and P31, P11's read after the wait, and P52's approved retry. Real SQLite, the real run record
 * and the real `/mcp` endpoint over HTTP; only the credential check before it is
 * stood in for.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Hono } from 'hono';
import type { AddressInfo } from 'node:net';
import { noopLogger } from '@dorkos/shared/logger';
import { honoListener, swappableServer } from '@dorkos/test-utils/listening-server';
import type { ApiEnv } from '../../../../http/api-chain.js';
import { apiRequestBody } from '../../../../http/request-body.js';
import { keyUser } from '../../../../lib/program-reach/__tests__/program-fixture.js';
import { createMcpEndpoint } from '../../../../routes/mcp.js';
import type { AgentToolDeps } from '../../../core/agent-tool-kit/agent-tool-kit.js';
import { composeRegistry, type CapabilityRegistry } from '../../../core/capabilities/index.js';
import { capabilitiesForMcpServer } from '../../../core/capabilities/mcp-projection.js';
import { createExternalMcpServer } from '../../../core/mcp-server.js';
import { createRunFactsSink } from '../../run-facts-sink.js';
import { runDoorCapabilities } from '../run-doors.js';
import { agentSendDomain } from '../send-capability.js';
import { AGENT_SEND_SOURCE, sendStartKey } from '../send-keys.js';
import { AGENT, OWNER, runRow, sendWorld, type SendWorld } from './send-fixture.js';

const KEY = 'key-build-bot';
const OTHER_KEY = 'key-docs-bot';
const SEND_IDS = ['agent.send', 'runs.get', 'runs.halt'];

let world: SendWorld;
let registry: CapabilityRegistry;
const clients: Client[] = [];

beforeEach(() => {
  world = sendWorld([{ id: KEY }, { id: OTHER_KEY }]);
  registry = composeRegistry(
    [agentSendDomain, { name: 'runs', capabilities: runDoorCapabilities }],
    { logger: noopLogger, directSendDeps: world.deps }
  );
});

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

const target = swappableServer();

/** The real endpoint, behind a stand-in for the credential check: the bearer names a key. */
function mountMcp(): URL {
  const app = new Hono<ApiEnv>();
  app.use(apiRequestBody());
  app.use(async (c, next) => {
    const key = c.req.header('authorization')?.replace(/^Bearer /u, '');
    if (key) c.set('user', keyUser(key));
    await next();
  });
  const deps = { defaultCwd: '/nowhere', dorkHome: '/nowhere' } as unknown as AgentToolDeps;
  app.route(
    '/mcp',
    createMcpEndpoint((caller) =>
      createExternalMcpServer(deps, undefined, registry, caller.identity, caller)
    )
  );
  const { port } = target.mount(honoListener(app)).address() as AddressInfo;
  return new URL(`http://localhost:${port}/mcp`);
}

/** An MCP client that holds `key`, or no credential. */
async function clientFor(key?: string): Promise<Client> {
  const client = new Client({ name: 'mcp-doors-test', version: '1.0.0' });
  const headers: Record<string, string> = key ? { Authorization: `Bearer ${key}` } : {};
  await client.connect(new StreamableHTTPClientTransport(mountMcp(), { requestInit: { headers } }));
  clients.push(client);
  return client;
}

/** One tool call: its JSON answer, and whether it was an error. */
async function tool(client: Client, name: string, args: Record<string, unknown>) {
  const result = (await client.callTool({ name, arguments: args })) as {
    content: { text: string }[];
    isError?: boolean;
  };
  const text = result.content[0]?.text ?? '';
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = { text };
  }
  return { body, isError: result.isError === true };
}

/** End a run's turn with the agent's reply in its chat's history. */
function endRun(runId: string, reply: string): void {
  const run = world.record.port.get(runId)!;
  const { report } = createRunFactsSink(world.record.store);
  const base = { runId, sessionId: run.sessionId, runtime: 'claude-code', runtimeTurnRef: 1 };
  report({ kind: 'started', ...base, openedBy: 'caller' });
  const at = world.record.port.get(runId)!.startedAt!;
  // The chat's history is the runtime's transcript: the one edge stood in for.
  Object.assign(world.deps, {
    chatHistory: async () => [{ id: 'a1', role: 'assistant', content: reply, timestamp: at }],
  });
  report({ kind: 'ended', runId, ending: 'completed' });
}

describe('the send doors on /mcp', () => {
  it('lists all three on the outside server and none in a chat (P31)', () => {
    const ids = (server: 'external' | 'in-session') =>
      capabilitiesForMcpServer(registry, server).map((capability) => capability.id);
    expect(ids('external')).toEqual(expect.arrayContaining(SEND_IDS));
    expect(ids('in-session').filter((id) => SEND_IDS.includes(id))).toEqual([]);
  });

  it('sends, reads and stops as the program the gate named (P1, P38)', async () => {
    const bot = await clientFor(KEY);
    const sent = await tool(bot, 'agent_send', {
      to: AGENT,
      words: 'Draft the release notes.',
      conversationKey: 'release',
      idempotencyKey: 'notes-1',
    });
    expect(sent.isError).toBe(false);
    const runId = sent.body.runId as string;
    expect(sent.body.caller).toMatchObject({ kind: 'program', name: `Bot ${KEY}` });
    expect(runRow(world.db, runId).origin).toMatchObject({
      kind: 'direct-send',
      caller: 'program',
    });
    expect(world.store.ofRun(runId)?.caller.key).toBe(`program:${KEY}`);

    const read = await tool(bot, 'runs_get', { runId });
    expect(read.body).toMatchObject({ runId, status: 'queued' });

    const other = await clientFor(OTHER_KEY);
    const refused = await tool(other, 'runs_halt', { runId });
    expect(refused.isError).toBe(true);
    expect(refused.body.error).toBe('No run you can read has that id.');

    const stopped = await tool(bot, 'runs_halt', { runId });
    expect(stopped.body).toMatchObject({ stopped: true, status: 'cancelled' });
  });

  it('takes the caller from the gate, never from the arguments (P39)', async () => {
    const nobody = await clientFor();
    const unnamed = await tool(nobody, 'agent_send', { to: AGENT, words: 'Hello.' });
    expect(unnamed.isError).toBe(true);
    expect(unnamed.body.code).toBe('CALLER_UNIDENTIFIED');

    const forged = await tool(nobody, 'agent_send', {
      to: AGENT,
      words: 'Hello.',
      caller: { kind: 'program', accountId: OWNER, keyId: KEY },
    });
    expect(forged.isError).toBe(true);
    expect(world.record.store.frozen.openRunIdsFromSource(AGENT_SEND_SOURCE)).toEqual([]);
  });

  it('answers the reply inside the wait, and "Still running" past it (P27)', async () => {
    const bot = await clientFor(KEY);
    const slow = await tool(bot, 'agent_send', {
      to: AGENT,
      words: 'Audit the whole repo.',
      waitSeconds: 1,
    });
    expect(slow.body).toMatchObject({
      status: 'queued',
      note: 'Still running. Read it later with runs_get.',
    });
    expect(slow.body.reply).toBeUndefined();
    const slowRun = slow.body.runId as string;
    endRun(slowRun, 'The audit is done.');
    const later = await tool(bot, 'runs_get', { runId: slowRun });
    expect(later.body.reply).toMatchObject({ text: 'The audit is done.' });

    const fast = tool(bot, 'agent_send', {
      to: AGENT,
      words: 'Say hi.',
      idempotencyKey: 'hi-1',
      waitSeconds: 30,
    });
    const started = () => world.record.store.findByStartKey(sendStartKey(`program:${KEY}`, 'hi-1'));
    await vi.waitFor(() => expect(started()).toBeDefined());
    endRun(started()!.id, 'Hi from Owl.');
    const answer = await fast;
    expect(answer.body.reply).toMatchObject({ text: 'Hi from Owl.' });
    expect(answer.body.note).toBeUndefined();
  });
});

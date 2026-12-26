/**
 * A caller bound to its own chats, through the real endpoint, server and
 * registry gate (spec `send-to-an-agent` §8.7, DOR-5325). Only the credential
 * check in front, the chats and the stop are stood in for.
 *
 * @vitest-environment node
 */
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import { createTestDb } from '@dorkos/test-utils/db';
import { honoListener, swappableServer } from '@dorkos/test-utils/listening-server';
import type { ApiEnv } from '../../../../http/api-chain.js';
import { apiRequestBody } from '../../../../http/request-body.js';
import {
  installPrograms,
  keyUser,
} from '../../../../lib/program-reach/__tests__/program-fixture.js';
import { installProgramReach } from '../../../../lib/program-reach/program-reach.js';
import { createMcpEndpoint } from '../../../../routes/mcp.js';
import { auditDomain } from '../../../record/audit/audit-capabilities.js';
import { AuditLog } from '../../../record/audit/audit-log.js';
import type { AgentToolDeps } from '../../agent-tool-kit/agent-tool-kit.js';
import { composeRegistry, defineCapability } from '../../capabilities/index.js';
import { createExternalMcpServer } from '../../mcp-server.js';

const KEY_CHAT = '11111111-1111-4111-8111-111111111111';
const PEER_CHAT = '22222222-2222-4222-8222-222222222222';
const NO_CHAT = '33333333-3333-4333-8333-333333333333';
const site = swappableServer();
const clients: Client[] = [];

/** The chats the stop below ran on. */
const stopped: string[] = [];

/** The real audit tools over a made-up chat each, and a made-up write. */
const log = new AuditLog(createTestDb());
for (const sessionId of [KEY_CHAT, PEER_CHAT]) {
  log.record({
    actor: { accountId: 'agent-1', kind: 'agent', name: 'Made-up agent' },
    source: { surface: 'runtime-tool', sessionId },
    action: 'runtime.tool_used',
    operation: 'execute',
    outcome: 'ok',
    summary: 'Ran a tool',
  });
}
const registry = composeRegistry(
  [
    auditDomain,
    {
      name: 'sessions',
      capabilities: [
        defineCapability({
          id: 'sessions.interrupt',
          title: 'Stop a chat',
          description: 'A made-up stop.',
          // A read by tier, so only the seats decide here; levels have their own tests.
          tier: 'observe',
          area: null,
          areaNote: 'a test',
          input: z.object({ id: z.string() }),
          output: z.object({ ok: z.boolean() }),
          surfaces: { mcp: { toolName: 'interrupt', servers: ['external'] } },
          invoke: async (_deps, { id }) => {
            stopped.push(id);
            return { ok: true };
          },
        }),
      ],
    },
  ],
  {
    logger: noopLogger,
    auditDeps: {
      log,
      sessionVisibilities: (ids) => new Map(ids.map((id) => [id, 'space' as const])),
      readTranscript: async () => ({
        total: 1,
        messages: [{ id: 'm1', role: 'user', content: 'made-up words' }],
      }),
    },
  }
);

beforeEach(() => {
  stopped.length = 0;
  installPrograms(
    [
      { id: 'key-own', row: { reach: 'own' } },
      { id: 'key-all', row: { reach: 'all' } },
    ],
    [
      { callerKey: 'program:key-own', sessionId: KEY_CHAT },
      { callerKey: 'peer:local-token', sessionId: PEER_CHAT },
    ]
  );
  const app = new Hono<ApiEnv>();
  app.use(apiRequestBody());
  app.use(async (c, next) => {
    const who = c.req.header('authorization')!.replace('Bearer ', '');
    if (who === 'peer') c.set('mcpPeer', 'local-token');
    else c.set('user', keyUser(who));
    await next();
  });
  const deps = { defaultCwd: '/nowhere', dorkHome: '/nowhere' } as unknown as AgentToolDeps;
  app.route(
    '/mcp',
    createMcpEndpoint((caller) =>
      createExternalMcpServer(
        deps,
        undefined,
        registry,
        caller.identity,
        caller,
        caller.agentIdentityPresented,
        undefined,
        caller.seatScope
      )
    )
  );
  site.mount(honoListener(app));
});
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  installProgramReach(null);
});

/** What one caller gets from one tool. */
async function call(who: string, name: string, args: object): Promise<unknown> {
  const client = new Client({ name: 'program-seats-test', version: '1.0.0' });
  clients.push(client);
  const { port } = site.server.address() as AddressInfo;
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${who}` } },
    })
  );
  const answer = (await client.callTool({ name, arguments: { ...args } })) as {
    content: { text: string }[];
  };
  return JSON.parse(answer.content[0]!.text);
}
const read = (who: string, sessionId: string) => call(who, 'transcript_read', { sessionId });
/** The chats whose rows the audit log shows this caller. */
const logged = async (who: string) => {
  const { events } = (await call(who, 'audit_query', {})) as {
    events: { source: { sessionId?: string } }[];
  };
  return events.map((event) => event.source.sessionId).filter(Boolean);
};
const stop = (who: string, id: string) => call(who, 'interrupt', { id });

describe.each([
  ['a key with own reach', 'key-own', KEY_CHAT, PEER_CHAT],
  ['a peer', 'peer', PEER_CHAT, KEY_CHAT],
])('%s', (_name, who, mine, other) => {
  it('reads its own chat, and any other as missing', async () => {
    expect(await read(who, mine)).toMatchObject({ messages: [{ content: 'made-up words' }] });
    expect(await read(who, other)).toMatchObject({ code: 'NOT_FOUND' });
    expect(await read(who, other)).toEqual(await read(who, NO_CHAT));
  });

  it('finds only its own chat in the log', async () => {
    expect(await logged(who)).toEqual([mine]);
  });

  it('stops its own chat, and any other answers as missing', async () => {
    expect(await stop(who, mine)).toEqual({ ok: true });
    expect(await stop(who, other)).toMatchObject({ code: 'SESSION_NOT_FOUND' });
    expect(await stop(who, other)).toEqual(await stop(who, NO_CHAT));
    expect(stopped).toEqual([mine]);
  });
});

it('a key with all reach keeps both', async () => {
  expect((await logged('key-all')).sort()).toEqual([KEY_CHAT, PEER_CHAT]);
  for (const chat of [KEY_CHAT, PEER_CHAT]) {
    expect(await read('key-all', chat)).toMatchObject({ messages: [{ content: 'made-up words' }] });
    expect(await stop('key-all', chat)).toEqual({ ok: true });
  }
  expect(stopped).toEqual([KEY_CHAT, PEER_CHAT]);
});

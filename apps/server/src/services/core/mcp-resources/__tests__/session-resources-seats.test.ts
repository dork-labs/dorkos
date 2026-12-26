/**
 * `dorkos://sessions` and `dorkos://sessions/{id}` on the outside MCP server
 * for a seat-bound caller (spec `send-to-an-agent` §8.7, DOR-5325): a key
 * reaches its own chats only, so the list holds only its seated chats and a
 * read of any other answers exactly as a chat that does not exist.
 *
 * @vitest-environment node
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AgentToolDeps } from '../../agent-tool-kit/agent-tool-kit.js';
import { createExternalMcpServer } from '../../mcp-server.js';
import {
  installProgramReach,
  mcpSeatScopeOf,
} from '../../../../lib/program-reach/program-reach.js';
import { installPrograms } from '../../../../lib/program-reach/__tests__/program-fixture.js';

afterEach(() => installProgramReach(null));

const OWN = '00000000-0000-4000-8000-00000000d001';
const OTHER = '00000000-0000-4000-8000-00000000d002';
const NOWHERE = '00000000-0000-4000-8000-00000000d003';
const CHATS = [OWN, OTHER];

/** A runtime that holds both chats. */
function makeDeps(): AgentToolDeps {
  const at = '2026-12-01T00:00:00.000Z';
  const session = (id: string) => ({ id, title: id, cwd: '/tmp/p', updatedAt: at });
  const runtime = {
    type: 'claude-code',
    listSessions: async () => CHATS.map(session),
    getInternalSessionId: () => undefined,
    getSession: async (_dir: string, id: string) => (CHATS.includes(id) ? session(id) : null),
  };
  return {
    defaultCwd: '/tmp/p',
    runtimeRegistry: {
      listRuntimes: () => [runtime],
      resolveForSession: async () => runtime,
    } as unknown as AgentToolDeps['runtimeRegistry'],
  } as AgentToolDeps;
}

/** Read one resource through the protocol; a refusal comes back as its message. */
async function read(server: McpServer, uri: string): Promise<unknown> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'seats-test', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const result = await client.readResource({ uri });
    const [block] = result.contents;
    return JSON.parse(block && 'text' in block ? block.text : '');
  } catch (err) {
    return (err as Error).message;
  } finally {
    await client.close();
  }
}

/** Install a key with this reach, seated in `OWN`; returns a reader over a fresh server. */
function readerFor(reach: 'own' | 'all'): (uri: string) => Promise<unknown> {
  installPrograms(
    [{ id: 'key-1', row: { reach } }],
    [{ callerKey: 'program:key-1', sessionId: OWN }]
  );
  const scope = mcpSeatScopeOf({ keyId: 'key-1' });
  const server = () =>
    createExternalMcpServer(
      makeDeps(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      scope
    );
  // A server connects once, so each read gets its own, as each `/mcp` request does.
  return (uri) => read(server(), uri);
}

describe('session resources for a key', () => {
  it('a key with own reach lists and reads its own chats only', async () => {
    const read = readerFor('own');
    const list = (await read('dorkos://sessions')) as { sessions: { id: string }[] };
    expect(list.sessions.map((s) => s.id)).toEqual([OWN]);
    expect(await read(`dorkos://sessions/${OWN}`)).toMatchObject({ id: OWN });
    const unseated = await read(`dorkos://sessions/${OTHER}`);
    const missing = await read(`dorkos://sessions/${NOWHERE}`);
    expect(unseated).toBe(String(missing).replace(NOWHERE, OTHER));
  });

  it('a key with all reach lists every chat', async () => {
    const list = (await readerFor('all')('dorkos://sessions')) as { sessions: { id: string }[] };
    expect(list.sessions.map((s) => s.id)).toEqual(CHATS);
  });
});

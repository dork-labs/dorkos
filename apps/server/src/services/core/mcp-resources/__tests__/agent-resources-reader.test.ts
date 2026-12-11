/**
 * `dorkos://agents` and `dorkos://agents/{id}` answer each reader by the
 * registry's own rule (DOR-5300), on both MCP servers: an agent reading
 * ANOTHER agent gets none of its private fields, and an agent reading itself
 * and the person get every field. Real servers, asked over the protocol.
 *
 * @vitest-environment node
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { noopLogger } from '@dorkos/shared/logger';

import type { AgentToolDeps } from '../../agent-tool-kit/agent-tool-kit.js';
import type { AgentHome, AgentIdentity } from '../../agent-identity/index.js';
import { composeDorkOsToolServer } from '../../../../startup/agent-tool-reach/in-session-tools.js';
import { createExternalMcpServer } from '../../mcp-server.js';
import { composeDorkOsCapabilityRegistry } from '../../self-description/dorkos-registry.js';
import { createCoreToolReach } from '../../../../startup/agent-tool-reach/core-tool-reach.js';

const PRIVATE = ['persona', 'conventions', 'permissions', 'mcpServers', 'workspace'];

let root: string;
let scoutHome: string;
let deps: AgentToolDeps;
type Agent = Record<string, unknown> & { id: string; projectPath: string };
let SCOUT: Agent;
let RANGER: Agent;

beforeAll(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'agent-resources-')));
  scoutHome = path.join(root, 'scout');
  await mkdir(scoutHome);
  const whole = (id: string, name: string): Agent => ({
    id,
    name,
    runtime: 'claude-code',
    capabilities: [],
    behavior: { responseMode: 'always' },
    registeredAt: '2026-11-01T00:00:00.000Z',
    registeredBy: 'test',
    persona: `${name}’s instructions.`,
    conventions: { soul: true, nope: true },
    permissions: { areas: { agents: 'allowed' } },
    mcpServers: [],
    workspace: { mode: 'home' },
    projectPath: path.join(root, name),
  });
  SCOUT = whole('01JXSC0VT00000000000000000', 'scout');
  RANGER = whole('01JXRANGER0000000000000000', 'ranger');
  const agents = [SCOUT, RANGER];
  deps = {
    transcriptReader: {
      listSessions: async () => [],
    } as unknown as AgentToolDeps['transcriptReader'],
    defaultCwd: root,
    coreReach: createCoreToolReach(),
    meshCore: {
      list: () => agents,
      get: (id: string) => agents.find((a) => a.id === id),
      getSubjectByPath: () => undefined,
      listWithPaths: () => agents.map(({ id, name, projectPath }) => ({ id, name, projectPath })),
    } as unknown as AgentToolDeps['meshCore'],
  } as AgentToolDeps;
});

afterAll(() => rm(root, { recursive: true, force: true }));

/** Scout and Ranger as `server` hands them out, through both resources. */
async function readBoth(server: McpServer) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'agent-resources-reader', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const read = async (uri: string) =>
      JSON.parse(
        String(((await client.readResource({ uri })).contents[0] as { text?: string })?.text)
      );
    const list = (await read('dorkos://agents')).agents as Agent[];
    return {
      listed: {
        scout: list.find((a) => a.id === SCOUT.id)!,
        ranger: list.find((a) => a.id === RANGER.id)!,
      },
      one: {
        scout: (await read(`dorkos://agents/${SCOUT.id}`)) as Agent,
        ranger: (await read(`dorkos://agents/${RANGER.id}`)) as Agent,
      },
    };
  } finally {
    await client.close();
  }
}

/** Each server, as Scout or as the person. */
const SERVERS: Array<[string, (asScout: boolean) => McpServer]> = [
  [
    'the in-session server',
    (asScout) =>
      composeDorkOsToolServer(
        deps,
        undefined,
        undefined,
        undefined,
        composeDorkOsCapabilityRegistry({ logger: noopLogger, operatorDeps: deps }),
        new Set(),
        asScout ? { kind: 'home', home: scoutHome as AgentHome, via: 'exact' } : { kind: 'none' }
      ).instance,
  ],
  [
    'the /mcp server',
    (asScout) =>
      createExternalMcpServer(
        deps,
        undefined,
        undefined,
        asScout
          ? ({
              agentPath: scoutHome,
              displayName: 'Scout',
              createdAt: '2026-11-01',
            } as AgentIdentity)
          : undefined
      ),
  ],
];

describe.each(SERVERS)('%s', (_name, serve) => {
  it('leaves out another agent’s private fields, and keeps the agent’s own', async () => {
    const { listed, one } = await readBoth(serve(true));
    for (const read of [listed, one]) {
      expect(read.ranger.name).toBe('ranger');
      for (const field of PRIVATE) expect(read.ranger).not.toHaveProperty(field);
      expect(read.scout).toMatchObject({ persona: SCOUT.persona, conventions: SCOUT.conventions });
    }
  });

  it('gives the person every field', async () => {
    const { listed, one } = await readBoth(serve(false));
    for (const read of [listed, one]) {
      expect(read.ranger).toMatchObject({
        persona: RANGER.persona,
        conventions: RANGER.conventions,
        permissions: RANGER.permissions,
      });
    }
  });
});

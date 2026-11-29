/**
 * `get_agent` reads like `agent.current` (C9b): an agent reading another
 * agent's home gets the file without the fields that read leaves out; the
 * agent reading its own home, through a symlink too, and the person, get all
 * of it. On both MCP servers.
 *
 * @module services/core/operator/agent-tools/__tests__/core-get-agent-reader
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import type { AgentToolDeps } from '../../../agent-tool-kit/agent-tool-kit.js';
import { composeRegistry } from '../../../capabilities/registry.js';
import { invokeCapabilityAsMcpResult } from '../../../capabilities/mcp-projection.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../agent-identity/__tests__/agent-home-fixture.js';
import { createCoreToolReach } from '../../../../../startup/agent-tool-reach/core-tool-reach.js';
import { coreAgentToolsDomain } from '../core-agent-capabilities.js';

let root: string;
let ana: string;
let anaLink: string;

beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'get-agent-reader-')));
  ana = path.join(root, 'ana');
  mkdirSync(path.join(ana, '.dork'), { recursive: true });
  writeFileSync(
    path.join(ana, '.dork', 'agent.json'),
    JSON.stringify({
      id: '01JX4MP1E0000000000000ANA0',
      name: 'ana',
      runtime: 'claude-code',
      registeredAt: '2026-11-01T00:00:00.000Z',
      registeredBy: 'test',
      persona: 'Ana keeps the books.',
      conventions: { soul: true, nope: true },
      permissions: { actions: { tasks_delete: 'blocked' } },
    })
  );
  anaLink = path.join(root, 'ana-link');
  symlinkSync(ana, anaLink);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => registerTestHomes([ana]));
afterEach(() => clearTestHomes());

const registry = () =>
  composeRegistry([coreAgentToolsDomain], {
    logger: noopLogger,
    operatorDeps: {
      transcriptReader: { listSessions: async () => [] },
      defaultCwd: '/tmp/get-agent',
      dorkHome: '/tmp/get-agent-home',
      coreReach: createCoreToolReach(),
    } as unknown as AgentToolDeps,
  });

const identityAt = (agentPath: string) => ({
  agentPath,
  displayName: path.basename(agentPath),
  createdAt: '2026-11-01T00:00:00.000Z',
});

/** What `get_agent` answers for Ana's home, read by `caller` over `server`. */
async function readAna(
  caller: { identity?: ReturnType<typeof identityAt>; agentIdentityPresented?: true },
  server: 'in-session' | 'external'
) {
  const result = await invokeCapabilityAsMcpResult(
    registry(),
    'operator.get_agent',
    { cwd: ana },
    { ...caller, mcpServer: server }
  );
  return result.structuredContent as { agent: Record<string, unknown> | null };
}

describe.each(['in-session', 'external'] as const)('get_agent on %s', (server) => {
  it('gives another agent the file without persona, conventions or permissions', async () => {
    const { agent } = await readAna({ identity: identityAt(path.join(root, 'bea')) }, server);
    expect(agent).toMatchObject({ name: 'ana' });
    expect(agent).not.toHaveProperty('persona');
    expect(agent).not.toHaveProperty('conventions');
    expect(agent).not.toHaveProperty('permissions');
  });

  it('gives an agent presenting a token DorkOS cannot resolve the same reduced file', async () => {
    const { agent } = await readAna({ agentIdentityPresented: true }, server);
    expect(agent).not.toHaveProperty('persona');
  });

  it('gives the agent reading its own home the full file', async () => {
    const { agent } = await readAna({ identity: identityAt(ana) }, server);
    expect(agent).toMatchObject({ persona: 'Ana keeps the books.' });
    expect(agent).toHaveProperty('permissions');
  });

  it('counts its own home reached through a symlink as its own', async () => {
    const { agent } = await readAna({ identity: identityAt(anaLink) }, server);
    expect(agent).toMatchObject({ persona: 'Ana keeps the books.' });
  });

  it('gives the person the full file', async () => {
    const { agent } = await readAna({}, server);
    expect(agent).toMatchObject({ persona: 'Ana keeps the books.' });
    expect(agent).toHaveProperty('conventions');
  });
});

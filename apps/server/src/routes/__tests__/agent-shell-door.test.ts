/**
 * The `agent-shell` door fact (DOR-5645): a command in an agent's shell on this computer passes;
 * anything a browser page, another computer or a program key could send does not.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../../env.js';
import type { RequestFacts } from '../../http/request-facts.js';
import { initConfigManager } from '../../services/core/config-manager.js';
import { z } from 'zod';
import { noopLogger } from '@dorkos/shared/logger';
import { composeRegistry, defineCapability } from '../../services/core/capabilities/index.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { capabilityRequestFacts } from '../capability-dispatch.js';
import { isAgentShellDoor } from '../agent-shell-door.js';
import { linearQueryCapabilitySpec } from '../../services/connectors/execution/linear-query/linear-query-capability.js';

let home: string;
beforeAll(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-agent-shell-door-')));
  initConfigManager(home);
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

/** A request a shell command on this computer sends, with some facts replaced. */
function facts(
  headers: Record<string, string> = {},
  over: Partial<RequestFacts> = {}
): RequestFacts {
  return {
    headers: {
      host: `localhost:${env.DORKOS_PORT}`,
      'x-dorkos-agent': 'made-up-token',
      ...headers,
    },
    peerAddress: '127.0.0.1',
    forwardedAddress: '127.0.0.1',
    connectionEncrypted: false,
    method: 'POST',
    ingress: 'direct',
    user: undefined,
    agentIdentity: undefined,
    ...over,
  };
}

describe('the agent-shell door', () => {
  it('passes a plain request from this computer carrying only the agent header', () => {
    expect(isAgentShellDoor(facts())).toBe(true);
    expect(capabilityRequestFacts(facts()).agentShellDoor).toBe(true);
  });

  it.each([
    ['a cookie', facts({ cookie: 'theme=dark' })],
    ['an Origin', facts({ origin: `http://localhost:${env.DORKOS_PORT}` })],
    ['a Sec-Fetch-Site', facts({ 'sec-fetch-site': 'same-origin' })],
    ['an API key', facts({ 'x-api-key': 'made-up-key' })],
    ['a bearer', facts({ authorization: 'Bearer made-up-bearer' })],
    ['another computer', facts({}, { peerAddress: '192.0.2.10', forwardedAddress: '192.0.2.10' })],
    ['the network listener', facts({}, { ingress: 'lan' })],
    ['the own tunnel', facts({}, { ingress: 'own-tunnel' })],
    ['managed remote access', facts({}, { ingress: 'managed' })],
  ])('refuses a request with %s', (_name, request) => {
    expect(isAgentShellDoor(request)).toBe(false);
  });
});

describe('the generic invoke route', () => {
  it('answers an agent-shell door as an id no capability has, so its own path is the only way in', async () => {
    const door = defineCapability({
      id: 'testbar.agent_shell',
      title: 'Barred',
      description: 'Behind the agent-shell bar.',
      tier: 'observe',
      area: null,
      areaNote: 'a test',
      input: z.object({}).strict(),
      output: z.unknown(),
      surfaces: {
        http: { method: 'post', path: '/api/testbar/agent-shell', callerBar: 'agent-shell' },
      },
      invoke: async () => 'ran',
    });
    const registry = composeRegistry([{ name: 'testbar', capabilities: [door] }], {
      logger: noopLogger,
    });
    const routes = createCapabilitiesInvokeRoutes(registry);
    const response = await routes.request('/testbar.agent_shell/invoke', { method: 'POST' });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: 'unknown_capability' });
  });

  it('answers the checked Linear query as an id no capability has: only the shell read door runs it', async () => {
    const registry = composeRegistry(
      [
        {
          name: 'connectors',
          capabilities: [defineCapability(linearQueryCapabilitySpec({ markRead: () => {} }))],
        },
      ],
      { logger: noopLogger }
    );
    const routes = createCapabilitiesInvokeRoutes(registry);
    const response = await routes.request('/connectors.execute_linear_query/invoke', {
      method: 'POST',
      body: JSON.stringify({ connectionId: 'c1', linearQuery: { document: '{ viewer { id } }' } }),
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: 'unknown_capability' });
  });
});

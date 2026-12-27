/**
 * @vitest-environment node
 *
 * An agent whose access is turned off is refused before anyone is asked: no
 * card, and nothing runs. Plain reads still answer.
 *
 * The real routes, a real key, the real definitions and the real gate. Only the
 * handlers and the connected-app preflight are stand-ins.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { PROGRAM_LEVELS } from '@dorkos/shared/program-schemas';
import type { PermissionPreset } from '@dorkos/shared/permissions';
import type { StreamEvent } from '@dorkos/shared/types';
import { createTestDb } from '@dorkos/test-utils/db';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import type { AgentToolDeps } from '../../services/core/agent-tool-kit/agent-tool-kit.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import {
  composeRegistry,
  initPermissionGate,
  resetPermissionGate,
} from '../../services/core/capabilities/index.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../services/core/capabilities/tier-enforcement.js';
import { createExternalMcpServer } from '../../services/core/mcp-server.js';
import { composeCapabilityRegistryForDocs } from '../../services/core/self-description/dorkos-registry.js';
import {
  countWhileRunning,
  resetLiveOutsiderTurns,
} from '../../services/core/turn-power/live-outsider-turns.js';
import { createCapabilityAuthorityBinding } from '../../services/connectors/principal/capability-authority-binding.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createMcpRoutes } from '../mcp.js';
import { ANA_PATH, roomAuthorInstall } from './room-author-harness.js';
import { toolCall } from './room-capabilities-unverified-agent.fixtures.js';

const install = roomAuthorInstall(() => []);

const APP_ACTION = {
  connectionId: 'connection-1',
  operationRevisionId: 'revision-1',
  arguments: {},
};
const NOTE = { action: 'add', text: 'Invoices go out on Fridays.' };
const TURN_DOWN = { patch: { telemetry: { usage: false } } };

const ACT = 'memory.write';
const DESTRUCTIVE = 'connectors.execute_destructive';
const APP_READ = 'connectors.execute_read';
const APP_WRITE = 'connectors.execute_write';
const SETTINGS = 'operator.config_patch';

let ran: string[];
/** Whether the connected-app action costs money and needs a yes. */
let paid: boolean;
let preset: PermissionPreset;
let approvals: ApprovalService;

const preflight = async () => ({
  authorityBinding: createCapabilityAuthorityBinding({
    digest: 'digest-1',
    ownerKind: 'local_install',
    ownerId: 'install-1',
    connectionId: APP_ACTION.connectionId,
    operationRevisionId: APP_ACTION.operationRevisionId,
  }),
  ...(paid
    ? {
        spend: {
          kind: 'ask' as const,
          reason: 'no-limit' as const,
          card: {
            priceMicro: null,
            priceSource: null,
            limitMicro: null,
            leftMicro: null,
            currency: 'USD' as const,
          },
        },
      }
    : {}),
});

beforeAll(() => {
  const defined = composeCapabilityRegistryForDocs();
  const registry = composeRegistry(
    [ACT, DESTRUCTIVE, APP_READ, APP_WRITE, SETTINGS].map((id) => ({
      name: id.split('.')[0]!,
      capabilities: [
        {
          ...defined.get(id)!,
          ...(id.startsWith('connectors.') ? { preflight, cancelWindow: undefined } : {}),
          invoke: async () => {
            ran.push(id);
            return { ok: true };
          },
        },
      ],
    })),
    { logger: noopLogger }
  );
  install.serve([
    {
      path: '/mcp',
      routes: createMcpRoutes((caller) =>
        createExternalMcpServer(
          { defaultCwd: '/tmp/test', dorkHome: '/tmp/test-home' } as AgentToolDeps,
          undefined,
          registry,
          caller.identity,
          caller,
          caller.agentIdentityPresented
        )
      ),
    },
    { path: '/api/capabilities', routes: createCapabilitiesInvokeRoutes(registry) },
  ]);
});

beforeEach(() => {
  ran = [];
  paid = false;
  preset = 'trusted';
  approvals = new ApprovalService(createTestDb());
  initCapabilityTierGate({ approvals });
  initPermissionGate({
    readConfig: () => ({ preset, defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
  installProgramReach({
    setting: () => ({ reach: 'all', level: PROGRAM_LEVELS['Ask first'], wordsTrusted: false }),
    seated: () => new Set(),
    savedKeyId: () => undefined,
  });
});

afterEach(() => {
  installProgramReach(null);
  resetCapabilityTierGate();
  resetPermissionGate();
  resetLiveOutsiderTurns();
});

type Agent = 'ana' | 'revoked' | 'expired';

/** Call a capability by id as an agent, beside an Ask first key when `key` is set. */
function call(
  id: string,
  input: object,
  agent: Agent | undefined,
  { key = false, approvalToken }: { key?: boolean; approvalToken?: string } = {}
) {
  const caller = key ? 'program key' : 'person, login off';
  const req = install.as(caller, 'post', `/api/capabilities/${id}/invoke`);
  if (agent) req.set('x-test-agent', agent);
  if (approvalToken) req.set('X-DorkOS-Approval', approvalToken);
  return req.send(input);
}

/** Run `send` while Ana has a turn in progress that read outside words. */
async function duringMarkedTurn<T>(send: () => Promise<T>): Promise<T> {
  const turn = countWhileRunning(
    { cwd: ANA_PATH },
    { outsider: true },
    (async function* () {
      yield { type: 'done', data: {} } as StreamEvent;
    })()
  );
  await turn.next();
  try {
    return await send();
  } finally {
    await turn.return(undefined);
  }
}

describe('an agent whose access is turned off', () => {
  // `live` is what the same call answers for the caller it is compared with, so
  // a row that stopped reaching its rule fails here.
  it.each([
    {
      name: 'a change, beside a key that asks first',
      live: 202,
      send: (off: boolean) => call(ACT, NOTE, off ? 'revoked' : undefined, { key: true }),
    },
    {
      name: 'a high-risk action, beside a key that asks first',
      live: 202,
      send: (off: boolean) =>
        call(DESTRUCTIVE, APP_ACTION, off ? 'revoked' : undefined, { key: true }),
    },
    {
      name: 'a paid read',
      live: 202,
      send: (off: boolean) => {
        paid = true;
        return call(APP_READ, APP_ACTION, off ? 'revoked' : 'ana');
      },
    },
    {
      name: 'a paid change',
      live: 202,
      send: (off: boolean) => {
        paid = true;
        return call(APP_WRITE, APP_ACTION, off ? 'revoked' : 'ana');
      },
    },
    {
      name: 'a connected-app change in a turn that read outside words',
      live: 202,
      send: (off: boolean) =>
        duringMarkedTurn(async () => call(APP_WRITE, APP_ACTION, off ? 'revoked' : 'ana')),
    },
    {
      name: 'turning a person’s setting down at Full',
      live: 200,
      send: (off: boolean) => {
        preset = 'full';
        return call(SETTINGS, TURN_DOWN, off ? 'revoked' : 'ana');
      },
    },
  ])('is refused $name', async ({ live, send }) => {
    expect((await send(true)).status).toBe(403);
    expect(approvals.listPending()).toEqual([]);
    expect(ran).toEqual([]);

    expect((await send(false)).status).toBe(live);
  });

  it('is refused a call a person allowed before its access was turned off', async () => {
    paid = true;
    const asked = await call(APP_READ, APP_ACTION, 'ana');
    const approvalToken = /"approvalToken":"([^"]+)"/.exec(asked.text)![1]!;
    approvals.grant(approvals.listPending()[0]!.approvalId);

    expect((await call(APP_READ, APP_ACTION, 'revoked', { approvalToken })).status).toBe(403);
    expect(ran).toEqual([]);
    expect((await call(APP_READ, APP_ACTION, 'ana', { approvalToken })).status).toBe(200);
  });

  it('is refused over /mcp', async () => {
    const res = await install
      .as('program key', 'post', '/mcp')
      .set('x-test-agent', 'revoked')
      .set('Accept', 'application/json, text/event-stream')
      .send(toolCall('memory_write', NOTE));
    // An ordinary tool result: MCP has no 403.
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/permission_blocked.*approvable\\*":\s*false/);
    expect(approvals.listPending()).toEqual([]);
    expect(ran).toEqual([]);
  });

  it('still reads', async () => {
    expect((await call(APP_READ, APP_ACTION, 'revoked')).status).toBe(200);
    expect(ran).toEqual([APP_READ]);
  });
});

it('asks a person for an agent whose token ran out, beside a key that asks first', async () => {
  expect((await call(ACT, NOTE, 'expired', { key: true })).status).toBe(202);
  expect(approvals.listPending()).toHaveLength(1);
  expect(ran).toEqual([]);
});

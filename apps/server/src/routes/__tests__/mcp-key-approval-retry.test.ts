/**
 * @vitest-environment node
 *
 * A yes a person gives a program's key on `/mcp` can be used (DOR-5325). An Ask
 * first key is asked about every tool its level governs, one with no permission
 * area of its own included, so each of those takes the approval token back. The
 * real routes, a real key, the real tools and the real gate; only the handlers
 * are stand-ins.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { PROGRAM_LEVELS, type ProgramLevelName } from '@dorkos/shared/program-schemas';
import { createTestDb } from '@dorkos/test-utils/db';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { keyWritesOf } from '../../lib/program-reach/key-writes.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import {
  capabilitiesForMcpServer,
  capabilityMcpInputObject,
} from '../../services/core/capabilities/mcp-projection.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../services/core/capabilities/tier-enforcement.js';
import { composeCapabilityRegistryForDocs } from '../../services/core/self-description/dorkos-registry.js';
import { createExternalMcpServer } from '../../services/core/mcp-server.js';
import type { AgentToolDeps } from '../../services/core/agent-tool-kit/agent-tool-kit.js';
import { createMcpRoutes } from '../mcp.js';
import { toolCall } from './room-capabilities-unverified-agent.fixtures.js';
import { roomAuthorInstall } from './room-author-harness.js';

const install = roomAuthorInstall(() => []);
const defined = composeCapabilityRegistryForDocs();
const ARGS = { agentId: 'agent-1' };

let ran: unknown[];
let approvals: ApprovalService;

beforeAll(() => {
  const registry = composeRegistry(
    [
      {
        name: 'agent',
        capabilities: [
          {
            ...defined.get('agent.resume')!,
            invoke: async (_deps: unknown, input: unknown) => {
              ran.push(input);
              return { ok: true };
            },
          },
        ],
      },
    ],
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
  ]);
});

beforeEach(() => {
  ran = [];
  approvals = new ApprovalService(createTestDb());
  initCapabilityTierGate({ approvals });
});

afterEach(() => {
  installProgramReach(null);
  resetCapabilityTierGate();
});

/** Give the key a level. */
function keyAt(level: ProgramLevelName): void {
  installProgramReach({
    setting: () => ({ reach: 'all', level: PROGRAM_LEVELS[level], wordsTrusted: false }),
    seated: () => new Set(),
    savedKeyId: () => undefined,
  });
}

/** Call `resume_agent` with the key. */
async function resume(extra: Record<string, unknown> = {}): Promise<string> {
  const req = install.as('program key', 'post', '/mcp');
  req.set('Accept', 'application/json, text/event-stream');
  return (await req.send(toolCall('resume_agent', { ...ARGS, ...extra }))).text;
}

/** Ask with the key at Ask first, and return the token its card carries. */
async function askedToken(): Promise<string> {
  keyAt('Ask first');
  return /approvalToken\\*":\s*\\*"([^"\\]+)/.exec(await resume())![1]!;
}

/** The person says yes to the one card there is. */
const sayYes = () => approvals.grant(approvals.listPending()[0]!.approvalId);

describe('a yes for an Ask first key on /mcp', () => {
  it('runs the call once, without the token in its input', async () => {
    const approvalToken = await askedToken();
    sayYes();
    await resume({ approvalToken });
    expect(ran).toEqual([ARGS]);
    expect(await resume({ approvalToken })).toContain('already_used');
    expect(ran).toHaveLength(1);
  });

  it('runs nothing before the person answers, for other arguments, or for a made-up token', async () => {
    const approvalToken = await askedToken();
    expect(await resume({ approvalToken })).toContain('awaiting_decision');
    sayYes();
    expect(await resume({ approvalToken, reason: 'another' })).toContain('wrong_action');
    expect(await resume({ approvalToken: 'made-up' })).toContain('unknown_token');
    expect(ran).toEqual([]);
  });

  it('runs nothing once the key is Read only', async () => {
    const approvalToken = await askedToken();
    sayYes();
    keyAt('Read only');
    expect(await resume({ approvalToken })).toContain('This key is Read only');
    expect(ran).toEqual([]);
  });

  it('still fits when the key’s level was raised meanwhile', async () => {
    const approvalToken = await askedToken();
    sayYes();
    keyAt('Act');
    await resume({ approvalToken });
    expect(ran).toEqual([ARGS]);
  });
});

describe('every tool on /mcp', () => {
  const tools = capabilitiesForMcpServer(defined, 'external');
  const keyWrites = keyWritesOf({ user: { credential: 'api-key', credentialId: 'key-1' } })!;
  const takesToken = (caller?: { keyWrites: typeof keyWrites }) =>
    tools
      .filter((tool) => 'approvalToken' in capabilityMcpInputObject(tool, caller).shape)
      .map(({ id }) => id);

  it('takes the token from a key whose level can ask about it', () => {
    keyAt('Ask first');
    const asked = tools
      .filter(({ id, tier }) => keyWrites.asks({ id, tier, input: {} }))
      .map(({ id }) => id);
    expect(asked).toContain('agent.resume');
    expect(asked.filter((id) => !takesToken({ keyWrites }).includes(id))).toEqual([]);
  });

  it('shows nobody else a token on a tool that never asks them', () => {
    expect(takesToken()).not.toContain('agent.resume');
    expect(takesToken()).toContain('page.take_down');
  });
});

/**
 * @vitest-environment node
 *
 * What a program's key may change, by its level, over `/mcp` and
 * `POST /api/capabilities/:id/invoke`: the real routes, a real key, the real
 * tool definitions and the real gate. Only the handlers are stand-ins, which
 * note that they ran and whom the audit log would name.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { noopLogger } from '@dorkos/shared/logger';
import { PROGRAM_LEVELS, type ProgramLevelName } from '@dorkos/shared/program-schemas';
import { createTestDb } from '@dorkos/test-utils/db';
import { installProgramReach } from '../../lib/program-reach/program-reach.js';
import { ApprovalService } from '../../services/core/approvals/index.js';
import {
  composeRegistry,
  type CapabilityRegistry,
} from '../../services/core/capabilities/index.js';
import {
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../services/core/capabilities/tier-enforcement.js';
import { composeCapabilityRegistryForDocs } from '../../services/core/self-description/dorkos-registry.js';
import { createExternalMcpServer } from '../../services/core/mcp-server.js';
import type { AgentToolDeps } from '../../services/core/agent-tool-kit/agent-tool-kit.js';
import { AccountIds } from '../../services/record/audit/account-ids.js';
import { currentAuditActor } from '../../services/record/audit/audit-context.js';
import { AuditLog } from '../../services/record/audit/audit-log.js';
import { initAuditTrail, resetAuditTrail } from '../../services/record/audit/audit-trail.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createMcpRoutes } from '../mcp.js';
import { env } from '../../env.js';
import { resolveMcpLocalToken } from '../../services/core/auth/mcp-local-token.js';
import { toolCall } from './room-capabilities-unverified-agent.fixtures.js';
import { roomAuthorInstall } from './room-author-harness.js';

const install = roomAuthorInstall(() => []);

/** Each tool, and a call it accepts. */
const TOOLS = {
  update_agent: ['operator.update_agent', { agent_id: 'agent-1', displayName: 'Ana' }],
  todo_promise_update: ['todo_promises.update', { id: 'promise-1', state: 'open' }],
  resume_agent: ['agent.resume', { agentId: 'agent-1' }],
  page_take_down: ['page.take_down', { pageId: 'page-1' }],
  post_to_room: ['rooms.post', { roomId: 'room-1', text: 'Hello' }],
} as const;
type Tool = keyof typeof TOOLS;
const EVERY_TOOL = Object.keys(TOOLS) as Tool[];
/** What no key may do, whatever its level. */
const NEVER = ['todo_promise_update', 'post_to_room'] as const satisfies readonly Tool[];
const BY_LEVEL = EVERY_TOOL.filter((tool) => !(NEVER as readonly Tool[]).includes(tool));

const DOORS = ['/mcp', '/invoke'] as const;
type Door = (typeof DOORS)[number];

/** Who the audit log would name for each handler that ran. */
let ran: { tool: string; by: string | undefined }[];
let registry: CapabilityRegistry;
let approvals: ApprovalService;

beforeAll(() => {
  const defined = composeCapabilityRegistryForDocs();
  registry = composeRegistry(
    Object.entries(TOOLS).map(([tool, [id]]) => ({
      name: id.split('.')[0]!,
      capabilities: [
        {
          ...defined.get(id)!,
          invoke: async () => {
            ran.push({ tool, by: currentAuditActor()?.actor.kind });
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
  const db = createTestDb();
  approvals = new ApprovalService(db);
  initCapabilityTierGate({ approvals });
  initAuditTrail({
    log: new AuditLog(db),
    accounts: new AccountIds({ db, installId: 'inst-1', readOwnerAccount: () => null }),
  });
});

afterEach(() => {
  installProgramReach(null);
  resetCapabilityTierGate();
  resetAuditTrail();
});

/** Give the key a level, or none, and say whether it is the command line's saved key. */
function keyAt(
  level: ProgramLevelName | 'no level',
  { reach = 'all', saved = false }: { reach?: 'own' | 'all'; saved?: boolean } = {}
): void {
  // Both doors read the key's row before they ask which key is the saved one.
  let keyId: string | undefined;
  installProgramReach({
    setting: (id) => {
      keyId = id;
      return {
        reach,
        level: level === 'no level' ? null : PROGRAM_LEVELS[level],
        wordsTrusted: false,
      };
    },
    seated: () => new Set(),
    savedKeyId: () => (saved ? keyId : undefined),
  });
}

/** Where a call comes from, as the header that puts it there. */
const FROM = {
  'the network': ['x-test-ingress', 'lan'],
  'the tunnel': ['x-test-ingress', 'own-tunnel'],
  'a proxy': ['X-Forwarded-For', '203.0.113.7'],
} as const;

interface Asked {
  agent?: 'ana' | 'revoked';
  approvalToken?: string;
  from?: keyof typeof FROM;
  input?: Record<string, unknown>;
}

/** Call a tool with the key, and with an agent's token beside it when asked. */
async function call(door: Door, tool: Tool, asked: Asked = {}): Promise<string> {
  const [id, accepted] = TOOLS[tool];
  const input = { ...accepted, ...asked.input };
  const url = door === '/mcp' ? '/mcp' : `/api/capabilities/${id}/invoke`;
  const req = install.as('program key', 'post', url);
  if (asked.agent) req.set('x-test-agent', asked.agent);
  if (asked.from) {
    const [header, value] = FROM[asked.from];
    req.set(header, value);
  }
  if (door === '/invoke') {
    if (asked.approvalToken) req.set('X-DorkOS-Approval', asked.approvalToken);
    return (await req.send(input)).text;
  }
  req.set('Accept', 'application/json, text/event-stream');
  const token = asked.approvalToken ? { approvalToken: asked.approvalToken } : {};
  return (await req.send(toolCall(tool, { ...input, ...token }))).text;
}

describe.each(DOORS)('a key on %s', (door) => {
  it.each([
    ['Read only', 'all'],
    ['no level', 'all'],
    ['no level', 'own'],
  ] as const)('changes nothing at %s, reach %s', async (level, reach) => {
    keyAt(level, { reach });
    for (const tool of EVERY_TOOL) {
      expect(await call(door, tool), tool).toMatch(/This key is Read only|person_only/);
    }
    expect(ran).toEqual([]);
  });

  it('changes nothing at Read only with an approval token it made up, or a dead agent’s', async () => {
    keyAt('Read only');
    for (const tool of ['update_agent', 'page_take_down'] as const) {
      expect(await call(door, tool, { approvalToken: 'made-up' }), tool).toContain(
        'This key is Read only'
      );
      expect(await call(door, tool, { agent: 'revoked' }), tool).toContain('This key is Read only');
    }
    expect(ran).toEqual([]);
  });

  it('waits for a person at Ask first', async () => {
    keyAt('Ask first');
    for (const tool of BY_LEVEL)
      expect(await call(door, tool), tool).toContain('approval_required');
    expect(ran).toEqual([]);
  });

  it('makes the one call a person allowed at Ask first, and no other', async () => {
    keyAt('Ask first');
    const asked = await call(door, 'update_agent');
    const approvalToken = /approvalToken\\*":\s*\\*"([^"\\]+)/.exec(asked)![1]!;
    approvals.grant(approvals.listPending()[0]!.approvalId);
    const other = { approvalToken, input: { displayName: 'Bea' } };
    await call(door, 'update_agent', other);
    expect(ran).toEqual([]);
    await call(door, 'update_agent', { approvalToken });
    expect(ran).toEqual([{ tool: 'update_agent', by: 'program' }]);
  });

  it.each(['Ask first', 'Act', 'Full autonomy'] as const)(
    'refuses what no key may do at %s, with no card',
    async (level) => {
      keyAt(level);
      for (const tool of NEVER) expect(await call(door, tool), tool).toContain('person_only');
      expect(approvals.listPending()).toEqual([]);
      expect(ran).toEqual([]);
    }
  );

  it('waits for a person at Act only to change an agent’s instructions', async () => {
    keyAt('Act');
    await call(door, 'update_agent');
    expect(ran).toEqual([{ tool: 'update_agent', by: 'program' }]);
    const words = { soulContent: 'Answer in rhyme.' };
    expect(await call(door, 'update_agent', { input: words })).toContain('approval_required');
    expect(ran).toHaveLength(1);
  });

  it('keeps its power at Full autonomy, named as the key, but not over what no key may do', async () => {
    keyAt('Full autonomy');
    for (const tool of EVERY_TOOL) await call(door, tool);
    expect(ran).toEqual(BY_LEVEL.map((tool) => ({ tool, by: 'program' })));
  });

  it('leaves a live agent beside a Read only key at the agent’s own level', async () => {
    keyAt('Read only');
    for (const tool of EVERY_TOOL) await call(door, tool, { agent: 'ana' });
    expect(ran).toEqual(EVERY_TOOL.map((tool) => ({ tool, by: 'agent' })));
  });
});

describe('the command line’s saved key', () => {
  it('works as its owner’s command line on /invoke at this computer, but not over what no key may do', async () => {
    keyAt('no level', { saved: true });
    for (const tool of BY_LEVEL) await call('/invoke', tool);
    expect(ran.map(({ tool }) => tool)).toEqual(BY_LEVEL);
    for (const tool of NEVER) expect(await call('/invoke', tool), tool).toContain('person_only');
    expect(ran).toHaveLength(BY_LEVEL.length);
  });

  it('changes nothing for a live agent whose shell sends both', async () => {
    keyAt('no level', { saved: true });
    await call('/invoke', 'post_to_room', { agent: 'ana' });
    await call('/invoke', 'update_agent', { agent: 'ana' });
    expect(ran).toEqual([
      { tool: 'post_to_room', by: 'agent' },
      { tool: 'update_agent', by: 'agent' },
    ]);
  });

  it('is Read only on /mcp', async () => {
    keyAt('Full autonomy', { saved: true });
    for (const tool of BY_LEVEL)
      expect(await call('/mcp', tool), tool).toContain('This key is Read only');
    expect(ran).toEqual([]);
  });

  it.each(['the network', 'the tunnel', 'a proxy'] as const)(
    'changes nothing on /invoke from %s',
    async (from) => {
      keyAt('Full autonomy', { saved: true });
      for (const tool of BY_LEVEL) {
        expect(await call('/invoke', tool, { from }), tool).toContain(
          from === 'the network' ? 'not_from_network' : 'This key is Read only'
        );
      }
      expect(ran).toEqual([]);
    }
  );
});

describe('a key with no level on /invoke', () => {
  it.each(['the network', 'the tunnel', 'a proxy'] as const)(
    'changes nothing from %s',
    async (from) => {
      keyAt('no level');
      for (const tool of BY_LEVEL) {
        expect(await call('/invoke', tool, { from }), tool).toContain(
          from === 'the network' ? 'not_from_network' : 'This key is Read only'
        );
      }
      expect(ran).toEqual([]);
    }
  );
});

describe('a caller on /mcp with no key of its own', () => {
  it.each(['local token', 'override key'] as const)(
    'keeps its own rules on the %s',
    async (which) => {
      keyAt('Read only');
      const home = mkdtempSync(path.join(tmpdir(), 'mcp-key-levels-'));
      const secret = which === 'local token' ? resolveMcpLocalToken(home)! : 'made-up-override';
      if (which === 'override key') (env as { MCP_API_KEY?: string }).MCP_API_KEY = secret;
      try {
        await install
          .asProgramKeyLoginOff('post', '/mcp')
          .set('Authorization', `Bearer ${secret}`)
          .set('Accept', 'application/json, text/event-stream')
          .send(toolCall('todo_promise_update', TOOLS.todo_promise_update[1]));
        expect(ran.map(({ tool }) => tool)).toEqual(['todo_promise_update']);
      } finally {
        (env as { MCP_API_KEY?: string }).MCP_API_KEY = undefined;
        rmSync(home, { recursive: true, force: true });
      }
    }
  );
});

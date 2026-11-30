/**
 * The member gate inside `registry.invoke` (spec `member-checks` §7.1 to §7.3, §5.3):
 * V8 (a refused member learns only the sentence, and nothing past the gate runs), V9
 * (it runs on `computer` and `hub`, never on `agent-computer`), V21 (an agent at Owner
 * passes, and the card is raised as today), and the same gate for `authorizeCapability`.
 *
 * A fixture directory answers levels a Mac never has, only to show the gate refuses.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createTestDb } from '@dorkos/test-utils/db';
import { noopLogger } from '@dorkos/shared/logger';
import type { Member, PermissionConfigInput, SpaceInCall } from '@dorkos/shared/permissions';
import { ApprovalService } from '../../approvals/index.js';
import { eventFanOut } from '../../event-fan-out.js';
import { defineCapability } from '../capability-definition.js';
import type { CapabilityHandlerContext } from '../registry.js';
import { composeRegistry } from '../registry.js';
import {
  authorizeCapability,
  CapabilityGateRefusal,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../tier-enforcement.js';
import { initPermissionGate, resetPermissionGate } from '../permission-enforcement.js';
import { CapabilityToolError } from '../mcp-envelope.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { registerCapabilitiesAsMcpTools } from '../../external-mcp/capability-mcp-tools.js';
import { createCapabilityMcpClient } from '../../../runtimes/claude-code/mcp-tools/__tests__/capability-mcp-client.js';
import {
  gateHandRegisteredMcpTools,
  gatedToolRegistrar,
  type SdkMcpTool,
} from '../../mcp-tool-gate.js';
import { createPrivateSpaceDirectory } from '../../member-checks/private-space-directory.js';
import { env } from '../../../../env.js';
import { createCapabilityAuthorityBinding } from '../../../connectors/principal/capability-authority-binding.js';
import { toolRefusalProblem } from '../../../../routes/capability-refusals.js';
import { setMemberDirectory, type MemberDirectory } from '../../member-checks/member-directory.js';

const AGENT = {
  agentPath: '/made-up/agents/ivo',
  displayName: 'Ivo',
  createdAt: '2026-11-01T00:00:00.000Z',
};
const OWNER: Member = { kind: 'person', level: 'owner' };
const GUEST: Member = { kind: 'person', level: 'guest' };
const TEAM = (): SpaceInCall => ({ private: false, ref: 'dork:space:example' });

/** A directory answering one member for every caller, counting its asks. */
function answering(member: Member | null) {
  const asks = { count: 0 };
  const directory: MemberDirectory = {
    memberOf: () => (asks.count++, member ?? { notAMember: true }),
    ownerAccountOf: () => null,
    hasOwnerAccount: () => true,
    loginOn: () => false,
    resolveMember: () => ({
      notAMember: true,
      refusal: 'UNIDENTIFIED_CALLER',
      reason: 'named-nobody',
    }),
  };
  return { directory, asks };
}

describe('the member gate in registry.invoke', () => {
  const preflight = vi.fn(async () => ({
    authorityBinding: createCapabilityAuthorityBinding({
      digest: 'authority-example',
      ownerKind: 'local_install',
      ownerId: 'install-example',
      agentId: 'agent-example',
      sessionId: 'session-example',
      connectionId: 'connection-example',
      operationRevisionId: 'revision-example',
    }),
  }));
  const seen: CapabilityHandlerContext[] = [];
  let config: PermissionConfigInput;
  const role0 = env.DORKOS_SERVER_ROLE;

  const registry = (space = TEAM) =>
    composeRegistry(
      [
        {
          name: 'probe',
          capabilities: [
            defineCapability({
              id: 'probe.act',
              title: 'Probe',
              description: 'A fixture with a preflight and tier act.',
              tier: 'act',
              area: 'rooms',
              input: z.object({}),
              output: z.unknown(),
              surfaces: {},
              preflight,
              invoke: async (_deps, _input, context) => (seen.push(context), { ok: true }),
            }),
            defineCapability({
              id: 'probe.tool',
              title: 'Tool probe',
              description: 'An MCP tool on both servers.',
              tier: 'act',
              area: 'rooms',
              input: z.object({}),
              output: z.unknown(),
              surfaces: { mcp: { toolName: 'probe_tool', servers: ['in-session', 'external'] } },
              invoke: async (_deps, _input, context) => (seen.push(context), { ok: true }),
            }),
            defineCapability({
              id: 'probe.remove',
              title: 'Remove probe',
              description: 'Destructive, so nobody on an agent computer could approve it.',
              tier: 'destructive',
              area: null,
              areaNote: 'a test',
              input: z.object({}),
              output: z.unknown(),
              surfaces: {},
              invoke: async () => ({ ok: true }),
            }),
            defineCapability({
              id: 'probe.person',
              title: 'Person probe',
              description: 'Only a person may call it.',
              tier: 'act',
              area: null,
              areaNote: 'a test',
              input: z.object({}),
              output: z.unknown(),
              surfaces: {
                http: {
                  method: 'post',
                  path: '/api/probe/person',
                  audience: 'person',
                },
              },
              invoke: async () => ({ ok: true }),
            }),
          ],
        },
      ],
      { logger: noopLogger },
      undefined,
      space
    );

  beforeEach(() => {
    vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
    initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
    config = { preset: 'trusted', defaults: { areas: {}, actions: {} } };
    initPermissionGate({ readConfig: () => config, readAgentPermissions: async () => undefined });
    preflight.mockClear();
    seen.length = 0;
  });
  afterEach(() => {
    setMemberDirectory(undefined);
    resetCapabilityTierGate();
    resetPermissionGate();
    env.DORKOS_SERVER_ROLE = role0;
    vi.restoreAllMocks();
  });

  it('V8: a refused member gets 403 forbidden with the sentence, and nothing past the gate runs', async () => {
    // Purpose: fails if a refused caller reached a preflight, a window, a card or the handler.
    setMemberDirectory(answering(GUEST).directory);
    const refused = await registry()
      .invoke('probe.act', {}, { identity: AGENT })
      .catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(CapabilityToolError);
    const payload = (refused as CapabilityToolError).payload;
    expect(payload).toEqual({
      error: "Your level in this space doesn't allow that. Ask an owner of this space.",
      code: 'NOT_ALLOWED_IN_SPACE',
    });
    expect(toolRefusalProblem(payload)).toMatchObject({
      status: 403,
      code: 'forbidden',
      detail: "Your level in this space doesn't allow that. Ask an owner of this space.",
    });
    // The spend check and the cancel window run after the preflight (a cancel window is only
    // connectors.execute_destructive's), so a preflight never called proves neither ran.
    expect([preflight.mock.calls.length, seen.length]).toEqual([0, 0]);
  });

  it('§4.4: a non-member calling in a team space is refused, with the slot empty', async () => {
    // Purpose: fails if a caller the directory makes no member of could act outside a private
    // space; the empty slot answers everyone "not a member" (G4's fail-closed default).
    setMemberDirectory(undefined);
    const refused = await registry()
      .invoke('probe.act', {}, { identity: AGENT })
      .catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(CapabilityToolError);
    expect((refused as CapabilityToolError).payload).toMatchObject({
      code: 'NOT_ALLOWED_IN_SPACE',
    });
    expect([preflight.mock.calls.length, seen.length]).toEqual([0, 0]);
  });

  it('V8: an allowed member reaches the handler, which reads context.member', async () => {
    // Purpose: fails if the gate's answer did not reach the handler, or a caller could set it.
    setMemberDirectory(answering(OWNER).directory);
    await registry().invoke('probe.act', {}, { member: GUEST } as never);
    expect(seen.map((context) => context.member)).toEqual([OWNER]);
    expect(preflight).toHaveBeenCalledTimes(1);
  });

  it('V8: a person-only capability called by an agent answers person_only, from step 3, first', async () => {
    // Purpose: fails if the member gate ran before the caller's proofs.
    const { directory, asks } = answering(GUEST);
    setMemberDirectory(directory);
    const refused = await registry()
      .invoke('probe.person', {}, { identity: AGENT })
      .catch((err: unknown) => err);
    expect((refused as CapabilityToolError).payload).toMatchObject({ code: 'PERSON_ONLY' });
    expect(toolRefusalProblem((refused as CapabilityToolError).payload)).toMatchObject({
      status: 403,
      code: 'person_only',
    });
    expect(asks.count).toBe(0);
  });

  it.each(['computer', 'hub'])('V9: on %s the gate runs, with the private space', async (role) => {
    // Purpose: fails if a server that holds space data skipped the gate.
    env.DORKOS_SERVER_ROLE = role as typeof env.DORKOS_SERVER_ROLE;
    const { directory, asks } = answering(null);
    setMemberDirectory(directory);
    await registry(() => ({ private: true })).invoke('probe.act', {});
    expect(asks.count).toBe(1);
    expect(seen.map((context) => context.member)).toEqual(['outside']);
  });

  it('V9: on an agent computer the gate does not run; the hub-owned refusal stays', async () => {
    // Purpose: fails if an agent computer asked a directory it has no space data for.
    env.DORKOS_SERVER_ROLE = 'agent-computer';
    const { directory, asks } = answering(GUEST);
    setMemberDirectory(directory);
    const reg = registry();
    await reg.invoke('probe.act', {});
    expect(asks.count).toBe(0);
    expect(seen.map((context) => context.member)).toEqual([undefined]);
    const sealed = await reg.invoke('probe.remove', {}).catch((err: unknown) => err);
    expect(sealed).toBeInstanceOf(CapabilityGateRefusal);
    expect((sealed as CapabilityGateRefusal).decision.outcome).toBe('denied');
    expect(asks.count).toBe(0);
  });

  it('V21: an agent at Owner passes the gate, and the card is raised as today', async () => {
    // Purpose: fails if the member gate swallowed the approval card a person would answer.
    setMemberDirectory(
      answering({ kind: 'agent', level: 'owner', ownerLevel: 'owner', agentId: null }).directory
    );
    config = { preset: 'trusted', defaults: { areas: { rooms: 'ask' }, actions: {} } };
    const raised = await registry()
      .invoke('probe.act', {}, { identity: AGENT })
      .catch((err: unknown) => err);
    expect(raised).toBeInstanceOf(CapabilityGateRefusal);
    expect((raised as CapabilityGateRefusal).decision.outcome).toBe('approval_required');
    expect(seen).toHaveLength(0);
  });

  it('authorizeCapability meets the same gate before the tier gate', async () => {
    // Purpose: fails if a route performing a capability itself went around the member gate.
    const reg = registry();
    setMemberDirectory(answering(GUEST).directory);
    expect(await authorizeCapability(reg, 'probe.act', {}, { identity: AGENT })).toEqual({
      outcome: 'member_refused',
      payload: {
        error: "Your level in this space doesn't allow that. Ask an owner of this space.",
        code: 'NOT_ALLOWED_IN_SPACE',
      },
    });
    setMemberDirectory(answering(OWNER).directory);
    expect(await authorizeCapability(reg, 'probe.act', {}, { identity: AGENT })).toMatchObject({
      outcome: 'allowed',
    });
  });

  /** The refusal an MCP tool result carries: an error result with the payload as its text. */
  const refusalOf = (result: CallToolResult) => {
    const first = result.content[0];
    return {
      isError: result.isError,
      payload: JSON.parse(first?.type === 'text' ? first.text : '{}'),
    };
  };
  const REFUSED = {
    isError: true,
    payload: {
      error: "Your level in this space doesn't allow that. Ask an owner of this space.",
      code: 'NOT_ALLOWED_IN_SPACE',
    },
  };

  it('§7.3: the outside MCP server answers NOT_ALLOWED_IN_SPACE with the sentence', async () => {
    // Purpose: fails if a refused tool call over /mcp read differently from any refused capability.
    setMemberDirectory(answering(GUEST).directory);
    const server = new McpServer({ name: 'dorkos', version: '0.0.0' });
    registerCapabilitiesAsMcpTools(server, registry(), 'external', { identity: AGENT });
    const client = new Client({ name: 'test', version: '0.0.0' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(a), server.connect(b)]);
    const result = await client.callTool({ name: 'probe_tool', arguments: {} });
    expect(refusalOf(result as CallToolResult)).toEqual(REFUSED);
    expect(seen).toHaveLength(0);
    await client.close();
  });

  it('§7.3: the in-session server answers the same', async () => {
    // Purpose: fails if the in-session projection hid the code or the sentence.
    setMemberDirectory(answering(GUEST).directory);
    const { tools } = await createCapabilityMcpClient(registry(), 'in-session', async () => ({
      identity: AGENT,
    }));
    const tool = tools.find((entry) => entry.name.endsWith('probe_tool'))!;
    expect(refusalOf(await tool.handler({}))).toEqual(REFUSED);
    expect(seen).toHaveLength(0);
  });

  it('§7.4: a hand tool meets the gate in runGate, and is refused the same way', async () => {
    // Purpose: fails if a hand-registered tool went around the member gate.
    setMemberDirectory(answering(GUEST).directory);
    const ran: string[] = [];
    // A real hand tool from the shared tier table (still hand-registered after C9b-2): the guest
    // fixture refuses every tier.
    const probe: SdkMcpTool = {
      name: 'relay_list_endpoints',
      description: 'probe',
      inputSchema: {},
      handler: async () => {
        ran.push('relay_list_endpoints');
        return { content: [{ type: 'text' as const, text: '{"ok":true}' }] };
      },
    };
    const [tool] = gateHandRegisteredMcpTools([probe], async () => ({ identity: AGENT }));
    expect(refusalOf(await tool!.handler({}, {}))).toEqual(REFUSED);
    expect(ran).toEqual([]);
  });

  /** The real private-space directory in a posture, recording every member it answers. */
  const recording = (login: boolean) => {
    const answers: unknown[] = [];
    const real = createPrivateSpaceDirectory({
      ownerAccountId: () => 'account-owner',
      ownerExists: () => true,
      loginOn: () => login,
    });
    const directory: MemberDirectory = {
      ...real,
      memberOf: (caller, space, access) => {
        const answer = real.memberOf(caller, space, access);
        answers.push(answer);
        return answer;
      },
    };
    return { directory, answers };
  };
  const SAME_CALLER = [
    {
      name: 'login on, the owner signed in by key, no agent',
      login: true,
      facts: { userId: 'account-owner' },
      member: OWNER,
    },
    {
      name: 'login off, a token that did not verify',
      login: false,
      facts: { agentIdentityPresented: true },
      member: { notAMember: true, refusal: 'AGENT_IDENTITY_UNVERIFIED' },
    },
  ];

  it.each(SAME_CALLER)(
    '§6.2: a hand tool and a capability get the same member for one caller: $name',
    async ({ login, facts, member }) => {
      // Purpose: fails if a hand tool's caller lost a fact the same surface hands a capability,
      // so the gate answered one person two ways (and marked the audit line differently).
      const { directory, answers } = recording(login);
      setMemberDirectory(directory);
      // A capability, with the facts the outside server hands it.
      await registry(() => ({ private: true }))
        .invoke('probe.act', {}, facts)
        .catch(() => undefined);
      // The same caller's hand tool on the outside server.
      const server = new McpServer({ name: 'dorkos', version: '0.0.0' });
      gatedToolRegistrar(server, undefined, new Set(), facts).registerTool(
        'relay_list_endpoints',
        { description: 'probe', inputSchema: {} },
        async () => ({ content: [{ type: 'text' as const, text: '{"ok":true}' }] })
      );
      const client = new Client({ name: 'test', version: '0.0.0' });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([client.connect(a), server.connect(b)]);
      await client.callTool({ name: 'relay_list_endpoints', arguments: {} });
      await client.close();
      // And in session, where the context resolver hands the same facts to both halves.
      const probe: SdkMcpTool = {
        name: 'relay_list_endpoints',
        description: 'probe',
        inputSchema: {},
        handler: async () => ({ content: [{ type: 'text' as const, text: '{"ok":true}' }] }),
      };
      const [tool] = gateHandRegisteredMcpTools([probe], async () => facts);
      await tool!.handler({}, {});
      expect(answers).toEqual([member, member, member]);
    }
  );
});

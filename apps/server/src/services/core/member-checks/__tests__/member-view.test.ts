/**
 * V10 (spec `member-checks` §7.4, G6): what a member sees. One filter decides every
 * list (`memberSees`), at an action's fixed tier and declared area; the catalog's
 * readers ask `registry.catalogSeenBy`, and the tool-list builders take the filter as
 * a required argument. On a Mac every list and hash is what it was, for every caller
 * kind.
 *
 * The fixture directories answer levels a Mac never has, only to show what a list
 * leaves out: a Member (whose row refuses everything today), and a caller that reads
 * as the Owner and writes as a Member (so a list keeps exactly the observe entries).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Member, SpaceInCall } from '@dorkos/shared/permissions';
import { noopLogger } from '@dorkos/shared/logger';
import type { AgentToolDeps } from '../../agent-tool-kit/agent-tool-kit.js';
import {
  composeCapabilityRegistryForDocs,
  composeDorkOsCapabilityRegistry,
} from '../../self-description/dorkos-registry.js';
import {
  InvalidCursorError,
  projectCatalog,
  listCapabilitiesInputSchema,
} from '../../self-description/catalog-projection.js';
import { registerCapabilitiesResource } from '../../mcp-resources/capabilities-resource.js';
import { permissionActions } from '../../permissions/index.js';
import {
  capabilityListFilter,
  composeRegistry,
  defineCapability,
  initPermissionGate,
  memberListFilter,
  resetPermissionGate,
  type CapabilityCallerFacts,
  type CapabilityInvocationContext,
} from '../../capabilities/index.js';
import {
  resolveToolVisibility,
  resolveToolVisibilityFor,
} from '../../../runtimes/shared/permission-tool-filter.js';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { env } from '../../../../env.js';
import { createServerPrincipal } from '../../../connectors/principal/server-principal.js';
import { agentRuntimeCallerFacts } from '../../../runtimes/connector-mcp/agent-runtime-server.js';
import { agentToolsTestServer } from '../../../runtimes/connector-mcp/__tests__/agent-tools-test-server.js';
import { inSessionCallerFacts } from '../../../runtimes/agent-facts.js';
import { createExternalMcpServer, externalMcpCallerFacts } from '../../mcp-server.js';
import { generateOpenAPISpec } from '../../openapi-registry.js';
import { capabilityCaller, memberGate, memberSees } from '../member-gate.js';
import { setMemberDirectory, type MemberDirectory } from '../member-directory.js';
import { createPrivateSpaceDirectory } from '../private-space-directory.js';

const OWNER: Member = { kind: 'person', level: 'owner' };
const MEMBER: Member = { kind: 'person', level: 'member' };
const TEAM: SpaceInCall = { private: false, ref: 'dork:space:example' };
const PRIVATE: SpaceInCall = { private: true };
const AGENT = { agentPath: '/made-up/agents/ivo', displayName: 'Ivo' };

/** A directory answering by access, counting its asks per access. */
function directoryOf(answer: (access: 'read' | 'write') => Member | null) {
  const asks = { read: 0, write: 0 };
  const directory: MemberDirectory = {
    memberOf: (_caller, _space, access) => {
      asks[access]++;
      return answer(access) ?? { notAMember: true };
    },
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

const AS_MEMBER = () => directoryOf(() => MEMBER).directory;
const READS_ONLY = () => directoryOf((access) => (access === 'read' ? OWNER : MEMBER)).directory;

const registry = composeCapabilityRegistryForDocs();
const actions = permissionActions(registry);
const role0 = env.DORKOS_SERVER_ROLE;

beforeEach(() => {
  initPermissionGate({
    readConfig: () => ({ preset: 'full', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
    listActions: () => actions,
  });
});

afterEach(() => {
  resetPermissionGate();
  setMemberDirectory(undefined);
  env.DORKOS_SERVER_ROLE = role0;
});

describe('memberSees: one filter, the same answer as the gate', () => {
  it('says yes exactly when the gate allows a call whose input names no other area', () => {
    // Purpose: fails if the list and the call can drift apart for any action.
    const caller = capabilityCaller({ identity: AGENT });
    for (const make of [AS_MEMBER, READS_ONLY, () => directoryOf(() => null).directory]) {
      for (const space of [TEAM, PRIVATE]) {
        const sees = memberSees(caller, space, make());
        for (const action of actions) {
          const listed = { id: action.id, tier: action.tier, area: action.area };
          const call = memberGate(listed, undefined, caller, space, () => {}, make());
          expect(sees(listed), `${action.id} in ${space.private ? 'private' : 'team'}`).toBe(
            call.allowed
          );
        }
      }
    }
  });

  it('asks the directory at most once per access, and only when a list needs it', () => {
    const { directory, asks } = directoryOf(() => OWNER);
    const sees = memberSees(capabilityCaller({}), TEAM, directory);
    expect(asks).toEqual({ read: 0, write: 0 });
    for (const action of actions) sees(action);
    expect(asks).toEqual({ read: 1, write: 1 });
  });

  it('shows nothing in a space that cannot be resolved, and asks no one', () => {
    const { directory, asks } = directoryOf(() => OWNER);
    const sees = memberSees(capabilityCaller({}), null, directory);
    expect(actions.some((action) => sees(action))).toBe(false);
    expect(asks).toEqual({ read: 0, write: 0 });
  });
});

describe('the catalog a member is shown', () => {
  const caller = capabilityCaller({ identity: AGENT });

  it('leaves out every entry the Member row refuses, with the view its own hash', () => {
    setMemberDirectory(AS_MEMBER());
    const full = registry.catalog();
    const view = registry.catalogSeenBy(caller);
    expect(view.capabilities).toEqual([]);
    expect(view.catalogVersion).not.toBe(full.catalogVersion);
  });

  it('keeps exactly the observe entries for a caller who reads as the Owner and writes as a Member', () => {
    setMemberDirectory(READS_ONLY());
    const view = registry.catalogSeenBy(caller);
    const observe = registry.catalog().capabilities.filter((entry) => entry.tier === 'observe');
    expect(view.capabilities.map((entry) => entry.id)).toEqual(observe.map((entry) => entry.id));
  });

  it('refuses a cursor minted under another view, as one minted under a changed catalog', () => {
    const input = listCapabilitiesInputSchema.parse({ limit: 1 });
    const fullPage = projectCatalog(registry.catalog(), input);
    expect(fullPage.nextCursor).toBeDefined();
    setMemberDirectory(READS_ONLY());
    const view = registry.catalogSeenBy(caller);
    expect(() => projectCatalog(view, { ...input, cursor: fullPage.nextCursor })).toThrow(
      InvalidCursorError
    );
  });

  it('serves list_capabilities from the caller’s own view', async () => {
    setMemberDirectory(READS_ONLY());
    // The boot registry, which back-writes itself onto the deps `capabilities.list` reads.
    const boot = composeDorkOsCapabilityRegistry({
      logger: noopLogger,
      operatorDeps: {} as AgentToolDeps,
    });
    const result = (await boot.invoke('capabilities.list', { limit: 200 }, {
      identity: AGENT,
    } as CapabilityInvocationContext)) as { capabilities: { tier: string }[] };
    expect(result.capabilities.length).toBeGreaterThan(0);
    expect(result.capabilities.every((entry) => entry.tier === 'observe')).toBe(true);
  });

  it('serves the dorkos://capabilities resource from the reader’s own view', async () => {
    setMemberDirectory(READS_ONLY());
    let read: (() => Promise<{ contents: { text: string }[] }>) | undefined;
    registerCapabilitiesResource(
      {
        registerResource: (_n: string, _u: string, _c: unknown, cb: typeof read) => (read = cb),
      } as never,
      registry,
      () => ({ identity: AGENT })
    );
    const body = JSON.parse((await read!()).contents[0]!.text) as {
      capabilities: { tier: string }[];
    };
    expect(body.capabilities.every((entry) => entry.tier === 'observe')).toBe(true);
  });

  it('is the whole catalog, same object and same hash, where the gate does not run', () => {
    setMemberDirectory(AS_MEMBER());
    env.DORKOS_SERVER_ROLE = 'agent-computer';
    const filter = memberListFilter(caller);
    expect(filter.kind).toBe('off-gate');
    expect(registry.catalogSeenBy(caller).capabilities).toHaveLength(
      registry.catalog().capabilities.length
    );
  });
});

describe('the API document', () => {
  it('stays the full catalog for a Member: it documents the API, not one view', () => {
    const before = generateOpenAPISpec({ version: 'test' });
    setMemberDirectory(AS_MEMBER());
    const member = generateOpenAPISpec({ version: 'test' });
    expect(Object.keys(member.paths ?? {})).toEqual(Object.keys(before.paths ?? {}));
    const httpPaths = registry.capabilities.flatMap((cap) =>
      cap.surfaces.http ? [cap.surfaces.http.path.replace(/:(\w+)/g, '{$1}')] : []
    );
    for (const path of httpPaths) expect(member.paths).toHaveProperty([path]);
  });
});

describe('the tool lists a member is shown', () => {
  /** The tool names the gate refuses on a call carrying these facts. */
  const refusedFor = (facts: CapabilityCallerFacts, directory: MemberDirectory) =>
    actions
      .filter((action) => action.toolName)
      .filter(
        (action) =>
          !memberGate(action, undefined, capabilityCaller(facts), PRIVATE, () => {}, directory)
            .allowed
      )
      .map((action) => action.toolName!)
      .sort();

  // One row per builder, each with the facts from that builder's named function: the
  // one its list and its server's calls both read.
  const PRINCIPAL = createServerPrincipal({
    kind: 'runtime',
    owner: { kind: 'local_install', installationId: 'install-example' },
    bindingId: 'binding-example',
    runtime: 'opencode',
    canonicalSessionId: 'session-example',
    agentId: '01JQXYZEXAMPEAGENT0000000A',
    agentPath: AGENT.agentPath,
    canonicalCwd: '/made-up/work',
  });
  const IDENTITY = { ...AGENT, createdAt: '2026-11-01T00:00:00.000Z' };
  const BUILDERS: readonly { name: string; facts: CapabilityCallerFacts }[] = [
    {
      name: 'the outside /mcp server, a person by key',
      facts: externalMcpCallerFacts({ userId: 'account-example' }),
    },
    {
      name: 'the outside /mcp server, a token that did not verify',
      facts: externalMcpCallerFacts({ agentIdentityPresented: true }),
    },
    {
      name: 'the runtime listener (Codex, OpenCode, Doe)',
      facts: agentRuntimeCallerFacts(PRINCIPAL, IDENTITY),
    },
    {
      name: 'the Claude Code launch',
      facts: inSessionCallerFacts(
        { identity: IDENTITY },
        { sdkSessionId: 'sdk-example' },
        'trigger'
      ),
    },
  ];

  /** A registry of one probe on both servers, recording the context each call carries. */
  const probeRegistry = (seen: CapabilityInvocationContext[]) =>
    composeRegistry(
      [
        {
          name: 'probe',
          capabilities: [
            defineCapability({
              id: 'probe.whoami',
              title: 'Who am I probe',
              description: 'Records the caller facts a call carries.',
              tier: 'observe',
              area: null,
              input: z.object({}),
              output: z.object({ ok: z.boolean() }),
              surfaces: { mcp: { toolName: 'whoami_probe', servers: ['in-session', 'external'] } },
              invoke: async (_deps, _input, context) => (seen.push(context), { ok: true }),
            }),
          ],
        },
      ],
      { logger: noopLogger }
    );

  /** Call the probe through a real MCP client and answer the context it saw. */
  async function contextOfCall(server: McpServer, seen: CapabilityInvocationContext[]) {
    const client = new Client({ name: 'member-view-probe', version: '0.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    await client.callTool({ name: 'whoami_probe', arguments: {} });
    await client.close();
    return seen[0]!;
  }

  it("the runtime listener's calls carry agentRuntimeCallerFacts", async () => {
    const seen: CapabilityInvocationContext[] = [];
    const server = await agentToolsTestServer(probeRegistry(seen), PRINCIPAL, IDENTITY);
    expect(await contextOfCall(server, seen)).toMatchObject(
      agentRuntimeCallerFacts(PRINCIPAL, IDENTITY)
    );
  });

  it("the outside /mcp server's calls carry externalMcpCallerFacts", async () => {
    const seen: CapabilityInvocationContext[] = [];
    const stub = {} as never;
    const deps = {
      transcriptReader: stub,
      defaultCwd: '/made-up/cwd',
      dorkHome: '/made-up/home',
      taskStore: stub,
      tasksReach: stub,
      relayCore: stub,
      adapterManager: stub,
      traceStore: stub,
      bindingStore: stub,
      bindingRouter: stub,
      meshCore: stub,
      extensionManager: stub,
      runtimeRegistry: stub,
      activityService: stub,
    } as unknown as AgentToolDeps;
    const server = createExternalMcpServer(
      deps,
      undefined,
      probeRegistry(seen),
      IDENTITY,
      { userId: 'account-example', legacyMcpKey: true },
      true
    );
    // The legacy-key mark rides every hop to the handler, the projection's rebuild included.
    expect(await contextOfCall(server, seen)).toMatchObject(
      externalMcpCallerFacts({
        identity: IDENTITY,
        userId: 'account-example',
        legacyMcpKey: true,
        agentIdentityPresented: true,
      })
    );
  });

  it("inSessionCallerFacts names the session's runtime id first, then the trigger's", () => {
    expect(
      inSessionCallerFacts({ identity: IDENTITY }, { sdkSessionId: 'sdk' }, 'trigger')
    ).toEqual({ identity: IDENTITY, sessionId: 'sdk' });
    expect(inSessionCallerFacts(undefined, {}, 'trigger')).toEqual({ sessionId: 'trigger' });
    expect(inSessionCallerFacts(undefined, undefined, undefined)).toEqual({});
  });

  for (const builder of BUILDERS) {
    it(`hides what the gate refuses, and names no Blocked area: ${builder.name}`, async () => {
      setMemberDirectory(READS_ONLY());
      const visibility = await resolveToolVisibilityFor(undefined, {}, builder.facts);
      expect([...visibility.hiddenToolNames].sort()).toEqual(
        refusedFor(builder.facts, READS_ONLY())
      );
      expect(visibility.hiddenToolNames.size).toBeGreaterThan(0);
      expect(visibility.blockedAreas).toEqual([]);
    });
  }

  it('hides nothing where the gate does not run', () => {
    setMemberDirectory(AS_MEMBER());
    env.DORKOS_SERVER_ROLE = 'agent-computer';
    const visibility = resolveToolVisibility(
      undefined,
      {},
      capabilityListFilter({ identity: AGENT })
    );
    expect(visibility.hiddenToolNames.size).toBe(0);
  });
});

describe('on a Mac every list is what it was (V10)', () => {
  const OWNER_ID = 'account-owner';
  const KINDS: readonly {
    name: string;
    facts: CapabilityCallerFacts;
    owner: string | null;
    login: boolean;
  }[] = [
    { name: 'the owner, signed in', facts: { userId: OWNER_ID }, owner: OWNER_ID, login: true },
    { name: 'an agent, clean turn', facts: { identity: AGENT }, owner: OWNER_ID, login: true },
    {
      name: 'an agent, turn that read outside words',
      facts: { identity: AGENT, sessionId: 'session-marked' },
      owner: OWNER_ID,
      login: true,
    },
    { name: 'a program, login off', facts: {}, owner: OWNER_ID, login: false },
    {
      name: 'a program, login on (its key)',
      facts: { userId: OWNER_ID },
      owner: OWNER_ID,
      login: true,
    },
    { name: 'an outside peer', facts: { userId: 'account-peer' }, owner: OWNER_ID, login: true },
    { name: 'nobody, before an owner exists', facts: {}, owner: null, login: false },
    { name: 'nobody, after an owner exists', facts: {}, owner: OWNER_ID, login: true },
    {
      name: 'a token that did not verify',
      facts: { agentIdentityPresented: true },
      owner: OWNER_ID,
      login: false,
    },
    {
      name: 'a chat with no agent',
      facts: { sessionId: 'session-example' },
      owner: OWNER_ID,
      login: true,
    },
  ];

  for (const kind of KINDS) {
    it(`leaves every list and hash unchanged: ${kind.name}`, () => {
      setMemberDirectory(
        createPrivateSpaceDirectory({
          ownerAccountId: () => kind.owner,
          ownerExists: () => kind.owner !== null,
          loginOn: () => kind.login,
        })
      );
      const full = registry.catalog();
      const view = registry.catalogSeenBy(capabilityCaller(kind.facts));
      expect(view.catalogVersion).toBe(full.catalogVersion);
      expect(view.capabilities).toEqual(full.capabilities);
      const visibility = resolveToolVisibility(undefined, {}, capabilityListFilter(kind.facts));
      expect(visibility.hiddenToolNames.size).toBe(0);
    });
  }
});

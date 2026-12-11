/**
 * The eight `mesh_*` tools' handlers, as plain functions the capabilities in
 * `./mesh-agent-capabilities.ts` run (spec `computer-side-starts-alone` §5.1,
 * C9b). They left Claude Code's folder: what they read in other domains comes
 * through `AgentToolDeps.meshReach` (`./mesh-tool-reach.ts`), and every read of
 * an agent goes through the registry's own rule (`forReader`).
 *
 * @module services/mesh/agent-tools/mesh-tools
 */
import { dorkReferenceOrNull } from '@dorkos/shared/dork-ref';
import { readManifest } from '@dorkos/shared/manifest';
import { AgentRuntimeSchema } from '@dorkos/shared/mesh-schemas';
import { INVALID_CURSOR_DETAIL, PAGE_LIMIT_DEFAULT } from '@dorkos/shared/paging';
import { agentRosterPage, assertAgentRosterCursor } from '../../../lib/paging/agent-roster-page.js';
import { callerReaderKey, type PageCaller } from '../../../lib/paging/caller-reader-key.js';
import type { KeysetPage } from '../../../lib/paging/keyset-page.js';
import { validateBoundary, BoundaryError } from '../../../lib/boundary.js';
import { UnfitAgentFolderError, validateAgentFolder } from '../../../lib/fs/agent-folder.js';
import { logger } from '../../../lib/logger.js';
import type { AgentToolDeps } from '../../core/agent-tool-kit/agent-tool-kit.js';
import { jsonContent, structuredJsonContent } from '../../core/agent-tool-kit/agent-tool-kit.js';
import { resolveNamedAgentIdentity } from '../normalize-agent-identity.js';
import { forReader } from '../doors/mesh-read-capabilities.js';
import { MESH_UNWIRED, type MeshToolReach } from './mesh-tool-reach.js';

/**
 * An agent as `mesh_list` and `mesh_inspect` return it: with its `dork:agent:` reference as `ref`,
 * the target of a `[Name](/r/<ref>)` link (DOR-5046), and with `fromPackage` set when it was
 * installed from a third-party marketplace package, so its manifest is text someone outside the
 * team wrote (DOR-3969).
 */
async function asListedAgent<T extends { id: string }>(
  mesh: NonNullable<AgentToolDeps['meshCore']>,
  reach: MeshToolReach,
  agent: T
): Promise<T & { ref: string | null; fromPackage?: true }> {
  const home = mesh.getProjectPath(agent.id);
  const named = { ...agent, ref: dorkReferenceOrNull('agent', agent.id) };
  return home && (await reach.installedFromOutside(home)) ? { ...named, fromPackage: true } : named;
}

/**
 * What `caller` may read of each agent: the registry's own rule
 * (`mesh/doors/mesh-read-capabilities.ts`), so an agent reading ANOTHER agent
 * gets no persona, conventions, permissions, MCP servers, workspace or folder
 * (DOR-5300). The person reads every field.
 */
function readerFor(
  deps: AgentToolDeps,
  caller: PageCaller
): Promise<<T extends { id?: string }>(agent: T) => T> {
  return forReader({ meshCore: deps.meshCore! }, caller);
}

/**
 * The reach a tool needs, or the refusal it answers when nothing was wired:
 * unwired never answers without the helper.
 *
 * @param deps - Shared MCP tool dependencies.
 */
function reachFor(
  deps: AgentToolDeps
): { reach: MeshToolReach } | { error: ReturnType<typeof jsonContent> } {
  if (!deps.meshReach) {
    return { error: jsonContent({ error: MESH_UNWIRED, code: 'MESH_UNWIRED' }, true) };
  }
  return { reach: deps.meshReach };
}

/** Guard that returns an error response when Mesh is disabled. */
function requireMesh(deps: AgentToolDeps) {
  if (!deps.meshCore) {
    return jsonContent({ error: 'The agent directory is off', code: 'MESH_DISABLED' }, true);
  }
  return null;
}

/**
 * Validate a caller-supplied path against the server directory boundary.
 *
 * These mesh tools are also exposed on the external `/mcp` endpoint, where the
 * HTTP mesh routes' `validateBoundary` guard would otherwise be bypassed. On
 * success returns the resolved canonical path; on violation returns the MCP
 * error response to send back to the caller.
 *
 * @param path - Caller-supplied path to validate
 * @param allowDorkHome - When true, also accept paths under DorkOS's data
 *   directory (the agent-registry seam — mirrors the HTTP mesh register route),
 *   but refuse a folder every agent's instructions share (DOR-4102). Only
 *   `mesh_register` sets this; discovery and denial stay boundary-confined.
 */
async function resolveBoundedPath(
  path: string,
  allowDorkHome = false
): Promise<{ resolved: string } | { error: ReturnType<typeof jsonContent> }> {
  const validate = allowDorkHome ? validateAgentFolder : validateBoundary;
  try {
    return { resolved: await validate(path) };
  } catch (e) {
    if (e instanceof BoundaryError || e instanceof UnfitAgentFolderError) {
      return { error: jsonContent({ error: e.message, code: e.code }, true) };
    }
    const message = e instanceof Error ? e.message : 'Path validation failed';
    return { error: jsonContent({ error: message, code: 'PATH_INVALID' }, true) };
  }
}

/**
 * Discover agents by scanning directories.
 *
 * @param deps - Shared MCP tool dependencies.
 * @param reader - Who is asking, for what a registered agent found reads as; the person when absent.
 */
export function createMeshDiscoverHandler(
  deps: AgentToolDeps,
  reader: () => PageCaller = () => ({})
) {
  return async (args: { roots: string[]; maxDepth?: number; includeRegistered?: boolean }) => {
    const err = requireMesh(deps);
    if (err) return err;
    const wired = reachFor(deps);
    if ('error' in wired) return wired.error;

    // Boundary-validate every scan root — external /mcp callers bypass the HTTP
    // route guard otherwise.
    const validatedRoots: string[] = [];
    for (const root of args.roots) {
      const bounded = await resolveBoundedPath(root);
      if ('error' in bounded) return bounded.error;
      validatedRoots.push(bounded.resolved);
    }

    try {
      const candidates = [];
      const autoImported = [];
      // A folder the scan finds may hold a browser server outside DorkOS's guard (DOR-3957).
      const warnBrowsers = wired.reach.createScanBrowserWarner(logger);
      for await (const event of deps.meshCore!.discover(validatedRoots, {
        maxDepth: args.maxDepth,
      })) {
        if (event.type === 'candidate') {
          candidates.push(event.data);
          warnBrowsers(event.data.path);
        } else if (event.type === 'auto-import') {
          warnBrowsers(event.data.path);
          if (args.includeRegistered) autoImported.push(event.data);
        }
      }
      // A registered agent the scan found is read as any registry read: another
      // agent's private fields, and its folder, are left out (DOR-5300).
      const readable = args.includeRegistered ? await readerFor(deps, reader()) : undefined;
      const registered = autoImported.map((entry) => {
        const manifest = readable!(entry.manifest);
        return manifest === entry.manifest ? entry : { manifest };
      });
      return jsonContent({
        candidates,
        count: candidates.length,
        ...(args.includeRegistered && {
          registered,
          registeredCount: autoImported.length,
        }),
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Discovery failed';
      return jsonContent({ error: message, code: 'DISCOVER_FAILED' }, true);
    }
  };
}

/**
 * Register an agent from a filesystem path.
 *
 * `name` is the agent's immutable address, not a label: it is what the agent's
 * `@handle` in a room is derived from (`deriveHandle(name) ?? deriveHandle(displayName)`
 * in `services/rooms/author-registry.ts`). A caller that sends a name with
 * whitespace in it gets it slugified and kept as `displayName`, because the
 * alternative is what actually happened: DorkBot registered an agent as
 * "DorkOS Cloud" and the manifest stored that string, spaces and all (DOR-2054).
 *
 * Every check and every normalisation lives in `resolveAgentIdentity`, which the
 * two HTTP register routes share — three doors, one answer. Read its header for
 * why whitespace is the whole test, and what a wider one would have moved.
 *
 * A folder that already holds another agent's file is adopted, so the answer
 * is read as any registry read: that agent's private fields left out.
 *
 * @param deps - Shared MCP tool dependencies.
 * @param reader - Who is asking; the person when absent.
 */
export function createMeshRegisterHandler(
  deps: AgentToolDeps,
  reader: () => PageCaller = () => ({})
) {
  return async (args: {
    path: string;
    name?: string;
    displayName?: string;
    icon?: string;
    color?: string;
    description?: string;
    runtime?: string;
    capabilities?: string[];
  }) => {
    const err = requireMesh(deps);
    if (err) return err;
    const wired = reachFor(deps);
    if ('error' in wired) return wired.error;

    // Boundary-validate the path (external /mcp callers bypass the HTTP guard).
    // Agent-registry seam: allow dork-home so system/marketplace agents under
    // `{dorkHome}/agents/*` are registerable (mirrors the HTTP mesh register route).
    const bounded = await resolveBoundedPath(args.path, true);
    if ('error' in bounded) return bounded.error;
    const resolvedPath = bounded.resolved;

    // Validate runtime against the real enum — a force-cast let callers write a
    // schema-invalid manifest that readManifest then safeParses to null forever.
    const runtimeResult = AgentRuntimeSchema.safeParse(args.runtime ?? 'claude-code');
    if (!runtimeResult.success) {
      return jsonContent(
        {
          error: `Invalid runtime "${String(args.runtime)}". Valid values: ${AgentRuntimeSchema.options.join(', ')}.`,
          code: 'INVALID_RUNTIME',
        },
        true
      );
    }

    // Same reason the runtime is checked here rather than in the schema: the
    // refusal is written for the model that will read it. A caller that already
    // passed a valid slug sees no change — slugifying one is a no-op, so no
    // `displayName` is invented for it.
    const identity = resolveNamedAgentIdentity(
      {
        name: args.name,
        displayName: args.displayName,
        icon: args.icon,
        color: args.color,
      },
      resolvedPath.split('/').pop() || 'unnamed'
    );
    if (!identity.ok) {
      return jsonContent({ error: identity.error, code: identity.code }, true);
    }

    try {
      // Registration adopts rather than overwrites (DOR-1019), so a system
      // agent's manifest is safe from the write either way. This refuses the
      // ADOPTION: `mesh_register` would otherwise hand an agent DorkBot's
      // identity for the asking, and system agents are not re-registerable.
      const existing = await readManifest(resolvedPath);
      if (existing?.isSystem) {
        return jsonContent(
          { error: 'Cannot re-register over a system agent', code: 'SYSTEM_AGENT' },
          true
        );
      }
      const agent = await deps.meshCore!.registerByPath(
        resolvedPath,
        {
          ...identity.identity,
          runtime: runtimeResult.data,
          ...(args.description && { description: args.description }),
          ...(args.capabilities && { capabilities: args.capabilities }),
          // The calling agent (or person), recorded once on a minted manifest
          // (spec `heartbeats` §4.1). An adopted manifest keeps its own.
          createdBy: wired.reach.currentCreatorAccountId(),
        },
        'mcp-tool'
      );

      // The agent-created seam, for the same reason the HTTP mesh register
      // route notifies it: `registerByPath` bypasses `createAgentWorkspace`, so
      // without this an agent registered by another agent only took its #team
      // seat at the next server boot (DOR-1042). Never throws.
      await wired.reach.notifyAgentCreated({
        id: agent.id,
        name: agent.name,
        displayName: agent.displayName,
        path: resolvedPath,
        // Registration, not creation — same as the HTTP mesh register route.
        origin: 'registered',
      });

      return jsonContent({ agent: (await readerFor(deps, reader()))(agent) });
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Registration failed';
      return jsonContent({ error: message, code: 'REGISTER_FAILED' }, true);
    }
  };
}

/** The refusal for a cursor `mesh_list` did not give, answered as an error result. */
class RosterCursorRefused extends Error {}

/**
 * List registered agents with optional filters, a page at a time (DOR-5480):
 * newest registered first, by the same rule as `GET /api/mesh/agents`
 * (`lib/paging/agent-roster-page.ts`), the filters bound into the cursor and the
 * cursor sealed to the reader, so `{ agents, nextCursor }` reads the same on
 * both doors.
 *
 * Each entry's `id` is what `chat_send` takes as its `to`: that is how one
 * agent messages another. The manifest itself is unchanged — `namespace` stays
 * stripped, as it is on every other public mesh surface. What is added is
 * `relaySubject`: the agent's canonical `relay.agent.{namespace}.{agentId}`
 * endpoint, resolved through `meshCore.getSubject()` (the un-stripped registry
 * entry) so it is byte-identical to what `mesh_inspect` reports and to what
 * Relay registered the endpoint and its access rules under. It is only for
 * Relay and A2A integrations; an agent never needs it to message a peer.
 *
 * A `relaySubject` is omitted, never guessed, when the id resolves to nothing —
 * a row that raced with an unregister has no address, and an invented one would
 * be worse than none.
 *
 * COST: one `AgentRegistry.get` per agent on the page, on top of the list
 * query. The namespace-scoped path goes through `TopologyManager` and gets back
 * manifests with no registry entry attached, so it needs the per-id lookup
 * anyway; the read is an indexed lookup, and only the page's rows pay it.
 *
 * @param deps - Shared MCP tool dependencies.
 * @param reader - Who is asking, for the cursor's seal; the person when absent.
 */
export function createMeshListHandler(deps: AgentToolDeps, reader: () => PageCaller = () => ({})) {
  return async (args: {
    runtime?: string;
    capability?: string;
    callerNamespace?: string;
    cursor?: string;
    limit?: number;
  }) => {
    const err = requireMesh(deps);
    if (err) return err;
    const wired = reachFor(deps);
    if ('error' in wired) return wired.error;
    const { cursor, limit = PAGE_LIMIT_DEFAULT, ...filters } = args;
    const mesh = deps.meshCore!;
    const caller = reader();
    const sealedFor = callerReaderKey(caller);
    const refuse = () => new RosterCursorRefused();
    let page: KeysetPage<ReturnType<typeof mesh.list>[number]>;
    try {
      assertAgentRosterCursor(filters, cursor, refuse, sealedFor);
      const hasFilters = filters.runtime || filters.capability || filters.callerNamespace;
      const rows = mesh.list(hasFilters ? (filters as Parameters<typeof mesh.list>[0]) : undefined);
      page = agentRosterPage(rows, filters, { cursor, limit }, refuse, sealedFor);
    } catch (e) {
      if (!(e instanceof RosterCursorRefused)) throw e;
      return jsonContent({ error: INVALID_CURSOR_DETAIL, code: 'INVALID_CURSOR' }, true);
    }
    const readable = await readerFor(deps, caller);
    const agents = await Promise.all(
      page.items.map(async (agent) => {
        const relaySubject = mesh.getSubject(agent.id);
        return readable(
          await asListedAgent(mesh, wired.reach, {
            ...agent,
            ...(relaySubject ? { relaySubject } : {}),
          })
        );
      })
    );
    return structuredJsonContent({ agents, nextCursor: page.nextCursor });
  };
}

/** Deny a candidate path from future discovery. */
export function createMeshDenyHandler(deps: AgentToolDeps) {
  return async (args: { path: string; reason?: string }) => {
    const err = requireMesh(deps);
    if (err) return err;

    // Boundary-validate the path (external /mcp callers bypass the HTTP guard).
    const bounded = await resolveBoundedPath(args.path);
    if ('error' in bounded) return bounded.error;
    const resolvedPath = bounded.resolved;

    try {
      await deps.meshCore!.deny(resolvedPath, args.reason, 'mcp-tool');
      return jsonContent({ success: true, path: resolvedPath });
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Deny failed';
      return jsonContent({ error: message, code: 'DENY_FAILED' }, true);
    }
  };
}

/** Unregister an agent by ID. */
export function createMeshUnregisterHandler(deps: AgentToolDeps) {
  return async (args: { agentId: string }) => {
    const err = requireMesh(deps);
    if (err) return err;
    try {
      const agent = deps.meshCore!.get(args.agentId);
      if (!agent) {
        return jsonContent({ error: `Agent ${args.agentId} not found` }, true);
      }
      if (agent.isSystem) {
        return jsonContent(
          { error: 'System agents cannot be unregistered', code: 'SYSTEM_AGENT' },
          true
        );
      }
      await deps.meshCore!.unregister(args.agentId);
      return jsonContent({ success: true, agentId: args.agentId });
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Unregister failed';
      return jsonContent({ error: message, code: 'UNREGISTER_FAILED' }, true);
    }
  };
}

/**
 * Get aggregate mesh health status. `byProject` is keyed by every agent's
 * folder, so an agent gets it empty, as `GET /api/mesh/status` answers it.
 *
 * @param deps - Shared MCP tool dependencies.
 * @param reader - Who is asking; the person when absent.
 */
export function createMeshStatusHandler(
  deps: AgentToolDeps,
  reader: () => PageCaller = () => ({})
) {
  return async () => {
    const err = requireMesh(deps);
    if (err) return err;
    const status = deps.meshCore!.getStatus();
    const caller = reader();
    const agentAsks = caller.identity !== undefined || caller.agentIdentityPresented === true;
    return structuredJsonContent(agentAsks ? { ...status, byProject: {} } : status);
  };
}

/**
 * Inspect a specific agent — manifest, health status, and its Relay endpoint
 * for integrations. Another agent's private fields are left out ({@link readerFor}).
 *
 * @param deps - Shared MCP tool dependencies.
 * @param reader - Who is asking; the person when absent.
 */
export function createMeshInspectHandler(
  deps: AgentToolDeps,
  reader: () => PageCaller = () => ({})
) {
  return async (args: { agentId: string }) => {
    const err = requireMesh(deps);
    if (err) return err;
    const wired = reachFor(deps);
    if ('error' in wired) return wired.error;
    const result = deps.meshCore!.inspect(args.agentId);
    if (!result) {
      return {
        content: [{ type: 'text' as const, text: `Agent ${args.agentId} not found` }],
        isError: true,
      };
    }
    const readable = await readerFor(deps, reader());
    return structuredJsonContent({
      ...result,
      agent: readable(await asListedAgent(deps.meshCore!, wired.reach, result.agent)),
    });
  };
}

/**
 * Query the agent network topology visible to a given namespace. Another
 * agent's private fields are left out ({@link readerFor}).
 *
 * @param deps - Shared MCP tool dependencies.
 * @param reader - Who is asking; the person when absent.
 */
export function createMeshQueryTopologyHandler(
  deps: AgentToolDeps,
  reader: () => PageCaller = () => ({})
) {
  return async (args: { namespace?: string }) => {
    const err = requireMesh(deps);
    if (err) return err;
    const topology = deps.meshCore!.getTopology(args.namespace ?? '*');
    const readable = await readerFor(deps, reader());
    return structuredJsonContent({
      ...topology,
      namespaces: topology.namespaces.map((ns) => ({ ...ns, agents: ns.agents.map(readable) })),
    });
  };
}

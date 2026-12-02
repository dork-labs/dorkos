/**
 * OpenCode MCP concerns, owned off the runtime facade so `opencode-runtime.ts`
 * stays a thin adapter. Two responsibilities, both keyed by working directory
 * (OpenCode boots one sidecar instance per directory — NOTES.md §1):
 *
 * 1. **Read-only status** ({@link OpenCodeMcpManager.getStatus}, DOR-893) —
 *    surfaces the MCP servers OpenCode loaded for a directory from its own
 *    config, warmed out-of-band and peek-only (never boots the sidecar).
 * 2. **Managed injection** ({@link OpenCodeMcpManager.ensureManaged}, DOR-893) —
 *    registers an agent's ENABLED managed servers into the live sidecar per turn
 *    via `client.mcp.add`, reconciling against what was last injected.
 *
 * The sidecar's add/connect/disconnect mutate only its in-memory per-directory
 * registry (no `opencode.json` write, verified against the pin — NOTES.md §6),
 * so injection is ephemeral, exactly like claude's inline servers.
 *
 * ## The `cwd` here is RAW, and that is a decision (DOR-695)
 *
 * Sessions are now created against the sidecar in the CANONICAL spelling of
 * their directory, because the sidecar was measured storing one spelling and
 * filtering on another. This module was left alone, because its `cwd` is doing
 * two jobs at once: it is the `?directory=` scope the sidecar reads, and it is
 * the key DorkOS looks an agent up by (`meshCore.getByPath`,
 * `resolver.injectableServersForCwd`) and caches status under. Canonicalizing
 * only the wire half would split the two apart; canonicalizing both would
 * re-key an agent registry against paths it was never registered with.
 *
 * **The open question, stated rather than assumed:** a turn now registers its
 * managed servers under the raw spelling while its session lives under the
 * canonical one. Whether the sidecar treats those as one instance or two was
 * NOT measured — the DOR-695 evidence covers `POST`/`GET /session` only — so
 * if agent tools ever go missing on a symlinked project, this is the first
 * place to drive with a real sidecar. Deciding it belongs with the same ADR
 * that settles what "the same directory" means across runtimes.
 *
 * @module services/runtimes/opencode/mcp-manager
 */
import type { OpencodeClient } from '@opencode-ai/sdk';
import type { McpServerEntry } from '@dorkos/shared/transport';
import type { AgentRegistryPort, ManagedMcpServerResolver } from '@dorkos/shared/agent-runtime';
import { partitionReservedMcpServers } from '@dorkos/shared/global-mcp-schemas';
import { managedConfigHeld } from '../../shared/policy/managed-config.js';
import { logger, logError } from '../../../../lib/logger.js';
import { resolveDorkosMcpInjection } from '../../shared/dorkos-mcp-injection.js';
import { DORKOS_MCP_SERVER_NAME } from '../../../core/tool-names/tool-names.js';
import {
  CONNECTOR_RUNTIME_MCP_SERVER_NAME,
  CONNECTOR_RUNTIME_TOOL_TIMEOUT_MS,
  type ConnectorRuntimeMcpInjection,
} from '../../connector-tools.js';
import { enumerateOpenCodeMcpServers } from './mcp-status.js';
import { toOpenCodeMcpServers, type OpenCodeMcpServerConfig } from './mcp-server-config.js';
import type { OpenCodeClientProvider } from '../sessions/session-mapper.js';

/**
 * How long a warmed per-directory MCP-status cache stays fresh before
 * {@link OpenCodeMcpManager.getStatus} kicks a background re-warm. OpenCode MCP
 * config changes out-of-band (the user's `opencode.json`, or `opencode mcp`
 * commands), so a lifetime cache would never reflect edits; a short TTL surfaces
 * them on the next poll while keeping the getter synchronous.
 */
const MCP_STATUS_TTL_MS = 60_000;

/**
 * What one reconcile settled, for a caller that has to describe the result to
 * the agent.
 *
 * Only `dorkosApplied` is reported, and only because the PROMPT depends on it:
 * a turn told it can post in rooms, whose `dorkos` server was never registered,
 * spends itself discovering that. Managed servers need no equivalent — nothing
 * writes prose about them.
 */
export interface EnsureManagedResult {
  /**
   * Whether the `dorkos` tool server is registered on this sidecar for this
   * directory right now. `false` covers every way it is absent: the experiment
   * is off, the directory hosts no agent, a user's own server owns the name, or
   * the add did not report a connected status.
   */
  dorkosApplied: boolean;
  /** Whether this turn's connector-only server registered successfully. */
  connectorApplied: boolean;
}

/** What we last registered into a live sidecar instance for one directory. */
interface InjectedRecord {
  /** The client instance we injected into — a NEW one means the sidecar restarted. */
  client: OpencodeClient;
  /**
   * Server names whose dynamic registration belongs to DorkOS, for targeted
   * disconnect on removal and collision-safe retries. A non-connected HTTP
   * response still proves ownership because the sidecar accepted and retained
   * the named registration; a transport error on a previously owned name keeps
   * that ownership until a later reconcile settles it.
   */
  names: Set<string>;
  /** Names whose most recent add response reported `connected`. */
  appliedNames: Set<string>;
  /** Signature of the desired set, so an unchanged turn is a cheap no-op. */
  signature: string;
  /**
   * Whether every desired (non-collision) server registered successfully. When
   * `false`, the early-return guard is skipped so a transient add failure is
   * retried on the next turn instead of being stranded for the session.
   */
  complete: boolean;
  /** Whose managed servers this directory got, so a removal can reach it between turns. */
  agentCwd: string | null;
}

/**
 * Owns OpenCode's MCP status cache and managed-injection reconciliation. One
 * instance per runtime; the runtime delegates `getMcpStatus`,
 * `setManagedMcpServers`, and per-turn injection to it.
 */
export class OpenCodeMcpManager {
  /** Per-directory status cache (last enumerated servers + warm time). */
  private readonly statusCache = new Map<string, { servers: McpServerEntry[]; warmedAt: number }>();
  /** cwds with an in-flight status warm, so concurrent polls trigger at most one probe each. */
  private readonly warmInFlight = new Set<string>();
  /** Resolver for an agent's enabled managed servers; absent leaves sessions unmanaged. */
  private resolver: ManagedMcpServerResolver | undefined;
  /**
   * The agent registry, when the composition root injected it. Used only to
   * decide whether a directory hosts a registered agent worth minting an
   * identity for — the same guard the Claude and Codex adapters apply before
   * they mint. Absent leaves the `dorkos` tool server uninjected, which is the
   * safe default.
   */
  private meshCore: AgentRegistryPort | undefined;
  /** What managed servers we last injected, per directory. */
  private readonly injectedByCwd = new Map<string, InjectedRecord>();
  /**
   * Managed servers refused this run because their name is already owned by a
   * user-configured OpenCode server (a collision — never overwritten). Overlaid
   * by {@link getStatus} as `failed` entries so the roster shows the conflict.
   */
  private readonly conflictsByCwd = new Map<string, McpServerEntry[]>();

  /**
   * Construct the manager over a sidecar client source.
   *
   * @param provider - Sidecar client source. Status warming uses `peekClient()`
   *   only (never boots); injection receives a live client from the turn.
   */
  constructor(private readonly provider: OpenCodeClientProvider) {}

  /** Inject the managed-server resolver (the DOR-892 seam). */
  setResolver(resolver: ManagedMcpServerResolver): void {
    this.resolver = resolver;
    // A server a person removed leaves chats already running at once (DOR-3872).
    resolver.onChange?.(() => {
      this.retireRemoved().catch((err: unknown) => {
        logger.warn('[OpenCodeRuntime] could not drop a removed MCP server', logError(err));
      });
    });
  }

  /**
   * Whether the `dorkos` tool server is registered on this directory's sidecar
   * right now, as the last reconcile left it (spec `tool-only-room-replies` §D2).
   *
   * The read half of {@link EnsureManagedResult.dorkosApplied}, for a caller
   * that has to know BEFORE the turn rather than during it — a room deciding
   * whether that turn's own words are posted for it. It is the strongest signal
   * there is on this runtime: it accounts for a user's own server owning the name
   * (a collision is never overwritten and never lands in `appliedNames`) and
   * for any non-connected add result, neither of which a configuration read
   * could see.
   *
   * `false` before the first reconcile in a directory, which is correct rather
   * than pessimistic: nothing has been registered yet, so nothing is known to be
   * reachable, and the room keeps posting the turn's text until one turn has run.
   *
   * @param cwd - The session/agent working directory (the `directory` scope).
   * @returns Whether the latest `dorkos` add reported a connected status.
   */
  dorkosApplied(cwd: string): boolean {
    return this.injectedByCwd.get(cwd)?.appliedNames.has(DORKOS_MCP_SERVER_NAME) === true;
  }

  /**
   * Accept the agent registry, so a reconcile can tell whether a directory hosts
   * a registered agent (the identity-mint guard for the `dorkos` tool server).
   *
   * @param meshCore - The agent registry port from the composition root.
   */
  setMeshCore(meshCore: AgentRegistryPort): void {
    this.meshCore = meshCore;
  }

  /**
   * The `dorkos` tool server for a directory, as a one-entry record to fold into
   * the desired set, or `{}` when it must not be injected.
   *
   * OpenCode's sidecar is one shared process with a fixed environment. The
   * runtime therefore passes its short-lived turn binding in this server's own
   * headers; the loopback listener derives identity and session facts from the
   * verified binding.
   *
   * @param cwd - The agent lookup key — the ANCHORED agent path the runtime
   *   resolved for this turn (DOR-2091), which is the agent's own directory even
   *   when the turn stands in its room worktree. Looked up exactly: the prefix
   *   of a path is never an identity.
   */
  private async resolveDorkosServer(
    cwd: string,
    runtimeTools?: ConnectorRuntimeMcpInjection
  ): Promise<Record<string, OpenCodeMcpServerConfig>> {
    const agent = this.meshCore?.getByPath(cwd);
    const injection = await resolveDorkosMcpInjection(agent ? cwd : undefined, runtimeTools);
    if (!injection) return {};
    return {
      [DORKOS_MCP_SERVER_NAME]: {
        type: 'remote',
        url: injection.url,
        headers: injection.headers,
        enabled: true,
        // A DorkOS tool that asks now holds for the person's answer (C10-5b): the same
        // ceiling as the connections server, not the MCP client's one-minute default.
        timeout: CONNECTOR_RUNTIME_TOOL_TIMEOUT_MS,
      },
    };
  }

  /**
   * Last-known MCP servers OpenCode loaded for a directory, or `null` until the
   * first successful warm. Kicks a background re-warm when the cache is missing
   * or stale, then returns the current value immediately (the getter is
   * synchronous by the {@link AgentRuntime} contract).
   *
   * Any managed server refused this session as a name collision with a
   * user-configured server is overlaid as a `failed` entry (replacing the
   * user's own live entry under the shared name), so the roster shows the
   * conflict rather than silently rendering the user's server as if it were the
   * managed one.
   *
   * @param cwd - Absolute project directory (the `directory` scope).
   */
  getStatus(cwd: string): McpServerEntry[] | null {
    this.maybeWarm(cwd);
    const base = this.statusCache.get(cwd)?.servers ?? null;
    const conflicts = this.conflictsByCwd.get(cwd);
    if (!conflicts || conflicts.length === 0) return base;
    const byName = new Map((base ?? []).map((entry) => [entry.name, entry]));
    for (const conflict of conflicts) byName.set(conflict.name, conflict);
    return [...byName.values()];
  }

  /**
   * Kick a background status warm for a cwd when warranted: none already in
   * flight for it, and either never warmed or last warmed longer than
   * {@link MCP_STATUS_TTL_MS} ago. Fire-and-forget.
   */
  private maybeWarm(cwd: string): void {
    if (this.warmInFlight.has(cwd)) return;
    const cached = this.statusCache.get(cwd);
    if (cached && Date.now() - cached.warmedAt < MCP_STATUS_TTL_MS) return;
    this.warmInFlight.add(cwd);
    void this.warm(cwd).finally(() => this.warmInFlight.delete(cwd));
  }

  /**
   * Warm the status cache for a cwd from the RUNNING sidecar. A cold sidecar
   * (`peekClient()` is null) is a no-op — never boot to serve a read-only
   * roster. A genuine probe failure ({@link enumerateOpenCodeMcpServers} returns
   * `null`) leaves the cache untouched so the next read retries; success
   * (including an empty list) caches the result and stamps the TTL.
   */
  private async warm(cwd: string): Promise<void> {
    const client = this.provider.peekClient();
    if (!client) return;
    const servers = await enumerateOpenCodeMcpServers(client, cwd);
    if (servers !== null) {
      this.statusCache.set(cwd, { servers, warmedAt: Date.now() });
    }
  }

  /** The directory's instance disposed its in-memory MCP registrations. */
  forgetDirectory(cwd: string): void {
    this.injectedByCwd.delete(cwd);
    this.conflictsByCwd.delete(cwd);
    this.statusCache.delete(cwd);
  }

  /**
   * Reconcile the sidecar's live managed MCP servers for a directory to match
   * the agent's ENABLED set (spec `mcp-server-management` §6). Registers each
   * enabled managed server via `client.mcp.add` (which connects it) and
   * disconnects any WE previously injected that is no longer enabled. `sse`
   * servers are dropped with a one-line debug log — OpenCode has no SSE
   * transport (mirrors codex's safe-withhold), never mismapped onto HTTP.
   *
   * ## Never clobbers a user's own server
   *
   * A managed server whose name is already owned by a user-configured OpenCode
   * server (present in the live `GET /mcp` set but never injected by us) is a
   * COLLISION: it is skipped, logged, and surfaced as a `failed` conflict via
   * {@link getStatus} — never `mcp.add`-ed over the user's server. And the
   * disconnect loop iterates only `appliedNames` (servers WE most recently
   * connected), so a user's server can never be disconnected either.
   *
   * ## Cheap hot path, honest failure handling
   *
   * A repeat turn with the SAME live sidecar instance, an unchanged desired set,
   * AND a previous run that fully applied is a no-op (no round trip). A new
   * client instance means the sidecar restarted and dropped its in-memory
   * registry, so everything is re-added and nothing is removed. Adds are
   * best-effort and never fail the turn, but only names that ACTUALLY connected
   * are recorded — a transport failure or non-connected response leaves
   * `complete: false`, so the next turn retries it instead of stranding it. A
   * non-connected HTTP response remains DorkOS-owned for collision-safe retry
   * while staying out of the applied signal; a transport failure on a new name
   * records no ownership.
   *
   * @param client - The live sidecar client for this turn.
   * @param cwd - The session/agent working directory (the `directory` scope).
   * @param connectorTools - This turn's runtime binding, when it has one.
   * @param agentCwd - Whose managed servers and `dorkos` entry this turn gets:
   *   the agent path the runtime anchored the turn to (DOR-2091), defaulting to
   *   `cwd`; `null` when the turn anchors to nobody, which gets neither.
   */
  async ensureManaged(
    client: OpencodeClient,
    cwd: string,
    connectorTools?: ConnectorRuntimeMcpInjection,
    agentCwd: string | null = cwd,
    full = false
  ): Promise<EnsureManagedResult> {
    const held = await managedConfigHeld(agentCwd ?? undefined, cwd, full, this.meshCore);
    // DorkOS's own names never reach OpenCode as a managed server (DOR-3600).
    const managed =
      !held && this.resolver && agentCwd !== null
        ? toOpenCodeMcpServers(
            partitionReservedMcpServers(this.resolver.injectableServersForCwd(agentCwd)).kept
          )
        : { servers: {}, skipped: [], withheld: [] };
    if (managed.withheld.length > 0) {
      logger.warn(
        '[OpenCodeRuntime] left the agent browser out: OpenCode cannot hold back one of its tools',
        { cwd, withheld: managed.withheld }
      );
    }
    if (managed.skipped.length > 0) {
      logger.debug(
        '[OpenCodeRuntime] skipped SSE managed MCP servers — OpenCode has no SSE transport',
        { cwd, skipped: managed.skipped }
      );
    }

    // The `dorkos` tool server is resolved on EVERY reconcile from this exact
    // turn's binding (spec `tool-only-room-replies` §D4). It is written LAST so
    // a managed server can never shadow the name DorkOS owns.
    const servers: Record<string, OpenCodeMcpServerConfig> = {
      ...managed.servers,
      ...(agentCwd !== null ? await this.resolveDorkosServer(agentCwd, connectorTools) : {}),
      ...(connectorTools
        ? {
            [CONNECTOR_RUNTIME_MCP_SERVER_NAME]: {
              type: 'remote' as const,
              url: connectorTools.url,
              headers: connectorTools.headers,
              enabled: true,
              // OpenCode applies a remote server's `timeout` to each tool call
              // too; without it a call gets the MCP client's one-minute
              // default, far shorter than an access request holds for the
              // person's answer. It also bounds connecting to this loopback
              // listener, which answers or refuses at once.
              timeout: CONNECTOR_RUNTIME_TOOL_TIMEOUT_MS,
            },
          }
        : {}),
    };

    // Every turn gets a fresh bearer and binding headers, so it gets a distinct
    // signature. The no-op early return below therefore cannot reuse a prior
    // turn's authority: the server is re-added with the exact current binding.
    // That falls out of hashing the whole desired set rather than its names,
    // and is pinned by a test.
    const signature = JSON.stringify(servers);
    const prev = this.injectedByCwd.get(cwd);
    // Nothing desired and nothing we ever injected here: no reconcile to do, and
    // — the reason this guard is worth its lines — no `GET /mcp` round trip on
    // every turn of an install that has neither managed servers nor the DorkOS
    // tools switched on. That is the common case, and it used to be served by an
    // early return on a missing resolver, which the `dorkos` entry made wrong.
    if (Object.keys(servers).length === 0 && prev === undefined) {
      return { dorkosApplied: false, connectorApplied: false };
    }
    const sameInstance = prev !== undefined && prev.client === client;
    // Same live instance, identical desired set, AND everything applied last
    // run → nothing to do. A prior partial failure (`complete: false`) falls
    // through so the failed add is retried.
    if (sameInstance && prev.signature === signature && prev.complete) {
      return {
        dorkosApplied: prev.appliedNames.has(DORKOS_MCP_SERVER_NAME),
        connectorApplied: prev.appliedNames.has(CONNECTOR_RUNTIME_MCP_SERVER_NAME),
      };
    }

    // Names WE own on THIS live instance. On a new instance the sidecar's
    // in-memory registry was wiped, so we own nothing yet (and any name already
    // present is a user-configured server reloaded from its own config).
    const previouslyOwnedNames = sameInstance ? prev.names : new Set<string>();
    // The live server set, to tell a user-configured collision from a name we
    // own. Best-effort: a failed read (usually an unreachable sidecar, where
    // `mcp.add` would fail too and record nothing) yields an empty set, so we
    // fall back to injecting rather than inventing a false conflict.
    const liveNames = await this.readLiveServerNames(client, cwd);

    const desiredNames = new Set(Object.keys(servers));
    // Disconnect only currently-connected names WE injected that are no longer
    // desired — never a user's server. OpenCode retains disconnected dynamic
    // config as `disabled`, so ownership persists for this client instance even
    // though the name leaves `appliedNames` below.
    // A disconnect that fails leaves the server connected, so it stays applied
    // and the record incomplete: the next turn tries again (DOR-3872).
    const stillConnected = new Set<string>();
    if (sameInstance) {
      for (const name of prev.appliedNames) {
        if (!desiredNames.has(name) && !(await this.disconnect(client, cwd, name)))
          stillConnected.add(name);
      }
    }

    const ownedNames = new Set(previouslyOwnedNames);
    const appliedNames = new Set<string>(stillConnected);
    const conflicts: McpServerEntry[] = [];
    let complete = stillConnected.size === 0;
    for (const [name, config] of Object.entries(servers)) {
      // A name already on the sidecar that we did NOT inject belongs to the
      // user — skip it rather than overwrite their server (and it stays out of
      // `ownedNames`, so we never disconnect it later).
      if (liveNames.has(name) && !previouslyOwnedNames.has(name)) {
        conflicts.push({
          name,
          type: config.type === 'remote' ? 'http' : 'stdio',
          // Whose server the person can actually rename depends on which one is
          // DorkOS's. For a managed server the remedy is to rename it; for
          // `dorkos` that remedy is impossible — DorkOS owns that name and
          // cannot move off it — so the honest instruction is to rename THEIR
          // server instead.
          status: 'failed',
          error:
            name === DORKOS_MCP_SERVER_NAME
              ? `a server named "${name}" is already configured in OpenCode — rename yours so DorkOS can inject its tools`
              : `"${name}" is already configured in OpenCode — rename the managed server to inject it`,
        });
        logger.warn(
          `[OpenCodeRuntime] managed MCP server "${name}" collides with a user-configured OpenCode server — not injected`,
          { cwd }
        );
        continue;
      }
      try {
        // Raw `cwd`, deliberately — see this module's DOR-695 note.
        const result = await client.mcp.add({ query: { directory: cwd }, body: { name, config } });
        if (result.error !== undefined) {
          throw new Error(JSON.stringify(result.error));
        }
        const status = result.data?.[name];
        if (status !== undefined) ownedNames.add(name);
        if (status?.status !== 'connected') {
          throw new Error(
            `OpenCode reported MCP server status "${status?.status ?? 'missing'}" after registration`
          );
        }
        appliedNames.add(name);
      } catch (err) {
        complete = false;
        logger.warn(
          `[OpenCodeRuntime] failed to inject managed MCP server "${name}"`,
          logError(err)
        );
      }
    }
    this.injectedByCwd.set(cwd, {
      client,
      names: ownedNames,
      appliedNames,
      signature,
      complete,
      agentCwd,
    });
    if (conflicts.length > 0) this.conflictsByCwd.set(cwd, conflicts);
    else this.conflictsByCwd.delete(cwd);
    // Only a name whose add reported `connected` is in `appliedNames`, so a
    // collision, transport error, and non-connected status all report `false`
    // here — which is the point: the caller uses this to decide whether to tell
    // the agent it has room tools.
    return {
      dorkosApplied: appliedNames.has(DORKOS_MCP_SERVER_NAME),
      connectorApplied: appliedNames.has(CONNECTOR_RUNTIME_MCP_SERVER_NAME),
    };
  }

  /**
   * The names of every MCP server currently loaded on the sidecar for a
   * directory (`GET /mcp`). Used to distinguish a user-configured server from
   * one we injected. Best-effort — a failed read returns an empty set (see
   * {@link ensureManaged}).
   */
  private async readLiveServerNames(client: OpencodeClient, cwd: string): Promise<Set<string>> {
    try {
      // Raw `cwd`, deliberately — see this module's DOR-695 note.
      const result = await client.mcp.status({ query: { directory: cwd } });
      return result.data === undefined ? new Set() : new Set(Object.keys(result.data));
    } catch (err) {
      logger.debug(
        '[OpenCodeRuntime] MCP live-set read failed — assuming no collisions',
        logError(err)
      );
      return new Set();
    }
  }

  /**
   * Disconnect, in every directory, the managed servers an agent no longer gets,
   * without waiting for that directory's next turn: a person who removed, turned
   * off or narrowed a server sees it go from chats already running (DOR-3872).
   * DorkOS's own servers are never touched. A failed disconnect stays applied, so
   * the directory's next turn tries again.
   */
  async retireRemoved(): Promise<void> {
    const resolver = this.resolver;
    if (!resolver) return;
    for (const [cwd, record] of this.injectedByCwd) {
      if (record.agentCwd === null) continue;
      const now = new Set(Object.keys(resolver.injectableServersForCwd(record.agentCwd)));
      for (const name of [...record.appliedNames]) {
        if (name === DORKOS_MCP_SERVER_NAME || name === CONNECTOR_RUNTIME_MCP_SERVER_NAME) continue;
        if (now.has(name)) continue;
        if (await this.disconnect(record.client, cwd, name)) record.appliedNames.delete(name);
        else record.complete = false;
      }
    }
  }

  /**
   * Disconnect one previously-injected managed server from the live sidecar
   * (best-effort). `true` once the sidecar took it.
   */
  private async disconnect(client: OpencodeClient, cwd: string, name: string): Promise<boolean> {
    try {
      // Raw `cwd`, deliberately — see this module's DOR-695 note.
      await client.mcp.disconnect({ path: { name }, query: { directory: cwd } });
      return true;
    } catch (err) {
      logger.warn(
        `[OpenCodeRuntime] failed to disconnect managed MCP server "${name}"`,
        logError(err)
      );
      return false;
    }
  }
}

/**
 * The read-only carve-out for the login-off `/mcp` surface (DOR-278).
 *
 * When login is off and no `MCP_API_KEY` override is set, the external MCP
 * endpoint requires the per-instance local token on every mutating call. The one
 * exception is tools annotated `readOnlyHint: true` — health checks,
 * introspection, and listings stay tokenless so a `curl` demo still works with no
 * config. {@link readOnlyMcpToolNames} is the single source of truth the
 * `mcp-auth` middleware consults for that carve-out.
 *
 * **Fail-closed by construction:** any tool name NOT in this set is treated as
 * GUARDED. A newly added tool therefore defaults to token-required until it is
 * both annotated `readOnlyHint: true` AND admitted to this set — and the
 * drift-guard test (`__tests__/tool-security.test.ts`) fails the build if this
 * set ever diverges from the live `tools/list` annotations. Before boot hands
 * this module the composed registry, the set is empty: nothing is tokenless.
 *
 * **Read-only is necessary and not sufficient.** A tool may be annotated
 * `readOnlyHint: true` and still require a token, and the ones that do are named
 * in {@link GUARDED_READ_ONLY_TOOL_NAMES} rather than left as a silent gap; the
 * drift guard checks `carve-out ∪ deliberately-guarded === live read-only`, so
 * neither set can drift and no tool can fall between them.
 *
 * The set has two sources, unioned here:
 *
 * - Registry capabilities contribute their carve-out tool names by DERIVATION:
 *   a capability opts in on its own declaration with
 *   `surfaces.mcp.readOnlyCarveOut: true`, and {@link readOnlyCarveOutToolNames}
 *   reads that flag from the composed registry boot hands in
 *   ({@link bindReadOnlyMcpToolRegistry}). There is no list of domains to keep
 *   in sync, and this module imports no domain and not the composition root
 *   (spec `computer-side-starts-alone` §5.1, C9b): every capability the registry
 *   holds is under the drift guard.
 * - The tools still registered by hand (binding, agent-extension, mesh,
 *   relay) are listed literally in {@link LEGACY_READ_ONLY_TOOL_NAMES} until
 *   their groups become capabilities (C9b).
 *
 * @module services/core/external-mcp/tool-security
 */
import { readOnlyCarveOutToolNames, type CapabilityRegistry } from '../capabilities/index.js';

/**
 * Read-only tool names from domains NOT yet migrated onto the Capability
 * Registry (binding, agent-extension, mesh, relay). Each is still
 * hand-registered with `readOnlyHint: true` on the external server; they move
 * out of this list and into a `readOnlyCarveOut` capability flag as their
 * domains migrate. Mirrors the `readOnlyHint` audit in
 * `specs/mcp-local-auth-posture`.
 *
 * ## Why this list is written out rather than derived (DOR-499)
 *
 * These names are the `observe`-tier hand tools that reach the external
 * server, so deriving them from `MCP_TOOL_TIERS` would produce an identical set
 * today. That was considered and rejected, because the two lists mean different
 * things and only one of them is a security boundary:
 *
 * - A tier answers "does calling this need a person's approval". `observe` is
 *   chosen freely, and it is the DEFAULT-ish choice for anything that mostly
 *   reads.
 * - This list answers "may this be called with NO CREDENTIAL AT ALL when login
 *   is off". That is a much stronger claim, and it must be made deliberately,
 *   one tool at a time.
 *
 * Deriving it would convert the module's fail-closed property into a fail-open
 * one: the next `observe` tool anybody adds would join the tokenless carve-out on
 * its own, silently, as a side effect of picking a tier. A list that must be
 * edited by hand is the point here — the cost of one extra line is what buys the
 * guarantee that nothing reaches the unauthenticated surface by accident.
 *
 * The relationship is still pinned, in the safe direction: `mcp-tool-gate.test.ts`
 * asserts that every name here is `observe` tier and that no `destructive` tool
 * appears. That catches a mistake without letting the tier table grant anything.
 */
const LEGACY_READ_ONLY_TOOL_NAMES: readonly string[] = [
  // binding
  'binding_list',
  // relay
  'relay_list_endpoints',
];

/**
 * Tools that ARE read-only and are deliberately kept OUT of the tokenless
 * carve-out — the one place a `readOnlyHint: true` tool may still require a
 * token, written down so it is a decision rather than an oversight.
 *
 * `readOnlyHint` answers "does this change anything?" and the carve-out answers
 * "may a caller with no credential reach it?", and those are not the same
 * question. Every entry here is read-only and, until this list existed, the drift
 * guard's equality forced them to be tokenless too.
 *
 * The rooms reads (room-participation spec §10.3, agent-memory spec D6) are the
 * only members: they return **other members' messages**, which is the same
 * content the HTTP room routes serve behind the session gate. A `curl` demo that
 * works with no config is worth a health check and a listing; it is not worth
 * somebody's conversations. Membership still gates them on every surface — this
 * decides only whether an unauthenticated local caller may ask at all.
 *
 * **Four of them return no message at all, and are here anyway.** What
 * `list_member_rooms`, `get_room` and `find_room` return is the shape of
 * somebody's install — which channels exist, who is in them, what they are
 * about, when they were last used — and on the login-off surface a tokenless
 * caller resolves to the install owner, so "the rooms you are in" would answer
 * for the operator. A room list is not a health check, and neither is a roster.
 * `find_room` is the sharpest of the three: it needs no room id at all, so a
 * tokenless caller could ask which rooms hold a named person and get the answer
 * in one hop. `room_repo_status` is the fourth, and returns the shape of
 * somebody's WORK rather than their install — which agents hold a working copy
 * of a room's repo and what each of them has not merged yet.
 *
 * **`read_canvas` is the eighth, and the first that is not a message read.** A
 * room's shared canvas holds what its members put in front of each other — a
 * plan, a page, a file somebody is pointing at — so it is third-party content by
 * the same argument the six above make, and one of its answers goes further than
 * any of them: a FILE document names a real path, and on the login-off surface a
 * tokenless caller resolves to the install owner, whose working directory would
 * satisfy the §8.1 reader rule for trees the asking session has no business in.
 * The rule is what keeps that safe under a real identity; it is not what should
 * be deciding it for no identity at all.
 *
 * **`list_my_permissions` is the ninth** (spec `agent-permissions` D9),
 * **`accounts_usage` the tenth** (spec `claude-account-fleet` D2), and
 * `heartbeat_status` and `memory_read` follow: see their lines below.
 *
 * **Adding a name here needs an argument, and removing one needs a better one.**
 * The drift guard reads this list, so a tool that quietly acquires
 * `readOnlyCarveOut: true` still fails the build.
 */
export const GUARDED_READ_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
  'read_room_history',
  'search_room_history',
  'list_member_rooms',
  'search_member_rooms',
  'get_room',
  'find_room',
  // `room_repo_status` returns no message either, and is here for the same
  // reason `list_member_rooms` is: it is the shape of somebody's work — which
  // agents are in a room, what each of them has not merged yet — and on the
  // login-off surface a tokenless caller resolves to the install owner, so it
  // would answer for them.
  'room_repo_status',
  // The room's shared canvas (DOR-1999): what its members put in front of each
  // other, and — for a file document — a path on this machine read as the caller.
  // See the paragraph above.
  'read_canvas',
  // What an agent may do here, per area and per action (spec `agent-permissions`
  // D9). No message and no content, but it is the permission posture of the
  // install, and for an identified caller its own exceptions. A tokenless caller
  // would get the defaults, which a health check has no need of; an agent asks
  // with its identity, and that is who the answer is for.
  'list_my_permissions',
  // How much of each of the operator's Claude subscriptions is used, and when
  // each resets (spec `claude-account-fleet` D2). No message and no content, but
  // it is the operator's billing state and the folders their accounts live in,
  // which a tokenless health check has no need of.
  'accounts_usage',
  // Where an agent in a room could move (re-seat): the owner's accounts, their
  // usage and why each can or cannot take it. Billing state again, so guarded.
  'reseat_room_agent_options',
  // What an agent did on its own: its beats, what it holds and its measures
  // (spec `heartbeats` §13). Counts and summaries only, but it is the shape of
  // somebody's work, which a tokenless health check has no need of.
  'heartbeat_status',
  // An agent's own notes files (ADR 261017-153539): what it wrote down to
  // carry between chats, which a tokenless caller has no business reading.
  // It answers only for a caller with an agent identity anyway; this keeps a
  // tokenless one from asking at all.
  'memory_read',
  // What every agent is told, as a template (spec `context-viewer` phase 3).
  // No values and no other agent's details, but it is the install's working
  // rules and tool guidance, and `my_next_turn` answers for a caller's own
  // agent. A tokenless health check has no need of either.
  'agent_instructions',
  // `get_agent` reads like `agent.current`, and needs the local token.
  'get_agent',
  // `relay_list_adapters` needs the local token.
  'relay_list_adapters',
  // `relay_get_trace` needs the local token.
  'relay_get_trace',
  // `list_extensions` and `get_extension_errors` need the local token.
  'list_extensions',
  'get_extension_errors',
  // The agent directory reads need the local token.
  'mesh_list',
  'mesh_inspect',
  'mesh_query_topology',
  'mesh_status',
]);

/** The registry the carve-out reads, once boot has composed it. */
let boundRegistry: Pick<CapabilityRegistry, 'capabilities'> | undefined;

/** The empty set: what is tokenless before boot hands in the registry. */
const NONE: ReadonlySet<string> = new Set<string>();

/** One computed set per list of capabilities, so a request costs one lookup. */
const setsByList = new WeakMap<readonly unknown[], ReadonlySet<string>>();

/**
 * The exact set of externally-registered MCP tools annotated `readOnlyHint:
 * true` that a caller with no credential may call on the login-off `/mcp`
 * surface: the registry's `readOnlyCarveOut` capabilities plus the legacy
 * hand-registered read-only tools. Any tool NOT in this set is guarded.
 *
 * Read from the list the registry holds now, so a capability contributed after
 * boot is judged by its own declaration too.
 *
 * @param registry - The composed registry.
 */
export function readOnlyMcpToolNamesOf(
  registry: Pick<CapabilityRegistry, 'capabilities'>
): ReadonlySet<string> {
  const list = registry.capabilities;
  let names = setsByList.get(list);
  if (!names) {
    names = new Set<string>([...LEGACY_READ_ONLY_TOOL_NAMES, ...readOnlyCarveOutToolNames(list)]);
    setsByList.set(list, names);
  }
  return names;
}

/**
 * Hand this module the composed registry, at boot. Until it is called (and
 * after it is called with `undefined`), {@link readOnlyMcpToolNames} is empty,
 * so every `/mcp` call needs a token: fail-closed.
 *
 * @param registry - The registry boot composed, or `undefined` to unbind it.
 */
export function bindReadOnlyMcpToolRegistry(
  registry: Pick<CapabilityRegistry, 'capabilities'> | undefined
): void {
  boundRegistry = registry;
}

/**
 * The tokenless read set for the registry boot handed in, read at request
 * time; empty before boot binds one.
 */
export function readOnlyMcpToolNames(): ReadonlySet<string> {
  return boundRegistry ? readOnlyMcpToolNamesOf(boundRegistry) : NONE;
}

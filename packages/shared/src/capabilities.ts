/**
 * Serializable catalog types for the DorkOS Capability Registry.
 *
 * A capability is declared exactly once in its owning server domain (id,
 * model-facing description, Zod input/output, permission tier, handler) and
 * every agent-facing surface — the two MCP servers, the CLI operator verbs,
 * OpenAPI paths, and the `GET /api/capabilities` self-description — is derived
 * from that single declaration (spec `capability-registry`).
 *
 * This module is the SERIALIZABLE half of that contract: the JSON-shaped catalog an agent, the
 * CLI, or (later) the app consumes over the wire, with Zod schemas already converted to JSON
 * Schema and the handler dropped. It carries no runtime dependencies (no Zod, no Node built-ins)
 * so it is safe to import from any surface — server, CLI, or browser. The runtime half —
 * `CapabilityDefinition`, `composeRegistry`, and the JSON-Schema/hash serialization that
 * produces these shapes — lives server-side in `apps/server/src/services/core/capabilities/`.
 *
 * @module capabilities
 */
import type {
  AccountDecisionOwnerOnly,
  AccountOwnerCopy,
  FrontDoorSubject,
  PersonAtThisComputerCopy,
  HttpCallerBar,
  HttpInputRefusal,
  HttpStepUp,
  LocalBrowserPersonOnly,
  PersonBarCopy,
} from './capability-caller-bars.js';
import type { HttpAnswerSurface, HttpSuccessStatus } from './capability-http-answers.js';
import type { HttpExperiment } from './capability-experiments.js';
import type { HttpRequestFact } from './capability-request-facts.js';

/**
 * The ordered permission tiers a capability can declare, widest-blast-radius
 * last. Enforced server-side at every agent-facing choke point (spec
 * `agent-trust` §3.2): `observe` and `act` proceed, and a `destructive`
 * capability reached by an identified agent needs a person's approval first.
 *
 * - `observe` — pure reads; no state mutation.
 * - `act` — mutates local state (config, agent manifests, installs).
 * - `destructive` — deletes or unregisters a resource.
 */
export const CAPABILITY_TIERS = ['observe', 'act', 'destructive'] as const;

/** A capability's permission tier. One of {@link CAPABILITY_TIERS}. */
export type CapabilityTier = (typeof CAPABILITY_TIERS)[number];

/**
 * What a destructive action's consent is about, when it is more than the
 * action itself. `'third-party-code'`: the action puts code someone else wrote
 * where DorkOS will run it (adding or changing an MCP server's command), so an
 * area-level Allowed still asks (ADR `261006-225605`). Every other destructive
 * action runs, recorded, when its area is Allowed.
 *
 * `'standing-grant'`: the action arms work that runs later with nobody
 * watching, or decides how much that work may do (a scheduled task's mode or
 * its approval, DOR-3703). An area-level Allowed still asks for it at any
 * tier: only a setting for the action itself may allow it.
 */
export type ActionConsent = 'third-party-code' | 'standing-grant';

/** The two MCP servers a capability's tool surface can be advertised on. */
export type McpServerId = 'in-session' | 'external';

/**
 * What an API operation promises an outside caller (ADR `261123-170832`),
 * carried as `x-stability` on every operation in the OpenAPI document:
 *
 * - `stable`: meant for outside callers. It changes only by a breaking change
 *   that fixes every caller in the repo and says so in the changelog.
 * - `preview`: new or still being reshaped. Published, with a note that it may
 *   change in any release.
 * - `internal`: only DorkOS's own app, command line or desktop app calls it.
 *   Served, but left out of the published document and the site.
 */
export const API_STABILITIES = ['stable', 'preview', 'internal'] as const;

/** One of {@link API_STABILITIES}. */
export type ApiStability = (typeof API_STABILITIES)[number];

/**
 * HTTP methods a capability's `http` surface can project into OpenAPI.
 * Lowercase to match the OpenAPI document's path-item method keys.
 */
export type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

/**
 * A JSON Schema object (draft 2020-12), as produced from a capability's Zod
 * schema by the server's native `z.toJSONSchema` conversion. Kept structural
 * (a plain object map) so this module stays free of a JSON-Schema dependency.
 */
export type JsonSchema = Record<string, unknown>;

/**
 * The two MCP tool-annotation hints that vary WITHIN a permission tier and so
 * cannot be regenerated from {@link CapabilityTier} alone.
 *
 * In the phase-1 descriptor tables both hints split tier-siblings apart:
 * `check_update` / `marketplace_search` / `marketplace_get` /
 * `marketplace_recommend` / `marketplace_install` are `openWorldHint: true`
 * while their tier-mates are `false`; `update_agent` / `config_patch` are
 * `idempotentHint: true` while `marketplace_install` / `marketplace_create_package`
 * are `false`. A capability carries these two overrides, plus a `destructiveHint`
 * that may only raise; the other hints are derived from tier by the adapter
 * (see {@link McpSurface}).
 */
export interface McpToolHints {
  /** Whether the tool touches an external, open world (e.g. a remote fetch). */
  openWorldHint?: boolean;
  /** Whether repeat calls with the same args converge (no cumulative effect). */
  idempotentHint?: boolean;
  /**
   * Mark a tool below the `destructive` tier destructive to an MCP client anyway, as a
   * hand tool's preset did (`binding_delete`, C9b). It may only RAISE the hint: compose
   * refuses any other value (Security S1), and a `destructive` tier is destructive already.
   */
  destructiveHint?: true;
}

/**
 * The MCP projection of a capability: the stable phase-1 tool name it answers
 * to, which server(s) advertise it, whether it belongs to the read-only
 * carve-out that stays reachable on the tokenless external surface, and the
 * per-tool annotation hints that a tier cannot express.
 *
 * The MCP `readOnlyHint` and `destructiveHint` are NOT declared here: the
 * transport adapter (task 2.2) derives them from {@link CapabilityTier}
 * (`observe` → `readOnlyHint: true`; `destructive` → `destructiveHint: true`).
 * Because the MCP SDK defaults `destructiveHint` to `true`, that adapter must
 * emit `destructiveHint: false` EXPLICITLY for every non-`destructive` tool —
 * otherwise `observe`/`act` tools would be mislabeled destructive.
 */
export interface McpSurface {
  /** Registered MCP tool name, e.g. `config_get` (a frozen phase-1 contract). */
  toolName: string;
  /** Which MCP servers advertise this tool. */
  servers: McpServerId[];
  /**
   * When `true`, this tool is derived into the server's tokenless read set — the set
   * reachable without the local token in login-off mode. Only ever set on
   * `observe`-tier tools; mutating tools must omit it.
   */
  readOnlyCarveOut?: boolean;
  /**
   * The two MCP hints that vary within a tier and so can't be derived from it.
   * Omit when both match the tier defaults the adapter applies (open-world and
   * idempotent both `false`). See {@link McpToolHints}.
   */
  annotations?: McpToolHints;
  /**
   * `'drop'` lists and parses the input without `.strict()`, so an argument the
   * tool does not know is dropped rather than refused. Only the tools that moved
   * off the hand gate declare it (spec `computer-side-starts-alone` §5.1): their
   * hand form dropped unknown arguments, and no call that works may fail.
   */
  unknownArguments?: 'drop';
  /**
   * `'description'` derives the tool's search hint from its description, as the
   * hand-registered tools' hints were, instead of from its title. Kept so a
   * moved tool's hint, which the model reads, stays the same.
   */
  searchHintFrom?: 'description';
  /**
   * The tool's result carries `structuredContent` and the external server lists
   * the capability's `output` as its `outputSchema`, as the hand tool did.
   */
  structuredOutput?: true;
}

/**
 * The CLI projection of a capability: the operator verb (and optional
 * subcommand) whose internals dispatch through this capability's id.
 */
export interface CliSurface {
  /** Top-level operator verb, e.g. `config` or `agent`. */
  verb: string;
  /** Optional subcommand under the verb, e.g. `get` in `config get`. */
  subcommand?: string;
}

/**
 * Who may call a capability. `person` means only a person: an agent caller is
 * refused with `person_only` before the handler runs, inside
 * `registry.invoke` whatever door it came through, and the capability may not
 * declare an MCP surface. Absent means anyone the tier gate lets through.
 */
export type HttpAudience = 'person';

/** The refusal code a person-only capability answers an agent or program with (`403 person_only` over HTTP). */
export const PERSON_ONLY_CODE = 'PERSON_ONLY';

/** The sentence a person-only capability refuses an agent or program with. */
export const PERSON_ONLY_MESSAGE = 'Only a person can do this, not an agent.';

/**
 * The fixed sentences a person-only capability may refuse an agent with instead of
 * {@link PERSON_ONLY_MESSAGE}, each naming the tool the agent uses for the same job
 * ({@link HttpSurface.agentsUse}). Only these are ever sent, so a new one is an edit here.
 */
export const PERSON_ONLY_AGENT_HINTS = [
  'Agents make and change to-dos with todo_add and todo_update.',
  'Agents run a to-do they gave again with todo_run_again.',
  'Agents change their own promises with todo_promise_update.',
  'Agents scan for, register and remove agents with mesh_discover, mesh_register and mesh_unregister.',
  'Agents hide a folder from discovery with mesh_deny.',
  'Agents read a heartbeat with heartbeat_status.',
  'Agents stop another chat with chat_stop.',
] as const;

/**
 * What a key with `own` reach is told by the reach gate and the capability doors
 * when only the person may use one: where its owner widens it (spec `send-to-an-agent` §8.7, DOR-5325).
 */
export const KEY_REACH_REFUSAL =
  'This key reaches only its own chats. Its owner can set What it may read to All chats in ' +
  'DorkOS: Settings → Login & security → Programs.';

/** One of {@link PERSON_ONLY_AGENT_HINTS}. */
export type PersonOnlyAgentHint = (typeof PERSON_ONLY_AGENT_HINTS)[number];

export * from './capability-caller-bars.js';
export * from './capability-experiments.js';
export * from './capability-http-answers.js';
export * from './capability-request-facts.js';

/**
 * A check the mount runs before anything else on a path, before any bar
 * ({@link HttpSurface.precheck}): the answer a hand group's middleware gave
 * first, kept first once its routes moved onto the mount.
 *
 * - `connector-store`: `503` when the connected-apps store's migration
 *   failed, as every `/api/connectors` route answered.
 * - `hosted-spaces`: `spaces_disabled` while spaces are off, as the hosted-space
 *   gate in front of `/api/cloud/communities` answered every write.
 * - `hub-account-link`: `hub_linked_by_cloud` on a hub, whose DorkOS account
 *   link belongs to DorkOS Cloud, as the link writes answered there.
 * - `marketplace`: the marketplace-off `503` (`marketplace_needs_relay` or
 *   `marketplace_not_started`, with its one sentence) while the marketplace did
 *   not start or its first extension scan failed, as every `/api/marketplace`
 *   path answered.
 * - `relay`: the bare `/api` 404 while Relay is off or did not start, as a
 *   path under `/api/relay` answered with its routes unmounted.
 * - `relay-connections`: the same 404 while Relay or its chat-connection
 *   manager is not running, as the connection routes answered unmounted.
 * - `computers`: the same 404 while this server holds no agent computer, as
 *   a path under `/api/computers` answered with its routes unmounted.
 */
export type HttpPrecheck =
  | 'connector-store'
  | 'hosted-spaces'
  | 'hub-account-link'
  | 'marketplace'
  | 'relay'
  | 'relay-connections'
  | 'computers';

/**
 * The HTTP projection of a capability: a route the server serves (the generic
 * capability mount, `routes/capability-http.ts`) and the OpenAPI document
 * describes, both from this one declaration (ADR 261123-170830).
 *
 * The request is the capability's input, gathered from three places: the
 * path's `{name}` segments (see {@link HttpSurface.params}), the query string
 * (see {@link HttpSurface.query}) and, for `post`/`put`/`patch` (and a `delete` that declares
 * {@link HttpSurface.deleteBody}), the JSON body.
 */
export interface HttpSurface extends HttpAnswerSurface {
  /** HTTP method for the route. */
  method: HttpMethod;
  /**
   * What the route promises outside callers, emitted as `x-stability`. Absent, it is `internal`
   * in a group the document marks internal and `preview` elsewhere: a route is promised `stable`
   * only by this line. See {@link ApiStability} and `contributing/api-reference.md`.
   */
  stability?: ApiStability;
  /** Route path in OpenAPI form, e.g. `/api/agents/{agentId}/pause`. */
  path: string;
  /**
   * Which input field each `{segment}` of {@link HttpSurface.path} fills, keyed by segment name.
   * A segment not listed fills the input field of its own name: declare one only when they differ.
   */
  params?: Readonly<Record<string, string>>;
  /**
   * The input fields read from the query string. Defaults to every field the path does not carry
   * for `get` and `delete`, and to none for `post`, `put` and `patch` (they read the JSON body).
   */
  query?: readonly string[];
  /**
   * The status a successful call answers with. Defaults to `200`; `204` sends no body. An
   * approval the caller must wait for is always `202`, whatever this says.
   */
  success?: HttpSuccessStatus;
  /**
   * The `Location` a created thing answers with on this path, built from the answer: each `{name}`
   * filled from its string field of that name (`/api/pages/{pageId}`). Never sent on `/invoke`.
   */
  location?: string;
  /**
   * Refuse a body field that the path also fills when the two differ, rather than let the path's
   * value win quietly (`400 invalid_request`). Opt-in: other surfaces keep the path-wins rule.
   */
  bodyMustMatchPath?: true;
  /**
   * A `delete` that reads a JSON body, as a write does: its input comes from the body (and the
   * path), its query fields default to none, and the document describes the body. Without it a
   * `delete` ignores any body it is sent. Meaningless on any other method.
   */
  deleteBody?: true;
  /**
   * Only a person may call it (`person`): the dispatcher refuses an agent
   * caller with `403 person_only` before the handler runs, on this path and on
   * `POST /api/capabilities/{id}/invoke` alike. See {@link HttpAudience}.
   */
  audience?: HttpAudience;
  /**
   * For a person-only capability, what its `person_only` refusal says instead of the generic
   * one: the tool an agent uses for the same job ({@link PERSON_ONLY_AGENT_HINTS}).
   */
  agentsUse?: PersonOnlyAgentHint;
  /**
   * The caller bar run before the handler, on this path and on `POST
   * /api/capabilities/{id}/invoke` alike. Declared here, never chosen from the
   * input or the request, and never with an MCP surface. See {@link HttpCallerBar}.
   *
   * - `account-decision` (with `audience: 'person'`): the handler reads the
   *   server-owned owner as `context.ownerAuthority`.
   * - `person` (with `audience: 'person'`): it stands in for the audience's own check, so with
   *   login off a caller with an API key and no agent identity is let through. It never gets a
   *   person's authority: the handler reads only the bar's own pass, `context.personBar`.
   * - `chat-turn` (never with an audience): the handler reads `context.chatTurn`.
   * - `program` (never with an audience): the handler reads `context.caller`, a program.
   * - `connector-program` (never with an audience): the handler reads `context.connectorProgram`.
   * - `account-owner`, `front-door` (`audience: 'person'`): `accountOwnerCopy`, `frontDoorSubject`.
   * - `person-at-this-computer` (with `audience: 'person'`): a person here or on an encrypted
   *   connection (`personAtThisComputerCopy`).
   * - `local-browser` (`audience: 'person'`): the Agent browser's own decision, and
   *   `localBrowserPersonOnly` where its hand route also asked for the person.
   */
  callerBar?: HttpCallerBar;
  /** With `callerBar: 'account-decision'`, its `owner_only` sentence ({@link ACCOUNT_DECISION_OWNER_ONLY}). */
  ownerOnly?: AccountDecisionOwnerOnly;
  /** With `callerBar: 'person'` or `'this-computer'`, what its person refusals say. */
  personCopy?: PersonBarCopy;
  /** With `callerBar: 'account-owner'`, its two whole sentences ({@link AccountOwnerCopy}). */
  accountOwnerCopy?: AccountOwnerCopy;
  /** With `callerBar: 'person-at-this-computer'`, its two whole sentences ({@link PersonAtThisComputerCopy}). */
  personAtThisComputerCopy?: PersonAtThisComputerCopy;
  /** With `callerBar: 'front-door'`, what it guards ({@link FrontDoorSubject}). */
  frontDoorSubject?: FrontDoorSubject;
  /** "Confirm it's you" through the hand routes' own hold helpers ({@link HttpStepUp}). */
  stepUp?: HttpStepUp;
  /** Its route's own `400` for input that fails its schema ({@link HttpInputRefusal}). */
  inputRefusal?: HttpInputRefusal;
  /**
   * With `callerBar: 'local-browser'`, the person check after the bar and its sentence
   * ({@link LocalBrowserPersonOnly}); absent, only the bar runs.
   */
  localBrowserPersonOnly?: LocalBrowserPersonOnly;
  /** A check that answers first, before any bar. See {@link HttpPrecheck}. */
  precheck?: HttpPrecheck;
  /**
   * Facts the mount reads from the real request and hands the handler as `context.request`,
   * after the caller bar and before the input; only behind a caller bar. See {@link HttpRequestFact}.
   */
  requestFacts?: readonly HttpRequestFact[];
  /**
   * The room routes' own caller (DOR-4978): on this path and on `POST /api/capabilities/{id}/invoke`
   * alike, the mount resolves who the caller is in a room with the resolver the hand room routes
   * run, at this method's read or write, after any caller bar and before the handler, and hands it
   * on as `context.roomCaller`. Its refusals, and the room refusals the handler throws, answer in
   * the room routes' own status, code and sentence. Never read from the input.
   *
   * `'after-input'` checks the input against the capability's schema first, and answers a failure
   * as the mount's `400` before the caller is resolved: for a hand room route that parsed its
   * query before it asked who was calling, so a request wrong both ways keeps that route's `400`.
   */
  roomCaller?: true | 'after-input';
  /**
   * Every answer on this path, refusals included, carries `Cache-Control: no-store`: for an
   * answer about a person's own devices or sign-ins, which no browser or proxy should keep.
   */
  noStore?: true;
  /** An experiment (`docs.enabled`): while it is off, both doors answer the `/api` 404 first. */
  experiment?: HttpExperiment;
}

/**
 * The surfaces a capability projects onto. Every field is optional: a
 * capability with no `cli` surface has no curated verb (agents still reach it
 * via the generic `dorkos call`), and one with no `http` surface stays off the
 * OpenAPI document.
 */
export interface CapabilitySurfaces {
  /** MCP tool projection (in-session and/or external server). */
  mcp?: McpSurface;
  /** CLI operator-verb projection. */
  cli?: CliSurface;
  /** OpenAPI/HTTP projection. */
  http?: HttpSurface;
}

/**
 * Where a capability came from, when DorkOS itself did not declare it.
 *
 * Today the only other origin is a running extension (DOR-2685): its tools
 * join the live registry while it runs and leave when it stops. The catalog,
 * the permissions pages and approval cards read this to say which extension a
 * tool belongs to. A core capability carries no source at all.
 */
export interface CapabilitySource {
  /** The kind of origin. Only extensions contribute capabilities today. */
  kind: 'extension';
  /** The extension's id, e.g. `mail-app`. */
  id: string;
  /** The extension's display name, e.g. `Mail`. */
  name: string;
}

/**
 * The prefix every extension tool's capability id starts with (`ext_<id>.<tool>`,
 * DOR-2685). No DorkOS capability may use it.
 */
export const EXTENSION_CAPABILITY_ID_PREFIX = 'ext_';

/**
 * The shape of one tool's name inside its extension, e.g. `send_message`:
 * lowercase words joined by single underscores. No `__` and no leading or
 * trailing `_`, so the first `__` in `ext_<id>__<tool>` always marks where the
 * extension ends and the tool begins.
 *
 * Shared by the manifest schema (`@dorkos/extension-api`) and the registry's
 * contribution check, so a manifest that parses never names a tool the
 * registry would refuse.
 */
export const EXTENSION_TOOL_NAME_PATTERN = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

/**
 * The longest MCP tool name (`ext_<id>__<tool>`) an extension tool may have:
 * 64 characters, the model API's limit, less the `mcp__dorkos__` prefix the
 * longest-spelling harness (Claude Code) puts in front. One name over it would
 * fail every turn of every session that lists it.
 */
export const EXTENSION_MCP_TOOL_NAME_MAX = 64 - 'mcp__dorkos__'.length;

/** The longest extension tool title, which a person reads on cards and the permissions page. */
export const EXTENSION_TOOL_TITLE_MAX = 80;

/**
 * The registry domain an extension's tools live under: `ext_` plus the
 * extension id with every `-` turned into `_`.
 *
 * Injective because an extension id can never contain `_`
 * (`EXTENSION_ID_REGEX`), so two different extensions can never share a domain.
 *
 * @param extensionId - A valid extension id, e.g. `mail-app`.
 * @returns The domain, e.g. `ext_mail_app`.
 */
export function extensionDomainName(extensionId: string): string {
  return EXTENSION_CAPABILITY_ID_PREFIX + extensionId.replaceAll('-', '_');
}

/**
 * The MCP tool name an extension tool is listed under, e.g.
 * `ext_mail_app__send_message`.
 *
 * @param extensionId - A valid extension id.
 * @param toolName - The tool's name inside the extension.
 */
export function extensionMcpToolName(extensionId: string, toolName: string): string {
  return `${extensionDomainName(extensionId)}__${toolName}`;
}

/**
 * What a caller is told when it names an extension tool that is not registered
 * right now: its extension stopped, is restarting, or never ran. One sentence for
 * every surface — the in-session tool, `POST /api/capabilities/:id/invoke` and
 * `dorkos call` — so a caller reads the same answer wherever it asked.
 */
export const EXTENSION_TOOL_UNAVAILABLE_MESSAGE =
  "That tool isn't available right now: its extension is stopped or restarting.";

/** The machine-readable code carried beside {@link EXTENSION_TOOL_UNAVAILABLE_MESSAGE}. */
export const EXTENSION_TOOL_UNAVAILABLE_CODE = 'EXTENSION_TOOL_UNAVAILABLE';

/**
 * Whether a capability id is in the extension namespace, registered or not.
 *
 * @param id - A capability id.
 */
export function isExtensionCapabilityId(id: string): boolean {
  return id.startsWith(EXTENSION_CAPABILITY_ID_PREFIX);
}

/**
 * A single capability as it appears in the serialized catalog: everything from
 * its runtime definition except the handler, with the Zod input/output schemas
 * converted to JSON Schema.
 */
export interface SerializedCapability {
  /** Stable `${domain}.${verb}` identifier, e.g. `config.get`. */
  id: string;
  /** Human-facing title. */
  title: string;
  /** Model-facing description (ACI style — what it does, when to use it). */
  description: string;
  /** Permission tier. Enforced at the choke points, not advisory. */
  tier: CapabilityTier;
  /** Input contract as JSON Schema. */
  inputSchema: JsonSchema;
  /** Output contract as JSON Schema. */
  outputSchema: JsonSchema;
  /** The surfaces this capability projects onto. */
  surfaces: CapabilitySurfaces;
  /**
   * The permission area this capability belongs to, or `null` when its tier
   * alone decides (spec `agent-permissions` D2).
   *
   * It rides the catalog so the one declaration on the capability has one answer
   * everywhere: the server gate resolves it, the permissions pages list each
   * area's actions from it, and the docs projection reports it from the same
   * place. A bare string rather than the area union: this package is the wire
   * contract and must not narrow ahead of the server.
   */
  area: string | null;
  /**
   * Where the capability came from, present only for one a running extension
   * contributed. Core capabilities omit it. See {@link CapabilitySource}.
   */
  source?: CapabilitySource;
}

/**
 * The full self-description catalog served by `GET /api/capabilities`,
 * `dorkos capabilities`, and the `list_capabilities` MCP tool.
 *
 * `catalogVersion` is a stable content hash over the capabilities (independent
 * of object key order and capability ordering) so agents can cache; it does NOT
 * fold in `generatedAt`, which changes on every read.
 */
export interface CapabilityCatalog {
  /** Stable content hash of {@link capabilities}; safe as a cache key. */
  catalogVersion: string;
  /** ISO-8601 timestamp of when this snapshot was produced. */
  generatedAt: string;
  /** Every registered capability, in registration order. */
  capabilities: SerializedCapability[];
}

/**
 * Hard ceiling on how many capabilities one page of the catalog may carry.
 *
 * It lives here, not on either side, because two independent surfaces have to
 * agree on it: the server clamps the `limit` query parameter to it, and the
 * CLI's pager asks for exactly this many per request. When they disagreed the
 * CLI silently asked for more than the server would give, so the two now read
 * the same number.
 */
export const MAX_CAPABILITY_LIMIT = 200;

/**
 * Deterministic, key-sorted JSON serialization: the canonical form the catalog
 * content hash is computed over. Defined once in `@dork-labs/connector-providers`
 * (which publishes it, because its provider adapters hash with it too) and
 * re-exported here so every existing `@dorkos/shared/capabilities` caller keeps
 * one import.
 */
export { stableStringify } from '@dork-labs/connector-providers/stable-stringify';

/**
 * Capability input field names whose VALUE is credential material, matched
 * case-insensitively against the whole key.
 *
 * `confirmationToken` on `marketplace.uninstall` is the live example: its own
 * description tells a model to re-call with a token, so a model that puts the
 * token in the wrong place would publish it.
 */
const SECRET_INPUT_KEY_PATTERN =
  /token|secret|password|passphrase|credential|cookie|authorization|apikey|api[-_]key|private[-_]?key/i;

/**
 * Whether a capability input field name says its value is a secret.
 *
 * Lives here, in the dependency-free capability spine, so the ONE definition is
 * shared by the two places that must agree: the server's approval-card renderer,
 * which drops such a field, and the conformance suite, which fails a capability
 * that names one in its `approvalDisplayFields`. Two copies of this list would
 * drift, and the drift would be silent — the renderer would keep a field off the
 * card while the checker waved it through, or vice versa.
 *
 * @param key - The input field name (or the last segment of a dotted path).
 * @returns True when the field's value must be withheld from an approval card.
 */
export function isSecretInputKey(key: string): boolean {
  return SECRET_INPUT_KEY_PATTERN.test(key);
}

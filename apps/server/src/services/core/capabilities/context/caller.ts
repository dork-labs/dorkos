/**
 * Who is calling a capability, set by the server and by nothing else
 * (spec `send-to-an-agent` §6.2, DOR-5313).
 *
 * `context.caller` is one typed value: a person, a program, an agent or a
 * peer, each with its id. It never holds a key, a token, an address or a raw
 * header, so a program's key never reaches a handler. A handler that needs to
 * know who is calling reads it; the context's other fields keep their readers.
 *
 * ## One builder, one order
 *
 * {@link buildCaller} reads the request's facts, after the session gate
 * verified any key they carry (`checkPresentedKey`), and answers the first of
 * these that matches, in every posture:
 *
 * 1. **An agent's token.** A request carrying one is that agent, whatever else
 *    it carries. A token that does not resolve to a live, registered agent
 *    makes no caller at all: it never falls through to a key the same request
 *    carries, and a handler that needs a caller answers `caller_unidentified`.
 * 2. **An approval token** (a retry of a held call): no caller. The approval
 *    binds to the call, and to a program's key when one asked, which the gate
 *    reads from the key's own rule (`bound-caller.ts`). The one exception is a
 *    capability that declares `approvalBindsCaller`: its approval is bound to
 *    the caller key too, so its retry is named by its own verified credential,
 *    in the order below ({@link CallerOptions.approvalBindsCaller}). Nothing is
 *    ever read out of the approval.
 * 3. **A verified per-user key:** a program, `{ accountId, keyId }`.
 * 4. **A peer credential** the `/mcp` and `/a2a` credential check accepted
 *    (the override key, the local token): a peer, in every posture.
 * 5. **The person,** by the unchanged person rule (`isPersonTurn`), with the
 *    owner's account when one exists.
 * 6. **None.**
 *
 * A request with a session cookie and a key beside it never gets here: the
 * gate refuses it `401`, as it refuses two keys and any key that does not
 * verify.
 *
 * ## Minted, never supplied
 *
 * The builder hands back a {@link CallerPass}, an instance of a class this
 * module keeps, frozen. `registry.invoke` hands the handler the caller inside
 * only a genuine pass ({@link callerContext}), so a look-alike object built by
 * hand, read off an input or a tool argument, is dropped. The HTTP
 * dispatcher builds one with {@link buildCaller} (`routes/capability-caller.ts`)
 * and the outside MCP server with {@link buildMcpCaller}, from its own gate's
 * decision (D11). A2A uses {@link buildCaller}, with the peer its own gate
 * accepted. In-session and in-process calls carry none.
 *
 * Member-checks G3 adds the space in a call beside this module.
 *
 * @module services/core/capabilities/context/caller
 */
import type { RequestFacts } from '../../../../http/request-facts.js';
import { AGENT_IDENTITY_HEADER } from '../../../../lib/http/agent-identity-header.js';
import { APPROVAL_TOKEN_HEADER } from '../approval-wording.js';

/**
 * A credential that is neither a person's nor a program's: shared by whatever
 * holds it, so it is a peer in every posture and named for what it is.
 */
export type PeerCredential = 'override-key' | 'local-token';

/** Who is calling: one kind, each with its id (spec §6.2). */
export type CallerIdentity =
  /** The person, by the person rule. `null` while no owner account exists. */
  | { readonly kind: 'person'; readonly accountId: string | null }
  /** A per-user API key: its owner's account and the key's record id. */
  | { readonly kind: 'program'; readonly accountId: string; readonly keyId: string }
  /** An agent, by its live token. */
  | { readonly kind: 'agent'; readonly agentId: string }
  /** A peer credential. */
  | { readonly kind: 'peer'; readonly credential: PeerCredential };

declare module '../registry.js' {
  interface CapabilityInvocationContext {
    /**
     * Who is calling, minted only by {@link buildCaller}. A value that is not
     * a genuine pass is dropped by the registry. Named apart from the
     * handler's `caller`, so a handler that hands its own context on to another
     * call passes no caller with it.
     */
    callerPass?: CallerPass;
  }
  interface CapabilityHandlerContext {
    /**
     * Set by the registry, never by a caller: who is calling, frozen, when the
     * door that received the call worked it out. Absent on in-session and
     * in-process calls, and for a caller the door could not name.
     */
    readonly caller?: CallerIdentity;
    /**
     * Set with {@link caller}, from the same pass: the outside `/mcp` server took
     * this call from the network, so a turn it starts is held to the runtime's
     * default (`networkTurnHeld`). Over HTTP, `request.networkTurnHeld` says it.
     */
    readonly callerNetworkHeld?: true;
  }
}

/** A minted caller: only this module constructs one. */
class CallerPassMarker {
  readonly identity: CallerIdentity;
  readonly networkHeld: boolean;
  constructor(identity: CallerIdentity, networkHeld = false) {
    this.identity = Object.freeze({ ...identity });
    this.networkHeld = networkHeld;
    Object.freeze(this);
  }
}

/** An opaque, frozen proof of who is calling, minted by {@link buildCaller}. */
export type CallerPass = CallerPassMarker;

/**
 * What {@link buildCaller} reads of a request itself: its headers and what the
 * chain resolved. The person rule ({@link CallerBuilderPorts.isPerson}) reads
 * whatever else it needs.
 */
export type CallerFacts = Pick<RequestFacts, 'headers'> &
  Partial<Pick<RequestFacts, 'agentIdentity' | 'user'>> & {
    /** The peer credential the `/mcp` and `/a2a` credential check accepted, if one did. */
    readonly peer?: PeerCredential;
  };

/** What the builder asks the server about, so this module imports no store. */
export interface CallerBuilderPorts<F extends CallerFacts = RequestFacts> {
  /** Whether the request is the person, by the person rule (`isPersonTurn`). */
  readonly isPerson: (facts: F) => boolean;
  /** The owner account's id, or `null` while nobody has one. */
  readonly ownerAccountId: () => string | null;
  /** The registered agent rooted at a folder, or `undefined`. */
  readonly agentIdAt: (agentPath: string) => string | undefined;
}

/** What the capability being called says about naming its caller. */
export interface CallerOptions {
  /** Its approvals are bound to the caller key, so an approved retry keeps its caller. */
  readonly approvalBindsCaller?: boolean;
}

/**
 * The key a caller's own things are kept under, and an approval that binds its
 * caller is bound to (spec `send-to-an-agent` §6.2): `<kind>:<id>`, from the
 * credential only, never from the door.
 *
 * @param caller - Who is calling, as the server set it.
 */
export function callerKeyOf(caller: CallerIdentity): string {
  switch (caller.kind) {
    case 'person':
      return `person:${caller.accountId ?? 'this-computer'}`;
    case 'program':
      return programCallerKey(caller.keyId);
    case 'agent':
      return `agent:${caller.agentId}`;
    case 'peer':
      return `peer:${caller.credential}`;
  }
}

/**
 * The caller key of a program, from its key's record id: {@link callerKeyOf} for
 * a door that verified the key and names no caller.
 *
 * @param keyId - The key's record id.
 */
export function programCallerKey(keyId: string): string {
  return `program:${keyId}`;
}

/**
 * Work out who is calling, in the order the module doc gives.
 *
 * @param facts - The request's facts, after the session gate and the agent
 *   identity step ran.
 * @param ports - See {@link CallerBuilderPorts}.
 * @param options - What the capability being called declares.
 * @returns The minted caller, or `undefined` when there is none to name.
 */
export function buildCaller(
  facts: RequestFacts & Pick<CallerFacts, 'peer'>,
  ports: CallerBuilderPorts,
  options: CallerOptions = {}
): CallerPass | undefined {
  const identity = identifyCaller(facts, ports, options);
  return identity ? new CallerPassMarker(identity) : undefined;
}

/**
 * Who is calling, in the order the module doc gives, as a plain value and
 * never a pass: for a door that decides by the same order but hands no
 * caller to a handler (the canvas document routes, `DocChannelHttp.actor`).
 * A value this returns is not a {@link CallerPass}, so the registry drops it.
 *
 * @param facts - The request's headers and what the chain resolved.
 * @param ports - See {@link CallerBuilderPorts}; the person rule gets the same facts.
 * @param options - What the capability being called declares.
 * @returns Who is calling, or `undefined` when there is none to name.
 */
export function identifyCaller<F extends CallerFacts>(
  facts: F,
  ports: CallerBuilderPorts<F>,
  options: CallerOptions = {}
): CallerIdentity | undefined {
  const agent = facts.agentIdentity;
  if (agent !== undefined || facts.headers[AGENT_IDENTITY_HEADER] !== undefined) {
    if (!agent || agent.inactive) return undefined;
    const agentId = ports.agentIdAt(agent.agentPath);
    return agentId ? { kind: 'agent', agentId } : undefined;
  }
  if (facts.headers[APPROVAL_TOKEN_HEADER] !== undefined && !options.approvalBindsCaller) {
    return undefined;
  }
  const user = facts.user;
  if (user?.credential === 'api-key') {
    return user.credentialId
      ? { kind: 'program', accountId: user.userId, keyId: user.credentialId }
      : undefined;
  }
  if (facts.peer !== undefined) return { kind: 'peer', credential: facts.peer };
  if (!ports.isPerson(facts)) return undefined;
  return {
    kind: 'person',
    accountId: user?.credential === 'cookie' ? user.userId : ports.ownerAccountId(),
  };
}

/** What the outside `/mcp` gate decided about one call: what {@link buildMcpCaller} reads. */
export interface McpCallerFacts {
  /** The agent its `X-DorkOS-Agent` token resolved to, if any. */
  readonly agentIdentity?: Pick<
    NonNullable<RequestFacts['agentIdentity']>,
    'agentPath' | 'inactive'
  >;
  /** Whether an `X-DorkOS-Agent` header was there at all, resolved or not. */
  readonly agentIdentityPresented: boolean;
  /** Who a credential proved (`decideMcpAuth`'s acceptor 2). */
  readonly user?: Pick<NonNullable<RequestFacts['user']>, 'credential' | 'userId' | 'credentialId'>;
  /** The peer credential that admitted the call (acceptors 1 and 3). */
  readonly peer?: PeerCredential;
  /**
   * Whether a turn this call starts is held to the runtime's default
   * (`networkTurnHeld`). It rides inside the pass, so no layer between can
   * drop it and keep the caller.
   */
  readonly networkTurnHeld: boolean;
}

/**
 * Who is calling the outside `/mcp` server, by the same order as
 * {@link buildCaller}, from the `/mcp` gate's decision rather than the session
 * gate's: an agent's token (one that does not resolve to a live agent makes no
 * caller), then a verified per-user key as its program, then a peer credential.
 *
 * It names no person. Nothing of DorkOS's own calls `/mcp` as one (the app has
 * its own routes, `dorkos ask` its HTTP ones), and the readers that act for a
 * person caller (`isPersonCalling`, the page list) are built for the HTTP
 * dispatcher's person, who carries `ownerProven`; a cookie or a tokenless call
 * here stays unnamed, as it was before this builder.
 *
 * @param facts - What the `/mcp` gate decided.
 * @param ports - Resolves an agent's home to its id.
 * @returns The minted caller, or `undefined` when there is none to name.
 */
export function buildMcpCaller(
  facts: McpCallerFacts,
  ports: Pick<CallerBuilderPorts, 'agentIdAt'>
): CallerPass | undefined {
  const identity = identifyMcpCaller(facts, ports);
  return identity ? new CallerPassMarker(identity, facts.networkTurnHeld) : undefined;
}

/** {@link buildMcpCaller}'s order, as a plain value. */
function identifyMcpCaller(
  facts: McpCallerFacts,
  ports: Pick<CallerBuilderPorts, 'agentIdAt'>
): CallerIdentity | undefined {
  const agent = facts.agentIdentity;
  if (agent !== undefined || facts.agentIdentityPresented) {
    if (!agent || agent.inactive) return undefined;
    const agentId = ports.agentIdAt(agent.agentPath);
    return agentId ? { kind: 'agent', agentId } : undefined;
  }
  const user = facts.user;
  if (user?.credential === 'api-key') {
    return user.credentialId
      ? { kind: 'program', accountId: user.userId, keyId: user.credentialId }
      : undefined;
  }
  return facts.peer ? { kind: 'peer', credential: facts.peer } : undefined;
}

/**
 * The caller's half of the handler context: the identity inside a genuine
 * pass, with its network hold, and nothing for anything else.
 *
 * @param supplied - What the door handed `registry.invoke`.
 */
export function callerContext(supplied: { readonly callerPass?: unknown }): {
  readonly caller?: CallerIdentity;
  readonly callerNetworkHeld?: true;
} {
  const pass = supplied.callerPass;
  if (!(pass instanceof CallerPassMarker)) return {};
  return { caller: pass.identity, ...(pass.networkHeld ? { callerNetworkHeld: true } : {}) };
}

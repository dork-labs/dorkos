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
 *    binds to the call, not to who carries it.
 * 3. **A verified per-user key:** a program, `{ accountId, keyId }`; or, for
 *    the seeded legacy MCP key, a peer.
 * 4. **The person,** by the unchanged person rule (`isPersonTurn`), with the
 *    owner's account when one exists.
 * 5. **None.**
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
 * hand, read off an input or a tool argument, is dropped. Only the HTTP
 * dispatcher (`routes/capability-dispatch.ts`) builds one today; the outside
 * MCP projection and A2A set theirs in their own steps (D11, D12). In-session
 * and in-process calls carry none.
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
export type PeerCredential = 'override-key' | 'local-token' | 'legacy-key';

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
  }
}

/** A minted caller: only this module constructs one. */
class CallerPassMarker {
  readonly identity: CallerIdentity;
  constructor(identity: CallerIdentity) {
    this.identity = Object.freeze({ ...identity });
    Object.freeze(this);
  }
}

/** An opaque, frozen proof of who is calling, minted by {@link buildCaller}. */
export type CallerPass = CallerPassMarker;

/** What the builder asks the server about, so this module imports no store. */
export interface CallerBuilderPorts {
  /** Whether the request is the person, by the person rule (`isPersonTurn`). */
  readonly isPerson: (facts: RequestFacts) => boolean;
  /** The owner account's id, or `null` while nobody has one. */
  readonly ownerAccountId: () => string | null;
  /** The registered agent rooted at a folder, or `undefined`. */
  readonly agentIdAt: (agentPath: string) => string | undefined;
}

/**
 * Work out who is calling, in the order the module doc gives.
 *
 * @param facts - The request's facts, after the session gate and the agent
 *   identity step ran.
 * @param ports - See {@link CallerBuilderPorts}.
 * @returns The minted caller, or `undefined` when there is none to name.
 */
export function buildCaller(
  facts: RequestFacts,
  ports: CallerBuilderPorts
): CallerPass | undefined {
  const identity = identify(facts, ports);
  return identity ? new CallerPassMarker(identity) : undefined;
}

function identify(facts: RequestFacts, ports: CallerBuilderPorts): CallerIdentity | undefined {
  const agent = facts.agentIdentity;
  if (agent !== undefined || facts.headers[AGENT_IDENTITY_HEADER] !== undefined) {
    if (!agent || agent.inactive) return undefined;
    const agentId = ports.agentIdAt(agent.agentPath);
    return agentId ? { kind: 'agent', agentId } : undefined;
  }
  if (facts.headers[APPROVAL_TOKEN_HEADER] !== undefined) return undefined;
  const user = facts.user;
  if (user?.credential === 'api-key') {
    if (user.legacyMcpKey) return { kind: 'peer', credential: 'legacy-key' };
    return user.credentialId
      ? { kind: 'program', accountId: user.userId, keyId: user.credentialId }
      : undefined;
  }
  if (!ports.isPerson(facts)) return undefined;
  return {
    kind: 'person',
    accountId: user?.credential === 'cookie' ? user.userId : ports.ownerAccountId(),
  };
}

/**
 * The caller's half of the handler context: the identity inside a genuine
 * pass, and nothing for anything else.
 *
 * @param supplied - What the door handed `registry.invoke`.
 */
export function callerContext(supplied: { readonly callerPass?: unknown }): {
  readonly caller?: CallerIdentity;
} {
  const pass = supplied.callerPass;
  return pass instanceof CallerPassMarker ? { caller: pass.identity } : {};
}

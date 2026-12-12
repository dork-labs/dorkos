/**
 * A verified agent's binding, beside `context.caller` (ADR 261125-114705,
 * amendment 16; DOR-5595).
 *
 * It is one opaque value the server makes from the credential an agent's call
 * was verified with, so a thing a handler handed to that agent (a document
 * token) stays tied to the same agent. Today it is the digest the agent token
 * is stored under, the value the canvas document routes kept by hand.
 *
 * - **Only the HTTP dispatcher mints it**, from what the gate verified, on a
 *   capability's own REST path only (`invokeAs` in `routes/capability-dispatch.ts`,
 *   through {@link callerBindingPassFor}). It is
 *   absent on `/invoke`, MCP, in-session and in-process calls.
 * - **Only for a verified agent.** A person, a program key, a peer and an agent
 *   token that does not verify have none, and a handler that needs one refuses.
 * - **Never the credential**, and it cannot be turned back into one.
 * - **Compared, never trusted.** A handler stores it and compares it for
 *   equality, and decides nothing else from it: not who the caller is, not
 *   what they may do. Who is calling is still `context.caller`.
 * - **Never written** to a log, an audit row, an error or an answer.
 * - **Frozen, and worked out only when a handler asks.**
 * - **Not a request fact.** Those stay yes/no answers (amendment 5).
 *
 * A look-alike value built by hand, read off an input or a tool argument is
 * dropped: the registry opens only a pass this module minted.
 *
 * @module services/core/capabilities/context/caller-binding
 */
import { createHash } from 'node:crypto';
import type { RequestFacts } from '../../../../http/request-facts.js';
import { AGENT_IDENTITY_HEADER } from '../../../../lib/http/agent-identity-header.js';
import { callerContext, type CallerPass } from './caller.js';

declare module '../registry.js' {
  interface CapabilityInvocationContext {
    /**
     * The verified agent's binding, minted only by {@link mintCallerBindingPass},
     * and only by the HTTP dispatcher on a capability's own REST path. A value
     * that is not a genuine pass is dropped by the registry.
     */
    callerBindingPass?: CallerBindingPass;
  }
  interface CapabilityHandlerContext {
    /**
     * Set by the registry, never by a caller: the verified agent's binding,
     * worked out on the first call and the same on every later one. Only for
     * comparing; never logged, audited or answered. Absent for every caller
     * that is not a verified agent and on every door but a capability's own
     * REST path, where a handler that needs it refuses.
     */
    readonly callerBinding?: () => string;
  }
}

/** A minted binding: only this module constructs one. */
class CallerBindingPassMarker {
  /** The reader a handler gets: works the value out once, then answers the same. */
  readonly read: () => string;

  constructor(derive: () => string) {
    let value: string | undefined;
    this.read = Object.freeze(() => (value ??= derive()));
    Object.freeze(this);
  }
}

/** An opaque, frozen binding pass, minted by {@link mintCallerBindingPass}. */
export type CallerBindingPass = CallerBindingPassMarker;

/**
 * Mint the pass for one call. Nothing is worked out until a handler reads it.
 *
 * @param derive - Makes the binding from the credential the gate verified.
 * @internal Exported for testing.
 */
export function mintCallerBindingPass(derive: () => string): CallerBindingPass {
  return new CallerBindingPassMarker(derive);
}

/**
 * The binding the HTTP dispatcher hands a capability's own REST path, or
 * `undefined` for every caller that is not a verified agent: `context.caller`
 * must name an agent, and the gate must have verified the token the request
 * carries (an identity that is not revoked or expired). Nothing is worked out
 * until a handler reads it.
 *
 * @param facts - The request's facts, after the gate verified its credential.
 * @param callerPass - The caller the dispatcher minted for this call.
 */
export function callerBindingPassFor(
  facts: Pick<RequestFacts, 'headers' | 'agentIdentity'>,
  callerPass: CallerPass | undefined
): CallerBindingPass | undefined {
  if (callerContext({ callerPass }).caller?.kind !== 'agent') return undefined;
  const identity = facts.agentIdentity;
  const raw = facts.headers[AGENT_IDENTITY_HEADER];
  if (!identity || identity.inactive || typeof raw !== 'string') return undefined;
  return mintCallerBindingPass(() => agentCredentialDigest(raw));
}

/**
 * The one-way digest an agent token is stored under, and so the binding a
 * verified agent's call carries. The canvas document routes still served by
 * hand bind the same way, so both doors give one agent the same value.
 *
 * @param token - The agent token the gate verified.
 */
export function agentCredentialDigest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * The binding's half of the handler context: the reader inside a genuine
 * pass, and nothing for anything else.
 *
 * @param supplied - What the door handed `registry.invoke`.
 */
export function callerBindingContext(supplied: { readonly callerBindingPass?: unknown }): {
  readonly callerBinding?: () => string;
} {
  const pass = supplied.callerBindingPass;
  return pass instanceof CallerBindingPassMarker ? { callerBinding: pass.read } : {};
}

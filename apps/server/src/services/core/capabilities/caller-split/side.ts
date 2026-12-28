/**
 * Which side of a person-or-agent door one call is on (DOR-4978): a capability that holds a
 * person for "Confirm it's you" and puts everyone else on their approval card, as the hand routes
 * that install, update, link and apply did (`caller-split/declaration.ts`).
 *
 * - **The server decides it, once per request**, from who the request proved to be
 *   (`callerSplitFor` in `routes/capability-caller-split.ts`), never from the input.
 * - **It is not trust.** `context.trusted` skips the gate and reads to a handler as "already
 *   approved"; this value only picks the side, and no code reads it as a yes.
 * - **Everyone is on the agent side unless proven otherwise**: no pass, a look-alike, an MCP or an
 *   in-process call, a program's key, and an agent whose identity was revoked.
 * - **A held call keeps none of it.** The confirming request is decided afresh.
 *
 * @module services/core/capabilities/caller-split/side
 */

/** The side one call is on, as the registry and the handler read it. */
export interface CallerSplit {
  /** `person`: the hold, or nothing to ask. `agent`: the card its old action raises. */
  readonly side: 'person' | 'agent';
  /**
   * Only on the person's side, on the capability's own path: this DorkOS has no owner yet, so there
   * is no password to ask for and the call runs once the front-door bar let it through.
   */
  readonly noOwner?: true;
  /**
   * Only on the agent's side: a call by id that named no agent and showed no key, so it may be a
   * person nobody can confirm. The card is raised even where an agent's own call would need none,
   * so such a call never runs unasked.
   */
  readonly asksEveryTime?: true;
}

declare module '../registry.js' {
  interface CapabilityInvocationContext {
    /**
     * The call's side, minted only by {@link mintCallerSplitPass}, and only by the HTTP
     * dispatcher. Anything else is dropped, which leaves the call on the agent's side.
     */
    callerSplitPass?: CallerSplitPass;
  }
  interface CapabilityHandlerContext {
    /**
     * Set by the registry, never by a caller, on a capability that declares a `callerSplit`: the
     * side this call is on. A handler reads it to know what was asked; it is never a yes.
     */
    readonly callerSplit?: CallerSplit;
  }
}

/** A minted side: only this module constructs one. */
class CallerSplitPassMarker {
  readonly split: CallerSplit;

  constructor(split: CallerSplit) {
    this.split = Object.freeze({ ...split });
    Object.freeze(this);
  }
}

/** An opaque, frozen side, minted by {@link mintCallerSplitPass}. */
export type CallerSplitPass = CallerSplitPassMarker;

/** The side of every call no pass speaks for. */
const AGENT_SIDE: CallerSplit = Object.freeze({ side: 'agent' });

/**
 * Mint the pass for one call. Only the HTTP dispatcher calls it, after deciding who is asking.
 *
 * @param split - The side.
 */
export function mintCallerSplitPass(split: CallerSplit): CallerSplitPass {
  return new CallerSplitPassMarker(split);
}

/**
 * The side inside a genuine pass, and the agent's side for anything else.
 *
 * @param supplied - What the door handed `registry.invoke`.
 */
export function callerSplitOf(supplied: { readonly callerSplitPass?: unknown }): CallerSplit {
  const pass = supplied.callerSplitPass;
  return pass instanceof CallerSplitPassMarker ? pass.split : AGENT_SIDE;
}

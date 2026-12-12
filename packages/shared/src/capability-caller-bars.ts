/**
 * The caller bars a capability may declare on its HTTP surface, and the fixed copy two of
 * them answer with. Moved out of `capabilities.ts`, which re-exports all of it.
 *
 * @module capability-caller-bars
 */

/**
 * The caller bars a capability may declare on its HTTP surface
 * (`HttpSurface.callerBar`). A closed list: each value is one existing
 * check, run before the handler and before the input is read, on every door.
 *
 * - `account-decision`: who may make an account decision about this install's
 *   connections (`lib/http/account-decision-bar.ts`): a page on a trusted origin,
 *   never an agent, an approval token or any program credential header, and with
 *   login on, the owner's own browser session.
 * - `person`: the person bar the extension and system routes share
 *   (`lib/http/person-bar.ts`): no page on an origin outside the server's static
 *   set, never an agent identity or an approval token, and with login on, a
 *   browser session (so an API key alone is refused). With login off, a caller
 *   presenting a key and no agent identity passes, as those routes always let it.
 * - `chat-turn`: only a chat's own live turn, by its verified agent token (`chat-turn-bar.ts`).
 * - `agent-shell`: the `chat-turn` bar, for a command in that turn's own shell on this
 *   computer (`agent-shell-bar.ts`, DOR-5645): an HTTP request from this computer with no
 *   cookie, `Origin`, `Sec-Fetch-Site` or program credential, so no browser page and no other
 *   computer passes. A turn that has ended answers `call_ended`. Never on MCP or in-process.
 * - `program`: only a program, by its own verified API key (`program-bar.ts`, DOR-5463):
 *   `context.caller` names a program. A person in the app, an agent (by its header or
 *   its token), an approval retry and a browser session are refused with one fixed
 *   sentence; a session cookie beside a key never gets this far (the gate answers `401`).
 * - `this-computer`: the `person` bar, with its copy, then the place (`lib/http/this-computer-bar.ts`,
 *   DOR-4978): the request must be classed `this-computer`, so the LAN, a tunnel, remote access, a
 *   forwarding header, a hub and an agent computer are refused with {@link THIS_COMPUTER_ONLY}.
 *   Strict: a container-port request with a cookie is refused too.
 */
export type HttpCallerBar =
  'account-decision' | 'person' | 'chat-turn' | 'agent-shell' | 'program' | 'this-computer';

/** The one sentence the `this-computer` bar refuses a caller elsewhere with (`operator_only`). */
export const THIS_COMPUTER_ONLY = 'Do this at the computer running DorkOS.';

/**
 * Whether a caller bar runs the person bar with its own copy (`HttpSurface.personCopy`), and so
 * stands in for the person proof: `person` and `this-computer`.
 *
 * @param bar - A capability's declared bar, if any.
 */
export function runsPersonBar(bar: HttpCallerBar | undefined): boolean {
  return bar === 'person' || bar === 'this-computer';
}

/** The codes the person bar's origin and agent refusals answer with. */
export type PersonBarCode = 'person_only' | 'operator_only';

/**
 * What one surface says when the person bar refuses, so the reader is told what
 * DorkOS did not do and what to do instead. Fixed strings, never chosen at
 * runtime. A page on another site always reads {@link PERSON_BAR_CROSS_SITE}.
 */
export interface PersonBarCopy {
  /** The code for the origin and agent refusals. */
  readonly code: PersonBarCode;
  /**
   * What the cookie refusal names as the thing being changed, as a noun phrase
   * that completes "only a person signed in to DorkOS can change …".
   */
  readonly subject: string;
  /** The `detail` for a caller that named itself an agent. */
  readonly agent: string;
}

/**
 * What the person bar tells a page on another site, on every surface. Fixed:
 * it never repeats the request's `Origin`.
 */
export const PERSON_BAR_CROSS_SITE = 'Open this from the DorkOS app.';

/**
 * The fixed sentences an `account-decision` bar may refuse a signed-in
 * non-owner with (`HttpSurface.ownerOnly`), one per area. Only these are
 * ever sent, so a new one is an edit here.
 */
export const ACCOUNT_DECISION_OWNER_ONLY = [
  'Only the owner of this DorkOS can manage the connections on its DorkOS account.',
  // The document channels' metrics (`debug.doc_channel_metrics`, DOR-4978).
  'Only the owner can read document metrics.',
] as const;

/** One of {@link ACCOUNT_DECISION_OWNER_ONLY}. */
export type AccountDecisionOwnerOnly = (typeof ACCOUNT_DECISION_OWNER_ONLY)[number];

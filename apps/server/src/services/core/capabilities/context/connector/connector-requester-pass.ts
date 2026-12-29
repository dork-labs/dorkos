/**
 * The `connector-requester` bar's pass (`http.callerBar: 'connector-requester'`): who asks for a
 * change to the connected apps, a program by its verified API key or the owner in the app.
 *
 * The mount runs the hand route's own check on the real inbound request
 * (`resolveReviewRequester`, `lib/http/connector-program-bar.ts`) and on a pass mints a
 * {@link ConnectorRequesterPass}. The registry hands what it carries to the handler as
 * `context.connectorRequester`, and refuses a call with no pass before the input is parsed: an
 * in-process call or a tool names nobody. It is no person proof, so it opens no other bar and no
 * other bar's pass opens this one.
 *
 * Only the HTTP mount mints one (`routes/capability-connector-program-bar.ts`).
 *
 * @module services/core/capabilities/context/connector/connector-requester-pass
 */
import { PROBLEM_CODES } from '@dorkos/shared/problem';

import type { ConnectorOwnerAuthority } from '../../../connections-lease/index.js';
import { CapabilityToolError } from '../../mcp-envelope.js';

/** Who asked, as the check resolved them. */
export interface ConnectorRequester {
  readonly kind: 'program' | 'operator';
  /** The key's id for a program; the owner's id for the operator. */
  readonly requesterId: string;
  readonly owner: ConnectorOwnerAuthority;
}

declare module '../../registry.js' {
  interface CapabilityInvocationContext {
    /** Proof the `connector-requester` bar passed, minted only by the HTTP mount. */
    connectorRequesterPass?: ConnectorRequesterPass;
  }
  interface CapabilityHandlerContext {
    /**
     * Set by the registry, never by a caller: who asked, only on a capability that declares
     * `http.callerBar: 'connector-requester'`.
     */
    readonly connectorRequester?: ConnectorRequester;
  }
}

/** Proof the bar passed: who asked, frozen. */
class ConnectorRequesterPassMarker {
  readonly requester: ConnectorRequester;
  constructor({ kind, requesterId, owner }: ConnectorRequester) {
    this.requester = Object.freeze({ kind, requesterId, owner: Object.freeze({ ...owner }) });
    Object.freeze(this);
  }
}

/** An opaque proof the `connector-requester` bar passed. Never a person proof. */
export type ConnectorRequesterPass = ConnectorRequesterPassMarker;

/**
 * Mint the proof, after the bar passed on the real request. Only the HTTP mount calls this.
 *
 * @param requester - Who the check resolved.
 * @returns The proof.
 */
export function connectorRequesterPassed(requester: ConnectorRequester): ConnectorRequesterPass {
  return new ConnectorRequesterPassMarker(requester);
}

/**
 * Who asked, for a capability behind the bar.
 *
 * @param pass - The call's proof, if any.
 * @returns Who the bar resolved.
 * @throws CapabilityToolError `PROGRAM_KEY_REQUIRED` for a call with no genuine proof.
 */
export function connectorRequesterFor(pass: unknown): ConnectorRequester {
  if (pass instanceof ConnectorRequesterPassMarker) return pass.requester;
  throw new CapabilityToolError({
    code: 'PROGRAM_KEY_REQUIRED',
    error: PROBLEM_CODES.program_key_required.title,
  });
}

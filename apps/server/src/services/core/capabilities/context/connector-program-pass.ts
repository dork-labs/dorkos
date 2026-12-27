/**
 * The `connector-program` bar's pass (`http.callerBar: 'connector-program'`): the program the
 * mount resolved from a verified API key, for the connector doors only a key may use.
 *
 * The mount runs the hand routes' own check on the real inbound request
 * (`lib/http/connector-program-bar.ts`) and on a pass mints a {@link ConnectorProgramPass} for the
 * one door the surface names. The registry hands what it carries to the handler as
 * `context.connectorProgram`, and refuses a call with no pass, or another door's, before the input
 * is parsed: an in-process call, a tool or the command line names no key. It is no person bar
 * pass, so it opens no other bar and no other bar's pass opens this one.
 *
 * Only the HTTP mount mints one (`routes/capability-connector-program-bar.ts`).
 *
 * @module services/core/capabilities/context/connector-program-pass
 */
import type { HttpSurface } from '@dorkos/shared/capabilities';
import { PROBLEM_CODES } from '@dorkos/shared/problem';
import type {
  ConnectorOwnerAuthority,
  ServerPrincipalProof,
} from '../../connections-lease/index.js';
import { CapabilityToolError } from '../mcp-envelope.js';

/** The program one door's check resolved: its principal, or who asked for an account change. */
export type ConnectorProgramCaller =
  | { readonly door: 'access'; readonly principal: ServerPrincipalProof }
  | {
      readonly door: 'review';
      readonly requester: {
        readonly kind: 'program';
        readonly requesterId: string;
        readonly owner: ConnectorOwnerAuthority;
      };
    };

declare module '../registry.js' {
  interface CapabilityInvocationContext {
    /**
     * Proof the connector-program bar passed for this request, minted only by the HTTP mount
     * ({@link connectorProgramPassed}). Read only for a capability that declares
     * `http.callerBar: 'connector-program'`.
     */
    connectorProgramPass?: ConnectorProgramPass;
  }
  interface CapabilityHandlerContext {
    /**
     * Set by the registry, never by a caller: the program the connector-program bar resolved, only
     * on a capability that declares `http.callerBar: 'connector-program'`.
     */
    readonly connectorProgram?: ConnectorProgramCaller;
  }
}

/** Proof the bar passed: the program it resolved, frozen. */
class ConnectorProgramPassMarker {
  readonly program: ConnectorProgramCaller;
  constructor(program: ConnectorProgramCaller) {
    this.program =
      program.door === 'access'
        ? Object.freeze({ ...program })
        : Object.freeze({
            door: program.door,
            requester: Object.freeze({
              ...program.requester,
              owner: Object.freeze({ ...program.requester.owner }),
            }),
          });
    Object.freeze(this);
  }
}

/** An opaque proof the `connector-program` bar passed. Never a person proof. */
export type ConnectorProgramPass = ConnectorProgramPassMarker;

/**
 * Mint the proof, after the bar passed on the real request. Only the HTTP mount calls this.
 *
 * @param program - What the door's check resolved.
 * @returns The proof.
 */
export function connectorProgramPassed(program: ConnectorProgramCaller): ConnectorProgramPass {
  return new ConnectorProgramPassMarker(program);
}

/**
 * The program to hand the handler, for a capability behind the bar.
 *
 * @param http - The capability's HTTP surface, for the door it names.
 * @param pass - The call's proof, if any.
 * @returns The program the bar resolved.
 * @throws CapabilityToolError `PROGRAM_KEY_REQUIRED` for a call with no genuine proof for this door.
 */
export function connectorProgramFor(
  http: Pick<HttpSurface, 'connectorProgramDoor'>,
  pass: unknown
): ConnectorProgramCaller {
  if (
    pass instanceof ConnectorProgramPassMarker &&
    pass.program.door === http.connectorProgramDoor
  ) {
    return pass.program;
  }
  throw new CapabilityToolError({
    code: 'PROGRAM_KEY_REQUIRED',
    error: PROBLEM_CODES.program_key_required.title,
  });
}

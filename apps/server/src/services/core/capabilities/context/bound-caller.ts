/**
 * Who an approval is bound to, for a capability that declares
 * `approvalBindsCaller` (spec `send-to-an-agent` §6.2): the caller key joins the
 * approval's hash, so a yes for one caller never fits another's retry.
 *
 * Apart from `declarations/gate-action.ts`, which the computer side loads: only
 * the registry names a call's caller.
 *
 * @module services/core/capabilities/context/bound-caller
 */
import type { ApprovalSubject } from '@dorkos/shared/approval-schemas';
import type { SubjectBinding } from '../../approvals/index.js';
import {
  CapabilityToolError,
  type CapabilityDefinition,
  type CapabilityDeps,
} from '../capability-definition.js';
import type { CapabilityInvocationContext } from '../registry.js';
import { callerContext, callerKeyOf } from './caller.js';

/** Who an approval is bound to, for a capability with `approvalBindsCaller`. */
export interface BoundCaller {
  /** The caller key: a yes for one caller does not fit another's retry. */
  readonly key: string;
  /** What the card calls a caller that is not an agent; read only when a card is raised. */
  readonly name: () => string | undefined;
}

/**
 * Who this call's approval is bound to, or `undefined` for a capability that
 * binds none, or binds a program's key alone (`'programs'`) and this call came with none.
 *
 * @param capability - The capability being called.
 * @param supplied - What the door handed over; only its minted caller, and whether a key's rule
 *   came with it, are read.
 * @param deps - The capability deps, for the caller's name.
 * @throws {CapabilityToolError} `CALLER_UNIDENTIFIED` when it binds its caller and none is named.
 */
export function boundCallerOf(
  capability: CapabilityDefinition,
  supplied: CapabilityInvocationContext,
  deps: CapabilityDeps
): BoundCaller | undefined {
  if (!capability.approvalBindsCaller) return undefined;
  const { caller } = callerContext(supplied);
  // A key whose call names no program (it also sent an agent token nobody knows) is refused below.
  const passes = capability.approvalBindsCaller === 'programs' && !supplied.keyWrites;
  if (passes && caller?.kind !== 'program') return undefined;
  if (caller) {
    return {
      key: callerKeyOf(caller),
      name: () =>
        caller.kind === 'agent' ? undefined : capability.approvalRequester?.(deps, caller),
    };
  }
  if (supplied.trusted) return undefined;
  throw new CapabilityToolError({
    code: 'CALLER_UNIDENTIFIED',
    error: 'DorkOS couldn’t tell who sent this.',
  });
}

/**
 * What one call's approval is bound to beside its input, as the gate takes it.
 *
 * @param named - The subject its card names, and what that is bound by.
 * @param boundCaller - Who it is bound to, if anyone.
 * @param change - What the call would change, in words, if it says so.
 */
export function approvalBoundTo(
  named: { readonly subject: ApprovalSubject | undefined; readonly binding?: SubjectBinding },
  boundCaller: BoundCaller | undefined,
  change: string | undefined
): {
  subject?: ApprovalSubject;
  subjectBinding?: SubjectBinding;
  boundCaller?: BoundCaller;
  change?: string;
} {
  return {
    ...(named.subject ? { subject: named.subject } : {}),
    ...(named.binding !== undefined ? { subjectBinding: named.binding } : {}),
    ...(boundCaller ? { boundCaller } : {}),
    ...(change !== undefined ? { change } : {}),
  };
}

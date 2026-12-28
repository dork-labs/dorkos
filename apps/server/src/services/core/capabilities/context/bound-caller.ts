/**
 * Who an approval is bound to: the caller key joins the approval's hash, so a yes
 * for one caller never fits another's retry (spec `send-to-an-agent` §6.2).
 *
 * - A capability that declares `approvalBindsCaller` binds every caller.
 * - Every other one binds a program's key, by the key's record id, whichever
 *   door verified it. An agent's or a person's approval binds the call alone.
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
import type { KeyWrites } from '../../../../lib/program-reach/key-writes.js';
import { callerContext, callerKeyOf, programCallerKey } from './caller.js';

/** Who an approval is bound to, beside the call itself. */
export interface BoundCaller {
  /** The caller key: a yes for one caller does not fit another's retry. */
  readonly key: string;
  /** What the card calls a caller that is not an agent; read only when a card is raised. */
  readonly name: () => string | undefined;
}

/**
 * The program's key behind a call, as its approval is bound to it, or
 * `undefined` for any other caller. The card still names no one: the key's name
 * is the owner's own label.
 *
 * @param keyWrites - The rule of the key the door verified, when there is one.
 */
export function boundKeyOf(
  keyWrites: Pick<KeyWrites, 'keyId'> | undefined
): BoundCaller | undefined {
  if (keyWrites?.keyId === undefined) return undefined;
  return { key: programCallerKey(keyWrites.keyId), name: () => undefined };
}

/**
 * Who this call's approval is bound to, or `undefined` when it binds the call
 * alone.
 *
 * @param capability - The capability being called.
 * @param supplied - What the door handed over; only its minted caller and the
 *   verified key's rule are read.
 * @param deps - The capability deps, for the caller's name.
 * @throws {CapabilityToolError} `CALLER_UNIDENTIFIED` when it binds its caller and none is named.
 */
export function boundCallerOf(
  capability: CapabilityDefinition,
  supplied: CapabilityInvocationContext,
  deps: CapabilityDeps
): BoundCaller | undefined {
  if (!capability.approvalBindsCaller) return boundKeyOf(supplied.keyWrites);
  const { caller } = callerContext(supplied);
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

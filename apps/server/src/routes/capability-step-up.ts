/**
 * Hold a capability call the registry refused for want of the person's confirmation: a
 * confirm-first hold (`capability-confirm-first.ts`), or an `http.stepUp` hold (DOR-4978, mount
 * gap D), which goes through the hand routes' own hold helpers, so its `428` body, its audit
 * rows and its held input are the very ones the hand route made:
 *
 * - `credential`: `holdCredentialSave` (`runtimes-http.ts`): this computer only
 *   (`refuseNonLoopback`) first, then the front-door bar, then the hold. The held input is the
 *   statement the capability built, which never carries the key.
 * - `setting`: `runFrontDoorWrite` (`front-door-step-up.ts`): the front-door bar, then the hold.
 * - `hold`: `holdForStepUp` (`step-up-guard.ts`) alone, behind the capability's own caller bar,
 *   or, with `recheck: 'account-owner'`, behind none: the confirm must still come from the
 *   install's owner, or it answers the bar's `403` as the call's result, as the hand commits did.
 *
 * Either way the hold keeps no pass (Security t1j, conditions 8 and 9 on the mount gaps): behind
 * a caller bar only the asking caller's kind tag. The confirming request runs the bar afresh
 * before anything about the hold (`admit`), its tag must match, and the call then runs with the
 * confirm's own pass and a confirmation for exactly that capability and that input, once. With
 * no owner account yet, `credential` and `setting` run the call at once, as the hand routes did;
 * a `hold` capability says so in its own `when` (`goesOnWithoutSheet`). A statement that
 * names what the ask worked out (`boundTo`) runs only while the server still reads the same.
 *
 * Only the HTTP mount reaches this file. An MCP surface never composes with `http.stepUp`, and an
 * in-process call reads the registry's refusal.
 *
 * @module routes/capability-step-up
 */
import type { Context } from 'hono';
import { problem, problemBody, sendProblem } from '@dorkos/http-kit';
import type { HttpSuccessStatus, HttpSurface } from '@dorkos/shared/capabilities';

import type { ApiEnv } from '../http/api-chain.js';
import type { RequestFacts } from '../http/request-facts.js';
import type { DocChannelActor } from '../services/canvas/doc-channel/authorization.js';
import { assessAccountOwner } from '../lib/http/account-owner-bar.js';
import {
  ConfirmFirstRequired,
  personConfirmedHash,
  type StepUpRequired,
} from '../services/core/capabilities/index.js';
import { holdConfirmFirst } from './capability-confirm-first.js';
import { stepUpBindingOf } from './capability-hold-binding.js';
import type { CallerBarCheck, CallerBarPasses } from './capability-person-bars.js';
import { CONFIRM_ANOTHER_WAY, resultOf, runFrontDoorWrite } from './front-door-step-up.js';
import { holdForStepUp } from './step-up-guard.js';
import { holdCredentialSave } from './runtimes-http.js';

/** One call as the mount runs it: the capability, its raw input, and how it answers. */
export interface HeldCall {
  id: string;
  input: unknown;
  success: HttpSuccessStatus;
  rest?: boolean;
  /**
   * Makes the document channel's actor (`http.documentActor`) from the request that runs the call:
   * the confirming one, when a held call commits. It closes over no request.
   */
  documentActor?: (facts: RequestFacts) => DocChannelActor;
}

/** What a step-up hold reads of its capability's HTTP surface. */
type HeldSurface = Pick<HttpSurface, 'stepUp' | 'accountOwnerCopy' | 'refusedConfirm'>;

/** The caller bar a held call stands behind, and the asking caller's kind tag. */
export interface HeldBar {
  readonly check: CallerBarCheck;
  readonly tag: string;
}

/**
 * Run a held call as the confirming request: the mount's own `invokeAs`, handed in so this file
 * never reaches back into the dispatcher.
 */
export type RunHeldCall = (
  call: HeldCall & CallerBarPasses,
  confirming: RequestFacts,
  confirmation: unknown
) => Promise<Response>;

/**
 * Hold a refused call for the sheet, keeping no pass: behind a caller bar only the asking
 * caller's kind tag, and the bar to run afresh on the confirm, which earns its own pass
 * (DOR-4978, Security t1j).
 *
 * @param c - The request that asked.
 * @param call - The call, without its passes.
 * @param held - The registry's refusal.
 * @param bar - The caller bar and the asking caller's tag, if any.
 * @param capability - The capability: its `http.stepUp` (and the owner recheck's
 *   `accountOwnerCopy`), for a {@link StepUpRequired} refusal.
 * @param run - Run the call as the confirming request.
 */
export function holdWithoutPass(
  c: Context<ApiEnv>,
  call: HeldCall,
  held: ConfirmFirstRequired | StepUpRequired,
  bar: HeldBar | undefined,
  capability: { readonly surfaces: { readonly http?: HeldSurface } } | undefined,
  run: RunHeldCall
): Promise<Response> {
  /** The confirm's own pass, from the bar run afresh on it; `undefined` with no bar. */
  const passOf = (confirming: RequestFacts): CallerBarPasses | Response | undefined => {
    if (!bar) return undefined;
    const again = bar.check(confirming);
    if (!again.ok) return sendProblem(c, again.problem);
    if (again.tag !== bar.tag) return problem(c, 'operator_only', { detail: CONFIRM_ANOTHER_WAY });
    return again.passes;
  };
  if (!(held instanceof ConfirmFirstRequired))
    return holdStepUpCall(c, call, held, capability?.surfaces.http, bar, passOf, run);
  if (!bar) {
    return holdConfirmFirst(c, call.id, held, (confirming, confirmation) =>
      run(call, confirming, confirmation)
    );
  }
  const tagOf = (facts: RequestFacts) => {
    const outcome = bar.check(facts);
    return outcome.ok ? outcome.tag : undefined;
  };
  return holdConfirmFirst(
    c,
    call.id,
    held,
    (confirming, confirmation) => {
      // Its step-up already ran the bar before the hold; this is the pass the call runs with.
      const passes = passOf(confirming);
      if (passes instanceof Response) return Promise.resolve(passes);
      return run({ ...call, ...passes }, confirming, confirmation);
    },
    { tag: bar.tag, tagOf }
  );
}

/**
 * Hold an `http.stepUp` call through its hand hold helper.
 *
 * @param c - The request that asked.
 * @param call - The call, without its passes.
 * @param held - The registry's refusal: the input's hash and the statement it built.
 * @param http - The capability's `http.stepUp` (compose pairs it with every step-up hold), and
 *   the `accountOwnerCopy` its owner recheck answers in.
 * @param bar - The caller bar and the asking caller's tag, if any.
 * @param passOf - The confirm's own pass, or the answer that refuses it.
 * @param run - Run the call as the confirming request.
 */
function holdStepUpCall(
  c: Context<ApiEnv>,
  call: HeldCall,
  held: StepUpRequired,
  http: HeldSurface | undefined,
  bar: HeldBar | undefined,
  passOf: (confirming: RequestFacts) => CallerBarPasses | Response | undefined,
  run: RunHeldCall
): Promise<Response> {
  const stepUp = http?.stepUp;
  if (!stepUp) throw new Error(`Capability "${call.id}" was held with no http.stepUp.`);
  // The commit closes over the call and its parsed input, never over a pass from the asking request.
  const commit = (confirming: RequestFacts): Promise<Response> => {
    const passes = passOf(confirming);
    if (passes instanceof Response) return Promise.resolve(passes);
    const confirmation = personConfirmedHash(call.id, held.inputHash, held.heldState);
    return run({ ...call, ...passes }, confirming, confirmation);
  };
  // The bar afresh on the confirming request, before anything about the hold: a refusal reads as
  // no hold and leaves it held (`step-up-holds.ts`).
  const admit = bar
    ? (confirming: RequestFacts) => {
        const outcome = bar.check(confirming);
        return !outcome.ok ? 'caller-bar' : outcome.tag !== bar.tag ? 'caller-kind' : undefined;
      }
    : undefined;
  const { target, input, reason, notes, warnings } = held.statement;
  // What the ask worked out, read again on the confirm before anything runs (`hold-binding.ts`).
  const binding = stepUpBindingOf(held.statement.boundTo);
  const lines = {
    ...(notes ? { notes } : {}),
    ...(warnings ? { warnings } : {}),
    ...(binding ? { binding } : {}),
  };
  if (stepUp.kind === 'credential') {
    // The credential helper keeps no binding, so one that names it holds nothing.
    if (binding) throw new Error(`Capability "${call.id}" binds a credential hold to a read.`);
    return holdCredentialSave(c, {
      target,
      input,
      reason,
      run: commit,
      ...(admit ? { admit } : {}),
    });
  }
  if (!held.action) throw new Error(`Capability "${call.id}" holds a change with no kind.`);
  if (stepUp.kind === 'hold') {
    return Promise.resolve(
      holdForStepUp(c, {
        kind: held.action,
        target,
        input,
        reason,
        ...lines,
        ...(admit ? { admit } : {}),
        ...(http?.refusedConfirm
          ? { refusedConfirm: problemBody('owner_only', { detail: http.refusedConfirm }) }
          : {}),
        commit: async (confirming) => {
          // No caller bar: the confirm must still be the owner's (the hand commits' recheck).
          const copy = stepUp.recheck === 'account-owner' ? http?.accountOwnerCopy : undefined;
          if (stepUp.recheck === 'account-owner' && !copy) {
            throw new Error(`Capability "${call.id}" rechecks the owner with no copy.`);
          }
          const stale = copy ? assessAccountOwner(confirming, copy) : null;
          if (stale) return { status: stale.status, body: stale };
          return resultOf(await commit(confirming));
        },
      })
    );
  }
  // A per-call subject only from the surface's own list (`http.stepUp.subjects`), never past it.
  const subject = held.statement.subject ?? stepUp.subject;
  if (subject !== stepUp.subject && !stepUp.subjects?.includes(subject)) {
    throw new Error(`Capability "${call.id}" named a step-up subject it does not declare.`);
  }
  return runFrontDoorWrite(c, {
    kind: held.action,
    target,
    input,
    reason,
    ...lines,
    subject,
    run: commit,
    ...(admit ? { admit } : {}),
  });
}

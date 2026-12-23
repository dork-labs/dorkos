/**
 * A capability's "Confirm it's you" hold through the hand routes' own hold helpers (DOR-4978,
 * mount gap D): `http.stepUp` on its HTTP surface, and `stepUpHold` ({@link CapabilityStepUpHold})
 * beside it.
 *
 * The confirm-first hold (`confirm-first.ts`) has its own audit rows, its own held input and its
 * own answer for an agent. A route whose hand version called `holdCredentialSave` or
 * `runFrontDoorWrite` keeps those objects instead: the mount hands the statement this
 * declaration builds to the same helper (`routes/capability-step-up.ts`), so the `428` body, the
 * audit rows and the held input are the ones the hand route made.
 *
 * The registry enforces it like a confirm-first hold: a call the hold covers runs only with the
 * confirmation the HTTP mount minted after the person's password passed, for exactly that
 * capability and that input, once. Any other call is refused with {@link StepUpRequired}, which
 * only the HTTP mount turns into a hold; an in-process call reads the refusal.
 *
 * @module services/core/capabilities/declarations/step-up-hold
 */
import type { StepUpActionKind } from '@dorkos/shared/step-up';
import { INPUT_REFUSAL_SENTENCES, STEP_UP_SUBJECTS } from '@dorkos/shared/capabilities';

import type { CapabilityDefinition, CapabilityDeps } from '../capability-definition.js';
import { CapabilityToolError } from '../mcp-envelope.js';

/**
 * What one held call is bound to and shows, built by the server from the parsed input and its
 * own state. `input` is what the hold's hash binds and the sheet's fingerprint shows: never a
 * credential (a runtime's key stays out of it, as `holdCredentialSave` requires).
 */
export interface StepUpStatement {
  /** What it acts on, in the server's words. */
  readonly target: string;
  /** Exactly what will run, as plain JSON, without any secret. */
  readonly input: unknown;
  /** The sheet's sentence, which the audit log keeps too. */
  readonly reason: string;
  /** Quiet extra lines for the sheet only, each secret named, never shown. */
  readonly notes?: readonly string[];
  /** The notes to look at twice. Each one is in `notes` too. */
  readonly warnings?: readonly string[];
  /**
   * Server state read as the statement was built (a stored record's fingerprint). The registry
   * seals it and hands it back to the handler on confirm as `context.heldState`, so the write
   * refuses a change made while the sheet was up. Never in the hold's input, the `428` or the sheet.
   */
  readonly heldState?: string;
}

/**
 * The server half of a capability's `http.stepUp` hold.
 *
 * @template Input - The capability's parsed input.
 */
export interface CapabilityStepUpHold<Input = unknown> {
  /**
   * The step-up kind the statement names, for a `setting` hold. A `credential` hold names none:
   * `holdCredentialSave` always holds `connection.credential`.
   */
  readonly action?: StepUpActionKind;
  /**
   * Whether this call is held; absent, every call is. It may read the server's own state through
   * `deps`, never the request.
   */
  readonly when?: (input: Input, deps: CapabilityDeps) => boolean;
  /**
   * A call `when` lets through tries its write first, and the handler holds it when the write
   * refuses for want of a confirm (`try-first.ts`). Requires `when`.
   */
  readonly tryFirst?: true;
  /**
   * Build the statement for one held call. Throw a `CapabilityToolError` to refuse before
   * anything is held.
   */
  readonly statement: (deps: CapabilityDeps, input: Input) => StepUpStatement;
}

/**
 * The refusal a step-up call gets without a confirmation. The HTTP mount holds it through the
 * hand hold helper; any other caller reads the refusal. It never carries the input itself, only
 * its hash and the statement (which leaves any secret out), so logging or serializing it shows
 * no credential.
 */
export class StepUpRequired extends CapabilityToolError {
  constructor(
    /** The parsed input's hash (`hashApprovalInput`): what the confirmation is bound to. */
    readonly inputHash: string,
    /** The statement the server built for this call. */
    readonly statement: StepUpStatement,
    /** The step-up kind, for a `setting` hold. */
    readonly action: StepUpActionKind | undefined,
    /** The statement's `heldState`, sealed (`sealHeldState`); never sent anywhere. */
    readonly heldState?: string
  ) {
    super({ code: 'STEP_UP_REQUIRED', error: 'Confirm this in the DorkOS app first.' });
  }
}

/**
 * Refuse an `http.stepUp` declaration the mount could not serve as the hand routes did
 * (Security conditions 8 and 9, DOR-4978): with a confirm-first hold ("not both"), with an MCP
 * surface, a `credential` or `setting` hold whose subject is off the closed list, a `credential`
 * hold naming any subject but a runtime's sign-in or naming a step-up kind, a `setting` or `hold`
 * hold naming none, a `hold` naming a subject or standing behind no caller bar, or the server
 * half without the surface's half or the other way round. Also refuses an `http.inputRefusal`
 * sentence off its closed list.
 *
 * @param capability - The capability being composed.
 * @throws Naming what the declaration may not have.
 */
export function assertStepUpHold(
  capability: Pick<CapabilityDefinition, 'id' | 'confirmFirst' | 'surfaces' | 'stepUpHold'>
): void {
  const http = capability.surfaces.http;
  const stepUp = http?.stepUp;
  const hold = capability.stepUpHold;
  const fail = (why: string): never => {
    throw new Error(`Capability registry: "${capability.id}" ${why}.`);
  };
  const refusal = http?.inputRefusal;
  const sentences = refusal ? [refusal.detail, ...Object.values(refusal.fields ?? {})] : [];
  if (sentences.some((said) => !INPUT_REFUSAL_SENTENCES.some((known) => known === said))) {
    fail('declares an input refusal, so it says a sentence from the closed list');
  }
  if (refusal?.issues && refusal.fields !== undefined) {
    fail('keeps the issues of its input refusal, so it names no field sentences');
  }
  if (stepUp === undefined) {
    if (hold !== undefined) fail('builds a step-up statement but declares no http.stepUp');
    return;
  }
  if (hold === undefined) fail('declares http.stepUp, so it builds its step-up statement');
  if (capability.confirmFirst !== undefined) {
    fail('declares http.stepUp and a confirm-first hold: not both');
  }
  if (capability.surfaces.mcp !== undefined) {
    fail('declares http.stepUp, so it has no MCP surface');
  }
  if (stepUp.kind === 'hold') {
    if (stepUp.subject !== undefined) fail('holds with no front-door bar, so it names no subject');
    if (http!.callerBar === undefined) fail('holds with no front-door bar, so it has a caller bar');
    if (hold!.action === undefined) fail('holds a change, so it names its step-up kind');
    return;
  }
  if (!STEP_UP_SUBJECTS.some((subject) => subject === stepUp.subject)) {
    fail('declares http.stepUp, so it names its subject from the closed list');
  }
  if (stepUp.kind === 'credential') {
    if (stepUp.subject !== "a runtime's sign-in") {
      fail("holds a credential, so its subject is a runtime's sign-in");
    }
    if (hold!.action !== undefined) fail('holds a credential, so it names no step-up kind');
  } else if (stepUp.kind === 'setting') {
    if (hold!.action === undefined) fail('holds a setting, so it names its step-up kind');
  } else {
    fail('declares http.stepUp with a kind that is not credential, setting or hold');
  }
}

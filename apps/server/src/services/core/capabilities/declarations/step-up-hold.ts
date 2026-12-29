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
import {
  INPUT_REFUSAL_SENTENCES,
  STEP_UP_SUBJECTS,
  type StepUpSubject,
} from '@dorkos/shared/capabilities';

import type { CapabilityDefinition, CapabilityDeps } from '../capability-definition.js';
import { SpaceOwnerPassMarker, spaceOwnerOf } from '../context/passes/space-owner-pass.js';
import { CapabilityToolError } from '../mcp-envelope.js';
import type { CapabilityHandlerContext } from '../registry.js';

/**
 * What a hold may see of the call besides its input (DOR-4978, mount gap `stepup-request`): the
 * request facts the HTTP mount worked out (never the body or a header value), the agent identity
 * the registry verified, the approval the gate granted just before the hold, who the mount found
 * calling through a mini app or in a room (`miniApp`, `roomCaller`), and, on a capability that
 * splits people from agents, the call's side. On MCP and
 * in-process calls `request` is absent, so a hold that reads it (`readsRequest`) holds the call
 * without asking `when`. Never read `request.accountOwner` in a hold: reading it marks a refusal
 * for want of the person's session (`routes/capability-dispatch.ts`). The one exception is a hold
 * with `http.stepUp.recheck: 'account-owner'`: it holds only the owner's own calls, so it asks
 * who is calling on every call, as the hand routes it replaced did. `ownerAuthority` or `spaceOwner`
 * is there only for a hold that declares {@link HoldDecision.readsOwner}, never both.
 */
export type HoldCall = Readonly<
  Pick<
    CapabilityHandlerContext,
    | 'request'
    | 'identity'
    | 'approval'
    | 'miniApp'
    | 'roomCaller'
    | 'callerSplit'
    | 'ownerAuthority'
  > & {
    /** Behind the `space-owner` bar: the owner's author id, from that bar's own pass. */
    spaceOwner?: string;
  }
>;

/** The owner the call's own bar resolved: the `space-owner` bar's, else the account-decision bar's. */
function ownerSeen(
  context: CapabilityHandlerContext
): Pick<HoldCall, 'spaceOwner' | 'ownerAuthority'> {
  if (context.personBar instanceof SpaceOwnerPassMarker) {
    return { spaceOwner: spaceOwnerOf(context.personBar) };
  }
  return context.ownerAuthority ? { ownerAuthority: context.ownerAuthority } : {};
}

/**
 * The {@link HoldCall} for one call: only what a hold may see of its context.
 *
 * @param context - The call's handler context.
 * @param hold - The hold: it sees the owner only when it declares `readsOwner`.
 */
export function holdCallOf(
  context: CapabilityHandlerContext,
  hold: { readonly readsOwner?: true }
): HoldCall {
  return Object.freeze({
    ...(context.request ? { request: context.request } : {}),
    ...(context.identity ? { identity: context.identity } : {}),
    ...(context.approval ? { approval: context.approval } : {}),
    ...(context.miniApp ? { miniApp: context.miniApp } : {}),
    ...(context.roomCaller ? { roomCaller: context.roomCaller } : {}),
    ...(context.callerSplit ? { callerSplit: context.callerSplit } : {}),
    ...(hold.readsOwner ? ownerSeen(context) : {}),
  });
}

/**
 * How a hold decides which calls it holds, the same on a confirm-first hold and an
 * `http.stepUp` hold.
 *
 * @template Input - The capability's parsed input.
 */
export interface HoldDecision<Input> {
  /**
   * Whether this call is held; absent, every call is. Its third argument is the call's
   * {@link HoldCall} (`request`, `identity`, `approval`); it may read the server's own state
   * through `deps`, and may return a promise. A `when` that reads `call.request` must declare
   * {@link HoldDecision.readsRequest}: with no HTTP request facts (MCP, in-process) the call is
   * then held without calling `when`, so it fails closed. Throw a `CapabilityToolError` to refuse
   * the call outright (a raise from the network, say). On a confirm the registry runs `when`
   * again with the confirming request before it spends the confirmation: a throw refuses and
   * spends nothing, and `false` still runs the call, as the person confirmed it.
   */
  readonly when?: (
    input: Input,
    deps: CapabilityDeps,
    call: HoldCall
  ) => boolean | Promise<boolean>;
  /**
   * `when` reads `call.request`. With no request (MCP, in-process) the call is held without
   * asking `when`, so it fails closed. Compose requires an HTTP surface.
   */
  readonly readsRequest?: true;
  /**
   * `when` and the statement (or sheet) read the owner the server resolved as the call's bar
   * passed, never the input's: `call.ownerAuthority` behind the account-decision bar,
   * `call.spaceOwner` behind the space-owner bar. On a confirm it is the confirming request's,
   * which that bar already holds to the owner that asked. Compose requires one of the two bars,
   * and every call without its proof is refused before any hold is asked.
   */
  readonly readsOwner?: true;
}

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
  /**
   * The step-up kind this call holds as, for a hold that declares `actions`: one of them. A
   * hold that declares `action` names none here.
   */
  readonly action?: StepUpActionKind;
  /** Quiet extra lines for the sheet only, each secret named, never shown. */
  readonly notes?: readonly string[];
  /** The notes to look at twice. Each one is in `notes` too. */
  readonly warnings?: readonly string[];
  /**
   * What the front-door bar names for this call, when it depends on the input: one of the
   * surface's `http.stepUp.subjects`. Absent, the surface's `subject`.
   */
  readonly subject?: StepUpSubject;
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
export interface CapabilityStepUpHold<Input = unknown> extends HoldDecision<Input> {
  /**
   * The step-up kind the statement names, for a `setting` hold. A `credential` hold names none:
   * `holdCredentialSave` always holds `connection.credential`.
   */
  readonly action?: StepUpActionKind;
  /**
   * For a `hold` that holds different changes as different kinds (a chat connection's save:
   * who may reach it, a person's setting, or a typed key), the closed set its statement picks
   * from, one per call (`StepUpStatement.action`). Never beside `action`.
   */
  readonly actions?: readonly StepUpActionKind[];
  /**
   * A call `when` lets through tries its write first, and the handler holds it when the write
   * refuses for want of a confirm (`try-first.ts`). Requires `when`.
   */
  readonly tryFirst?: true;
  /**
   * Build the statement for one held call. Its third argument is the same {@link HoldCall}
   * `when` gets, and it may return a promise. Throw a `CapabilityToolError` to refuse before
   * anything is held.
   */
  readonly statement: (
    deps: CapabilityDeps,
    input: Input,
    call: HoldCall
  ) => StepUpStatement | Promise<StepUpStatement>;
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
 * surface, a `credential` or `setting` hold whose subject (or a per-call one, `subjects`, which
 * only a `setting` hold may name) is off the closed list, a `credential`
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
  if (hold!.actions !== undefined) {
    if (stepUp.kind !== 'hold') fail('picks its step-up kind per call, so it holds as `hold`');
    if (hold!.action !== undefined) fail('names one step-up kind or a set of them: not both');
    if (hold!.actions!.length < 2) fail('picks its step-up kind per call, from at least two');
  }
  if (stepUp.kind === 'hold') {
    if (stepUp.subject !== undefined) fail('holds with no front-door bar, so it names no subject');
    if (stepUp.recheck === 'account-owner') {
      if (http!.callerBar !== undefined) fail('rechecks the owner on the confirm: no caller bar');
      if (http!.accountOwnerCopy === undefined) {
        fail('rechecks the owner on the confirm, so it words that refusal (accountOwnerCopy)');
      }
    } else if (http!.callerBar === undefined) {
      fail('holds with no front-door bar, so it has a caller bar or rechecks the owner');
    }
    if (hold!.action === undefined && hold!.actions === undefined) {
      fail('holds a change, so it names its step-up kind');
    }
    return;
  }
  const subjects = [stepUp.subject, ...(stepUp.subjects ?? [])];
  if (!subjects.every((named) => STEP_UP_SUBJECTS.some((subject) => subject === named))) {
    fail('declares http.stepUp, so it names its subject from the closed list');
  }
  if (stepUp.subjects !== undefined && stepUp.kind !== 'setting') {
    fail('names a subject per call, so it holds a setting');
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

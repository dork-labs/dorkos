/**
 * A confirm-first hold on a capability (ADR 261125-114705, decision 4): an
 * action that runs only after the person confirms it's them, on the existing
 * "Confirm it's you" sheet (`routes/step-up-guard.ts`, `routes/step-up.ts`).
 *
 * The capability declares the hold ({@link CapabilityConfirmFirst}) with its
 * bar ({@link ConfirmFirstBar}); the registry enforces it. A call whose input the hold covers runs only with a
 * confirmation the HTTP mount minted after the person's password passed
 * ({@link personConfirmed}), for exactly that capability and that input, once.
 * Any other call is refused with {@link ConfirmFirstRequired}: the HTTP mount
 * turns that into the held action and its `428`, and every other door (an
 * in-process call, a re-invocation by the request tool) reads a refusal. So no
 * agent path can satisfy it, and the handler never decides whether it was
 * confirmed.
 *
 * Only the capabilities `CONFIRM_FIRST_CAPABILITY_IDS` lists may declare one
 * (`narrow-declarations.ts`).
 *
 * The `http.stepUp` hold (DOR-4978, mount gap D) lives here too, at the end: it is
 * enforced by the same {@link requireConfirmation}, and one file keeps the
 * computer side's import closure from growing (`scripts/computer-closure`).
 *
 * @module services/core/capabilities/declarations/confirm-first
 */
import type { StepUpActionKind } from '@dorkos/shared/step-up';
import { INPUT_REFUSAL_SENTENCES, STEP_UP_SUBJECTS } from '@dorkos/shared/capabilities';

import { hashApprovalInput } from '../../approvals/approval-input-hash.js';
import { sealHeldState } from './held-state.js';
import type { CapabilityDefinition, CapabilityDeps } from '../capability-definition.js';
import { CapabilityToolError } from '../mcp-envelope.js';
import type { CapabilityHandlerContext } from '../registry.js';

declare module '../registry.js' {
  interface CapabilityHandlerContext {
    /**
     * Set by the registry, never by a caller: for a confirmed `front-door`
     * call, the server state its sheet was built from
     * ({@link ConfirmFirstSheet.heldState}), so the write refuses a change made
     * while the sheet was up instead of undoing it.
     */
    heldState?: string;
    /**
     * Set by the registry, never by a caller: the call is a held call's commit (a confirm-first
     * or `http.stepUp` hold), run once the person confirmed it, or with no owner yet to ask.
     */
    personConfirmedIt?: true;
  }
}

/**
 * The bar a confirm-first capability runs, on the request that asks AND on the
 * request that confirms, each on its own. Declared in the definition, so it is
 * never chosen from the input or the request (DOR-4978, Security t1j).
 *
 * - `account-owner`: the DorkOS account owner (`refuseUnlessAccountOwner`), the
 *   bar every account write runs, plus the front-door bar (`runAccountWrite`).
 * - `front-door`: the owner, in person, through this computer's own ingress
 *   (`refuseFrontDoorChange`), the bar for every setting that decides what
 *   code DorkOS runs and which credentials it holds (`runFrontDoorWrite`).
 */
export type ConfirmFirstBar = 'account-owner' | 'front-door';

/**
 * The account owner bar a confirm-first capability runs, in its own words: the
 * same bar and sentences every DorkOS account write runs
 * (`routes/cloud-owner-bar.ts`). The mount runs it on every call, held or not,
 * before the input is read, and again on confirmation.
 */
export interface ConfirmFirstOwnerWording {
  /** The whole sentence anything but a person is told. */
  readonly personOnly: string;
  /** What the action does, completing "Only the owner of this DorkOS can …" (no capital, no full stop). */
  readonly action: string;
}

/**
 * What a `front-door` hold shows and binds, built by the server for one call.
 *
 * `reason` goes to the audit log as well as the sheet, so it is built only from
 * server constants and names (a server's name, a package's id): never a
 * credential, a token, a URL with credentials, or the input itself.
 */
export interface ConfirmFirstSheet {
  /** What it acts on, in the server's words. */
  readonly target: string;
  /** The sheet's sentence, which the audit log keeps too. */
  readonly reason: string;
  /** Quiet extra lines for the sheet only, each secret value masked. */
  readonly notes?: readonly string[];
  /** The notes to look at twice. Each one is in `notes` too. */
  readonly warnings?: readonly string[];
  /**
   * What the held action is bound to in place of the input: everything that
   * decides what runs, each secret by name only.
   */
  readonly bound: unknown;
  /**
   * Server state read as the sheet was built (a stored record's fingerprint).
   * The registry seals it ({@link sealHeldState}) before anything is held; the
   * sealed value is bound into the hold and handed back to the handler on
   * confirm as `context.heldState`, so the handler re-reads the state, seals
   * it and refuses a change made while the sheet was up instead of undoing it.
   * It never reaches the caller: not the `428`, not the sheet.
   */
  readonly heldState?: string;
}

/** What every confirm-first declaration carries. */
interface ConfirmFirstCommon<Input> {
  /** The step-up kind the sheet and the record name. */
  readonly kind: StepUpActionKind;
  /**
   * Whether this call is held; absent, every call is. A call it doesn't hold
   * runs at once. It may read the server's own state through `deps` (a stored
   * record the call would change), never the request.
   */
  readonly when?: (input: Input, deps: CapabilityDeps) => boolean;
}

/**
 * A hold behind the account owner bar. The sheet's words and the held action's
 * identity are fixed by the server here, never by the caller.
 */
interface AccountOwnerConfirmFirst<Input = unknown> extends ConfirmFirstCommon<Input> {
  readonly bar: 'account-owner';
  /**
   * What it acts on, in the server's words: a constant, or the id the parsed
   * input names (a seat, a hosted space), as the account writes' hand routes named it.
   */
  readonly target: string | ((input: Input) => string);
  /** The sheet's sentence. */
  readonly reason: string;
  /**
   * What the front-door half's refusal names as the thing that may not change
   * here ("Only the owner can change …"), a server constant; `the DorkOS
   * account` when absent, as every held account write says it.
   */
  readonly subject?: string;
  /**
   * The account owner bar. Held account writes also re-run it on confirmation
   * and are bound to the account link they were asked against
   * (`runAccountWrite`).
   */
  readonly accountOwner: ConfirmFirstOwnerWording;
}

/**
 * A hold behind the front-door bar, its sheet built from the call and the server's own state.
 *
 * @internal Exported for testing.
 */
export interface FrontDoorConfirmFirst<Input = unknown> extends ConfirmFirstCommon<Input> {
  readonly bar: 'front-door';
  /** What the front-door bar's refusal names ("Only the owner can change …"), a server constant. */
  readonly subject: string;
  /**
   * Build the sheet for one held call, from its parsed input and what the
   * server holds now. Throw a `CapabilityToolError` to refuse before anything
   * is held: whatever a password could not change.
   */
  readonly sheet: (deps: CapabilityDeps, input: Input) => ConfirmFirstSheet;
}

/**
 * What a confirm-first capability declares: its bar, and what the sheet shows.
 *
 * @template Input - The capability's parsed input.
 */
export type CapabilityConfirmFirst<Input = unknown> =
  AccountOwnerConfirmFirst<Input> | FrontDoorConfirmFirst<Input>;

/** A confirmation minted after a step-up passed: one capability, one input, one use. */
class PersonConfirmation {
  used = false;
  constructor(
    readonly capabilityId: string,
    readonly inputHash: string,
    readonly heldState: string | undefined
  ) {}
}

/**
 * The confirmation the HTTP mount hands the registry when it commits a held
 * call, after the person's password passed in the browser that asked. Only
 * `routes/capability-confirm-first.ts` mints one.
 *
 * @param capabilityId - The capability that was held.
 * @param input - The parsed input that was held.
 * @param heldState - The server state its sheet was built from, if any ({@link ConfirmFirstSheet.heldState}).
 * @returns An opaque, single-use confirmation for exactly that call.
 */
export function personConfirmed(capabilityId: string, input: unknown, heldState?: string): unknown {
  return new PersonConfirmation(capabilityId, hashApprovalInput(input), heldState);
}

/**
 * The same confirmation, from the input's hash ({@link StepUpRequired.inputHash}), so a step-up
 * hold never has to keep the input itself (a credential save's input is the key). Only
 * `routes/capability-step-up.ts` mints one, after the person's password passed.
 *
 * @param capabilityId - The capability that was held.
 * @param inputHash - The held input's hash, as `hashApprovalInput` made it.
 * @returns An opaque, single-use confirmation for exactly that call.
 */
export function personConfirmedHash(capabilityId: string, inputHash: string): unknown {
  return new PersonConfirmation(capabilityId, inputHash, undefined);
}

/**
 * The refusal a confirm-first call gets without a confirmation. The HTTP mount
 * holds it for the sheet; any other caller reads the refusal.
 */
export class ConfirmFirstRequired extends CapabilityToolError {
  constructor(
    /** The parsed input to hold: exactly what will run once confirmed. */
    readonly input: unknown,
    /** The capability's declaration. */
    readonly hold: CapabilityConfirmFirst,
    /** For a `front-door` hold, the sheet the server built for this call, its `heldState` sealed. */
    readonly sheet?: ConfirmFirstSheet
  ) {
    super({ code: 'CONFIRM_FIRST', error: 'Confirm this in the DorkOS app first.' });
  }
}

/**
 * Let a call run only once the person confirmed it, when its capability holds
 * it: a confirm-first hold, or an `http.stepUp` hold ({@link CapabilityStepUpHold}), which
 * compose never lets one capability declare both of. Spends the confirmation,
 * so it can never run a second call.
 *
 * @param capability - The capability being invoked.
 * @param parsed - Its parsed input, the value that will run.
 * @param confirmed - The confirmation the call carries, if any.
 * @param deps - The registry's deps, for a `front-door` hold's sheet.
 * @param context - The handler's context: a confirmed call's `heldState` is set on it.
 * @throws ConfirmFirstRequired (or StepUpRequired, for a step-up hold) when the
 *   call is held and carries no unspent confirmation for this capability and
 *   this input; or the sheet's or statement's own refusal, before anything is held.
 */
export function requireConfirmation(
  capability: {
    readonly id: string;
    readonly confirmFirst?: CapabilityConfirmFirst;
    readonly stepUpHold?: CapabilityStepUpHold;
  },
  parsed: unknown,
  confirmed: unknown,
  deps: CapabilityDeps,
  context: CapabilityHandlerContext
): void {
  const hold = capability.confirmFirst ?? capability.stepUpHold;
  if (!hold) return;
  // A confirmation for exactly this call is spent first, even when the call no longer needs
  // one (the state moved while the sheet was up): the handler still learns it was confirmed.
  if (
    confirmed instanceof PersonConfirmation &&
    !confirmed.used &&
    confirmed.capabilityId === capability.id &&
    confirmed.inputHash === hashApprovalInput(parsed)
  ) {
    confirmed.used = true;
    context.personConfirmedIt = true;
    if (confirmed.heldState !== undefined) context.heldState = confirmed.heldState;
    return;
  }
  if (hold.when && !hold.when(parsed, deps)) return;
  if (!('bar' in hold)) {
    throw new StepUpRequired(hashApprovalInput(parsed), hold.statement(deps, parsed), hold.action);
  }
  const sheet = hold.bar === 'front-door' ? hold.sheet(deps, parsed) : undefined;
  throw new ConfirmFirstRequired(
    parsed,
    hold,
    sheet?.heldState === undefined ? sheet : { ...sheet, heldState: sealHeldState(sheet.heldState) }
  );
}

// ── The `http.stepUp` hold (DOR-4978, mount gap D) ───────────────────────────
//
// A route whose hand version called `holdCredentialSave` or `runFrontDoorWrite`
// keeps those helpers' objects instead of the confirm-first hold's own audit rows,
// held input and agent answer: the mount hands the statement this declaration
// builds to the same helper (`routes/capability-step-up.ts`), so the `428` body,
// the audit rows and the held input are the ones the hand route made. The registry
// enforces it like a confirm-first hold ({@link requireConfirmation}): any call
// without the confirmation is refused with {@link StepUpRequired}, which only the
// HTTP mount turns into a hold; an in-process call reads the refusal.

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
    readonly action: StepUpActionKind | undefined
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

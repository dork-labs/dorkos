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
 * @module services/core/capabilities/declarations/confirm-first
 */
import type { StepUpActionKind } from '@dorkos/shared/step-up';

import { hashApprovalInput } from '../../approvals/approval-input-hash.js';
import { sealHeldState } from './held-state.js';
import type { CapabilityDeps } from '../capability-definition.js';
import { CapabilityToolError } from '../mcp-envelope.js';
import {
  holdCallOf,
  StepUpRequired,
  type CapabilityStepUpHold,
  type HoldCall,
  type HoldDecision,
  type StepUpStatement,
} from './step-up-hold.js';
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
interface ConfirmFirstCommon<Input> extends HoldDecision<Input> {
  /** The step-up kind the sheet and the record name. */
  readonly kind: StepUpActionKind;
  /**
   * A call `when` lets through tries its write first, and the handler holds it when the write
   * refuses for want of a confirm (`try-first.ts`). Requires `when`.
   */
  readonly tryFirst?: true;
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
   * server holds now. Its third argument is the call's {@link HoldCall}
   * (`request`, `identity`, `approval`), as `when` gets it, and it may return a
   * promise; `when`'s rules (`readsRequest`, the re-run on confirm) are on
   * {@link HoldDecision}. Throw a `CapabilityToolError` to refuse before
   * anything is held: whatever a password could not change.
   */
  readonly sheet: (
    deps: CapabilityDeps,
    input: Input,
    call: HoldCall
  ) => ConfirmFirstSheet | Promise<ConfirmFirstSheet>;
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
 * @param heldState - The sealed server state its statement was built from, if any
 *   ({@link StepUpRequired.heldState}).
 * @returns An opaque, single-use confirmation for exactly that call.
 */
export function personConfirmedHash(
  capabilityId: string,
  inputHash: string,
  heldState?: string
): unknown {
  return new PersonConfirmation(capabilityId, inputHash, heldState);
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
 * it: a confirm-first hold, or an `http.stepUp` hold (`step-up-hold.ts`), which
 * compose never lets one capability declare both of. Spends the confirmation,
 * so it can never run a second call.
 *
 * A confirming call meets the hold's own `when` first, with the confirming request's facts: a
 * refusal there spends nothing. A hold that reads the request (`readsRequest`) and has none (MCP,
 * in-process) holds the call without asking `when`, and takes no confirmation. A call that ended
 * while the hold waited (its `context.signal`) runs nothing.
 *
 * @param capability - The capability being invoked.
 * @param parsed - Its parsed input, the value that will run.
 * @param confirmed - The confirmation the call carries, if any.
 * @param deps - The registry's deps, for a `front-door` hold's sheet.
 * @param context - The handler's context: a confirmed call's `heldState` is set on it, and the
 *   hold reads its {@link HoldCall}.
 * @throws ConfirmFirstRequired (or StepUpRequired, for a step-up hold) when the
 *   call is held and carries no unspent confirmation for this capability and
 *   this input; or `when`'s, the sheet's or the statement's own refusal, before anything is held.
 */
export async function requireConfirmation(
  capability: {
    readonly id: string;
    readonly confirmFirst?: CapabilityConfirmFirst;
    readonly stepUpHold?: CapabilityStepUpHold;
  },
  parsed: unknown,
  confirmed: unknown,
  deps: CapabilityDeps,
  context: CapabilityHandlerContext
): Promise<void> {
  const hold = capability.confirmFirst ?? capability.stepUpHold;
  if (!hold) return;
  const call = holdCallOf(context, hold);
  // A hold that decides on the request cannot decide without one: held, `when` never asked.
  const blind = hold.readsRequest === true && call.request === undefined;
  // A confirmation for exactly this call is spent, even when the call no longer needs one (the
  // state moved while the sheet was up): the handler still learns it was confirmed. The
  // confirming request meets `when` first, so its refusal (from the network) spends nothing.
  if (
    !blind &&
    confirmed instanceof PersonConfirmation &&
    !confirmed.used &&
    confirmed.capabilityId === capability.id &&
    confirmed.inputHash === hashApprovalInput(parsed)
  ) {
    if (hold.when) await hold.when(parsed, deps, call);
    // A call that ended while the hold looked something up spends nothing and runs nothing.
    context.signal?.throwIfAborted();
    // Checked again after the wait: one confirmation, one call, whatever ran meanwhile.
    if (confirmed.used) throw await heldRefusal(hold, parsed, deps, call);
    confirmed.used = true;
    context.personConfirmedIt = true;
    if (confirmed.heldState !== undefined) context.heldState = confirmed.heldState;
    return;
  }
  const runs = !blind && hold.when !== undefined && !(await hold.when(parsed, deps, call));
  context.signal?.throwIfAborted();
  if (runs) return;
  throw await heldRefusal(hold, parsed, deps, call);
}

/**
 * The step-up kind one held call names: the hold's own, or, for a hold that picks per call, the
 * one its statement picked, which must be one of its declared set.
 *
 * @param hold - The step-up declaration.
 * @param picked - What the statement picked, if anything.
 * @throws When a hold that picks per call picked nothing or something off its set.
 */
function stepUpActionOf(
  hold: CapabilityStepUpHold,
  picked: StepUpStatement['action']
): StepUpActionKind | undefined {
  if (hold.actions === undefined) return hold.action;
  if (picked === undefined || !hold.actions.includes(picked)) {
    throw new Error('A step-up hold picked a kind off its declared set.');
  }
  return picked;
}

/**
 * The refusal that holds one call, built from its capability's own declaration: a
 * {@link ConfirmFirstRequired} with its sheet (its `heldState` sealed), or a
 * {@link StepUpRequired} with its statement (likewise).
 *
 * @param hold - The capability's confirm-first or step-up declaration.
 * @param parsed - The call's parsed input.
 * @param deps - The registry's deps, for the sheet or the statement.
 * @param call - What the sheet or the statement may see of the call besides its input.
 * @returns The refusal to throw.
 * @throws The sheet's or statement's own refusal, before anything is held.
 */
export async function heldRefusal(
  hold: CapabilityConfirmFirst | CapabilityStepUpHold,
  parsed: unknown,
  deps: CapabilityDeps,
  call: HoldCall
): Promise<ConfirmFirstRequired | StepUpRequired> {
  if (!('bar' in hold)) {
    // The state read stays on the server, sealed; the refusal carries only what the sheet shows.
    const { heldState, action, ...shown } = await hold.statement(deps, parsed, call);
    return new StepUpRequired(
      hashApprovalInput(parsed),
      shown,
      stepUpActionOf(hold, action),
      heldState === undefined ? undefined : sealHeldState(heldState)
    );
  }
  const sheet = hold.bar === 'front-door' ? await hold.sheet(deps, parsed, call) : undefined;
  return new ConfirmFirstRequired(
    parsed,
    hold,
    sheet?.heldState === undefined ? sheet : { ...sheet, heldState: sealHeldState(sheet.heldState) }
  );
}

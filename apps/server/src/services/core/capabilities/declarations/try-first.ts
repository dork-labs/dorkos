/**
 * Try-then-hold (DOR-4978, mount gap `stepup-request`): a held capability whose store decides,
 * inside its own write, whether a change gives more power. The hand routes tried the write as
 * narrowing only and held it for "Confirm it's you" when the store refused it for that reason
 * (`PATCH /api/mcp-servers/:name`, `POST /api/connectors/reconciliation/revisions`).
 *
 * A confirm-first or `http.stepUp` declaration says `tryFirst: true`. Its `when` still decides
 * which calls are held before the handler runs; any other call runs the handler, which may throw
 * {@link HoldForConfirmation} when its write refused for want of a confirm. The registry, never
 * the handler, turns that into the capability's own declared hold, built by the same code as a
 * hold raised before the handler ({@link heldRefusal}), so the `428`, the held input and the
 * request code are the ones an up-front hold makes. On the confirm the handler reads
 * `context.personConfirmedIt` and writes in full.
 *
 * @module services/core/capabilities/declarations/try-first
 */
import type { CapabilityDefinition, CapabilityDeps } from '../capability-definition.js';
import type { CapabilityHandlerContext } from '../registry.js';
import {
  assertRunsBound,
  ConfirmFirstRequired,
  heldRefusal,
  type CapabilityConfirmFirst,
} from './confirm-first.js';
import { HoldForConfirmation } from './held-state.js';
import { holdCallOf, StepUpRequired, type CapabilityStepUpHold } from './step-up-hold.js';

/** The capability fields a try-first call reads. */
type TryFirstCapability = Pick<CapabilityDefinition, 'id' | 'confirmFirst' | 'stepUpHold'>;

/** The capability fields compose reads to check a hold's declaration. */
type ComposedHold = TryFirstCapability & Pick<CapabilityDefinition, 'surfaces'>;

/** A capability whose handler a try-first call runs. */
type InvokedCapability = TryFirstCapability & Pick<CapabilityDefinition, 'invoke'>;

/** The one hold a capability declares, if any. */
function holdOf(
  capability: TryFirstCapability
): CapabilityConfirmFirst | CapabilityStepUpHold | undefined {
  return capability.confirmFirst ?? capability.stepUpHold;
}

/**
 * Run a capability's handler, turning its {@link HoldForConfirmation} into its declared hold.
 *
 * @param capability - The capability being invoked.
 * @param parsed - Its parsed input.
 * @param deps - The registry's deps, for the sheet or the statement.
 * @param context - The handler's context: a confirmed call is never held again.
 * @returns What the handler returned.
 * @throws The hold, or the handler's own error. A capability that declared no `tryFirst`, or a
 *   confirmed call, may not ask for a hold: that is a fault, not a hold.
 */
export async function runTryingFirst(
  capability: InvokedCapability,
  parsed: unknown,
  deps: CapabilityDeps,
  context: CapabilityHandlerContext
): Promise<unknown> {
  try {
    return await capability.invoke(deps, parsed, context);
  } catch (err) {
    if (!(err instanceof HoldForConfirmation)) throw err;
    const hold = holdOf(capability);
    if (!hold?.tryFirst || context.personConfirmedIt) {
      throw new Error(`Capability "${capability.id}" asked to hold a call it may not hold.`, {
        cause: err,
      });
    }
    throw await heldRefusal(hold, parsed, deps, holdCallOf(context, hold));
  }
}

/**
 * Whether an error is a hold for the person's confirm (raised before or by the handler), which
 * is no failed call.
 *
 * @param err - What the call threw.
 */
export function isHeldForConfirmation(err: unknown): boolean {
  return err instanceof ConfirmFirstRequired || err instanceof StepUpRequired;
}

/**
 * Refuse a `tryFirst` declaration with no `when`: absent, every call is held before the handler,
 * so nothing would ever try first. Refuse a hold that reads the request (`readsRequest`) on a
 * capability with no HTTP surface, which no request could ever reach, and one that reads the owner
 * (`readsOwner`) without the account-decision or space-owner bar, which alone resolve one. Refuse
 * `runsBound` off a front-door hold ({@link assertRunsBound}).
 *
 * @param capability - The capability being composed.
 * @throws Naming what the declaration lacks.
 */
export function assertTryFirst(capability: ComposedHold): void {
  const hold = holdOf(capability);
  assertRunsBound(capability.id, hold);
  if (hold?.tryFirst && hold.when === undefined) {
    throw new Error(`Capability registry: "${capability.id}" tries first, so it declares when.`);
  }
  // Only the HTTP mount hands a hold the request: anywhere else it holds every call.
  if (hold?.readsRequest && capability.surfaces.http === undefined) {
    throw new Error(
      `Capability registry: "${capability.id}" reads the request, so it has an HTTP surface.`
    );
  }
  const bar = capability.surfaces.http?.callerBar;
  if (hold?.readsOwner && bar !== 'account-decision' && bar !== 'space-owner') {
    throw new Error(
      `Capability registry: "${capability.id}" reads the owner in its hold, so it has the account-decision or space-owner bar.`
    );
  }
}

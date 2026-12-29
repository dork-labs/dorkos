/**
 * A capability that answers a person and an agent differently (DOR-4978): `callerSplit`.
 *
 * Five hand routes did: a person's install, update, dev link or Shape waited for "Confirm it's
 * you", while an agent's waited on an approval card, and a person's uninstall ran while an
 * agent's waited on its card. One capability now keeps both answers, on these rules:
 *
 * 1. **The side is the server's** (`caller-split/side.ts`), decided from who the request proved
 *    to be. A program's key and a revoked agent are on the agent's side.
 * 2. **It never goes through `context.trusted`.** A split call that carries a trusted marker is a
 *    wiring fault and is refused.
 * 3. **`held`**: a person's call runs only once they confirmed it, on the capability's own
 *    `http.stepUp` hold, on both doors. With no owner yet there is no password to ask for: the
 *    path runs it, as its hand route did, and by id the person gets the agent's card. A call that
 *    would change nothing may answer unheld, on the ids {@link MAY_ANSWER_UNHELD} lists: its handler
 *    then only reports.
 *    **`held-when-shown`**: a person's plain call answers what they would allow, and runs nothing
 *    they were not shown. The call that carries their yes is `held`, on both doors: the hold's
 *    `when` says which call that is.
 *    **`runs-on-path`**: a person's call on the capability's own path runs; by id the person gets
 *    the agent's card.
 * 4. **An agent's call is decided as the action it always was** (`gateAs`): the same id, the same
 *    input and the same described change, so a stored permission still holds and an approval given
 *    on one door still works on the other. Its own id is gated only when it names no older one.
 *    A call that is one action several times over may be asked about once, on a card that names
 *    each of them, on the ids {@link MAY_ASK_AS_ONE} lists.
 * 5. **A confirmation is a person's.** A confirmed call whose side is no longer the person's is
 *    refused, and spends nothing.
 *
 * Only the ids {@link CALLER_SPLIT_CAPABILITIES} lists may declare one.
 *
 * @module services/core/capabilities/caller-split/declaration
 */
import { PERSON_ONLY_CODE, PERSON_ONLY_MESSAGE } from '@dorkos/shared/capabilities';

import { callerSplitOf } from './side.js';
import type { CapabilityDefinition, CapabilityDeps } from '../capability-definition.js';
import { CapabilityToolError } from '../mcp-envelope.js';
import type {
  CapabilityHandlerContext,
  CapabilityInvocationContext,
  CapabilityRegistry,
} from '../registry.js';
import {
  authorizeCapability,
  authorizeCapabilityBatch,
  CapabilityGateRefusal,
  type AuthorizeDecision,
  type CapabilityBatch,
} from '../tier-enforcement.js';

/** What a person's call does on a split capability. */
type CallerSplitPersonSide = 'held' | 'held-when-shown' | 'runs-on-path';

/** One action an agent's call is decided as. */
interface GatedAs {
  /** The older capability's id. */
  readonly id: string;
  /** Its input, in that capability's own shape and the caller's own spelling. */
  readonly input: unknown;
  /** For an action that binds its approval to a described change: that description. */
  readonly change?: string;
}

/** What an agent's call is decided as: each older action in turn, or one of them in a batch. */
type GatedCalls = readonly GatedAs[] | CapabilityBatch;

/**
 * What a split capability declares.
 *
 * @template Input - The capability's parsed input.
 */
export interface CapabilityCallerSplit<Input = unknown> {
  /** What a person's call does. */
  readonly person: CallerSplitPersonSide;
  /**
   * The older actions this call is, in the order they are decided. Run on every call, a person's
   * too, before anything is held or asked, so it also refuses what neither side may do (a folder
   * outside the boundary). A person's call meets their member gate only. Absent, an agent's call
   * is decided as this capability itself. A {@link CapabilityBatch} is one older action done
   * several times, which one yes covers.
   */
  readonly gateAs?: (deps: CapabilityDeps, input: Input) => GatedCalls | Promise<GatedCalls>;
}

/** The only capabilities that may declare a split, each with what a person's call does. */
const CALLER_SPLIT_CAPABILITIES: ReadonlyMap<string, CallerSplitPersonSide> = new Map([
  ['marketplace.install_package', 'held'],
  ['marketplace.apply_updates', 'held'],
  ['marketplace.create_dev_link', 'held'],
  ['shapes.apply', 'held'],
  ['marketplace.uninstall_package', 'runs-on-path'],
  ['workspaces.create_workspace', 'held-when-shown'],
  ['workspaces.delete', 'held-when-shown'],
]);

/**
 * The `held` capabilities whose hold may have a `when`: a person's call that would change nothing
 * (no update is due) is answered at once. Its handler must change nothing on a person's call that
 * `context.personConfirmedIt` does not mark.
 */
const MAY_ANSWER_UNHELD: ReadonlySet<string> = new Set(['marketplace.apply_updates']);

/** The only capabilities whose call may be asked about as one {@link CapabilityBatch}. */
const MAY_ASK_AS_ONE: ReadonlySet<string> = new Set(['marketplace.apply_updates']);

/** The capability fields a split call reads. */
type SplitCapability = Pick<CapabilityDefinition, 'id' | 'callerSplit'>;

/** What the split decided for one call. */
export interface SplitDecision {
  /** Whether the registry still runs the capability's own gate. */
  readonly ownGate: boolean;
  /** Whether the call meets the capability's hold. */
  readonly holds: boolean;
}

/** An ordinary capability: its own gate, and its hold if it declares one. */
const NO_SPLIT: SplitDecision = Object.freeze({ ownGate: true, holds: true });

/**
 * Decide one call to a split capability before anything runs: which side it is on, and, on the
 * agent's, whether the older action it stands for lets it through. The approval it ran on lands on
 * `context`, as the registry's own gate puts it there.
 *
 * @param registry - The registry, for the older actions.
 * @param capability - The capability being invoked.
 * @param parsed - Its parsed input.
 * @param supplied - What the door handed `registry.invoke`.
 * @param deps - The registry's deps.
 * @param context - The handler's context, which the side and the approval are set on.
 * @returns What is left for the registry to do.
 * @throws A {@link CapabilityGateRefusal} when the older action asks or refuses, a
 *   {@link CapabilityToolError} when a member may not, or a confirmation came from the agent's side.
 */
export async function decideCallerSplit(
  registry: CapabilityRegistry,
  capability: SplitCapability,
  parsed: unknown,
  supplied: CapabilityInvocationContext,
  deps: CapabilityDeps,
  context: CapabilityHandlerContext
): Promise<SplitDecision> {
  const declared = capability.callerSplit;
  if (!declared) return NO_SPLIT;
  if (supplied.trusted !== undefined) {
    throw new Error(
      `Capability registry: "${capability.id}" splits people from agents by its own pass, so it takes no trusted marker.`
    );
  }
  const split = callerSplitOf(supplied);
  const person = split.side === 'person';
  const holds = person && declared.person !== 'runs-on-path';
  if (supplied.confirmed !== undefined && !holds) {
    throw new CapabilityToolError({ code: PERSON_ONLY_CODE, error: PERSON_ONLY_MESSAGE });
  }
  Object.assign(context, { callerSplit: split });
  const gated = (await declared.gateAs?.(deps, parsed)) ?? [];
  const batch = 'inputs' in gated ? gated : undefined;
  if (batch && !MAY_ASK_AS_ONE.has(capability.id)) {
    throw new Error(`Capability registry: "${capability.id}" may not be asked about as a batch.`);
  }
  const each: readonly GatedAs[] =
    'inputs' in gated ? gated.inputs.map((input) => ({ id: gated.id, input })) : gated;
  const runOnlyIfAllowed = (decision: AuthorizeDecision): void => {
    if (decision.outcome === 'member_refused') throw new CapabilityToolError(decision.payload);
    if (decision.outcome !== 'allowed') throw new CapabilityGateRefusal(decision);
    if (decision.approval) context.approval = decision.approval;
  };
  if (person) {
    for (const { id, input } of each) {
      const member = registry.memberGateFor(id, input, supplied);
      if (member && !member.allowed) throw new CapabilityToolError(member.refusal);
    }
  } else if (batch) {
    runOnlyIfAllowed(await authorizeCapabilityBatch(registry, batch, supplied));
  } else {
    for (const { id, input, change } of each) {
      const options = change === undefined ? {} : { change };
      runOnlyIfAllowed(await authorizeCapability(registry, id, input, supplied, options));
      if (change !== undefined) context.approvedChange = change;
    }
  }
  supplied.signal?.throwIfAborted();
  return { ownGate: !person && declared.gateAs === undefined, holds };
}

/**
 * Refuse a split the registry could not keep: one off {@link CALLER_SPLIT_CAPABILITIES}, a person
 * side other than its listed one, a `held` split with no whole front-door hold (a `when` lets a
 * person's call through unasked, so only {@link MAY_ANSWER_UNHELD} may have one), a
 * `held-when-shown` one whose hold has no `when`, a `runs-on-path` one with a hold, or any other
 * way to tell people from agents beside it (an MCP surface, a caller bar, an audience, a
 * confirm-first hold, a network mode, a cancel window, a preflight).
 *
 * @param capability - The capability being composed.
 * @throws Naming what the declaration may not have.
 */
export function assertCallerSplit(
  capability: Pick<
    CapabilityDefinition,
    | 'id'
    | 'callerSplit'
    | 'surfaces'
    | 'stepUpHold'
    | 'confirmFirst'
    | 'network'
    | 'cancelWindow'
    | 'preflight'
    | 'gateActionId'
  >
): void {
  const { id, callerSplit, surfaces, stepUpHold } = capability;
  const listed = CALLER_SPLIT_CAPABILITIES.get(id);
  const fail = (why: string): never => {
    throw new Error(`Capability registry: "${id}" ${why}.`);
  };
  if (!callerSplit) {
    if (listed) fail('is listed to split people from agents, so it declares callerSplit');
    return;
  }
  if (listed === undefined) fail('may not split people from agents');
  if (callerSplit.person !== listed) fail(`must declare the ${listed} person side`);
  const http = surfaces.http;
  if (!http) return fail('splits people from agents, so it has an HTTP surface');
  if (surfaces.mcp) fail('splits people from agents, so it has no MCP surface');
  if (http.callerBar !== undefined || http.audience !== undefined) {
    fail('splits people from agents, so it has no caller bar and no audience');
  }
  if (capability.confirmFirst || capability.cancelWindow || capability.preflight) {
    fail('splits people from agents, so it has no other hold and no preflight');
  }
  if (capability.network !== undefined || capability.gateActionId !== undefined) {
    fail('splits people from agents, so it has no network mode and no gate name');
  }
  if (listed === 'runs-on-path') {
    if (http.stepUp || stepUpHold) fail('runs a person’s call on its path, so it holds nothing');
    return;
  }
  if (http.stepUp?.kind !== 'setting' || !stepUpHold) {
    fail('holds a person, so it declares a front-door hold');
  }
  if (listed === 'held-when-shown') {
    if (!stepUpHold?.when || stepUpHold.tryFirst || stepUpHold.readsRequest) {
      fail('holds the call that carries a yes, so its hold has a when that reads the input');
    }
    return;
  }
  if (stepUpHold?.tryFirst || (stepUpHold?.when && !MAY_ANSWER_UNHELD.has(id))) {
    fail('holds every call a person makes, so its hold has no when');
  }
}

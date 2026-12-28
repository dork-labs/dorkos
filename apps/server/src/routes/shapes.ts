/**
 * Shape routes (DOR-355, spec §9) — apply an installed Shape. The list,
 * `GET /api/shapes`, and the fork, `POST /api/shapes/:name/fork`, are
 * `shapes.list` and `shapes.fork` on the capability mount
 * (`services/shapes/shape-list-capability.ts`, DOR-4978).
 *
 * - `POST /api/shapes/:name/applications` — apply a Shape; returns the exact §5 value
 *   `{ ok, applied, warnings[], offeredAgents[] }` so the client restores the
 *   chrome (`applied.layout`) without a second fetch.
 *
 * The router holds no I/O of its own — every collaborator is injected, so it is
 * driven with fakes in tests and the real singletons in `index.ts`.
 *
 * ## What is gated here, and what is not
 *
 * `apply` answers to the permission gate ({@link APPLY_SHAPE_ACTION}, DOR-625),
 * because it writes files, rewrites config, and creates and deletes scheduled
 * work. A fork does not: it copies a manifest into
 * `{dorkHome}/shapes/<name>/` and nothing else — no schedule, no extension, no
 * permission mode, and the copy is inert until somebody applies it, which is the
 * gated step. Said explicitly so the asymmetry reads as a decision
 * rather than an omission.
 *
 * @module routes/shapes
 */
import { Hono, type Context } from 'hono';
import { readCallerAuthority } from '../lib/caller-authority.js';
import { keyWritesOf } from '../lib/program-reach/key-writes.js';
import { boundKeyOf } from '../services/core/capabilities/context/bound-caller.js';
import type { ApiEnv } from '../http/api-chain.js';
import { problem } from '@dorkos/http-kit';
import { honoRequestFacts } from '../http/request-facts.js';
import { gateResponse } from './capability-refusals.js';
import { APPROVAL_TOKEN_HEADER, trustedCaller } from '../services/core/capabilities/index.js';
import {
  enforceCapabilityTier,
  type GatedAction,
  type TierEnforcementDecision,
} from '../services/core/capabilities/tier-enforcement.js';
import {
  applyShape,
  ShapeNotInstalledError,
  type ApplyShapeDeps,
} from '../services/shapes/apply-shape.js';
import type { ForkShapeDeps } from '../services/shapes/fork.js';
import { isShapeName, notAShapeName, shapeNotInstalled } from '../services/shapes/shape-names.js';
import { runFrontDoorWrite } from './front-door-step-up.js';

/** Constructor dependencies for {@link createShapesRoutes}. */
export interface ShapesRouterDeps {
  /** Resolved DorkOS data directory, where `shapes.list` reads the installed Shapes. */
  dorkHome: string;
  /** Injected collaborators for the apply flow. */
  applyDeps: ApplyShapeDeps;
  /** Injected collaborators for the fork flow, which `shapes.fork` runs. */
  forkDeps: ForkShapeDeps;
}

/**
 * Validate a `:name` route param as a Shape slug, before any resolution
 * (`services/shapes/shape-names.ts` says why).
 *
 * @param c - The request, for building the 400.
 * @param name - The raw, URL-decoded name to validate.
 * @returns The 400 to answer with when malformed, or `null` when it is a slug.
 */
function refuseNonSlug(c: Context<ApiEnv>, name: string): Response | null {
  if (isShapeName(name)) return null;
  return problem(c, 'invalid_request', { detail: notAShapeName(name) });
}

/** The answer for a Shape that is not installed. */
function notInstalled(c: Context<ApiEnv>, name: string): Response {
  return problem(c, 'not_found', { detail: shapeNotInstalled(name) });
}

/**
 * Applying a Shape, as the permission gate sees it (DOR-625).
 *
 * ## Why `destructive`
 *
 * "Restore my layout" is what the name suggests, and the chrome half really is
 * cosmetic. The rest is not.
 *
 * **The argument is CREATION, not deletion.** `applyShape` writes a `SKILL.md`
 * into the operator's own skills root for every schedule the Shape declares,
 * records a write receipt naming what it wrote, rewrites `ui.shapes.active` in
 * `~/.dork/config.json`, and turns extensions on and off. Each of those is a
 * standing change to somebody's machine that outlives the call, and the moment to
 * look at it is the moment it is made — the same grounds on which
 * `gate-bypass-scan.test.ts` already protects `createTask(`.
 *
 * **What the argument is NOT, since DOR-607 and DOR-1486.** It is not that one
 * call arms unattended execution with the prompts off. It cannot:
 * `clampSchedulePermissionMode` downgrades a manifest's `bypassPermissions` to
 * `acceptEdits` before the row is written, a schedule is created enabled only when
 * the manifest set `startEnabled` AND its agent already exists, and the row lands
 * through `upsertFromFile({ source: 'discovery' })`, which
 * `resolveFileArmStatus` parks at `pending_approval` on first sighting. The tier
 * stands on the writing and rewiring, which is enough on its own.
 *
 * The deletion half — step 4b removes schedules carrying this Shape's provenance
 * that the current manifest no longer declares — is deliberately NOT the load-
 * bearing reason, because that argument loses to a counter-precedent already in
 * the tree: `memory_write` can remove the caller's own notes, is tier `act`, and
 * is auto-allowed, justified precisely by being confined to the caller's own
 * things. Step 4b is provenance-gated in exactly that way (a user's own schedules
 * and other Shapes' are never touched), so on its own it would argue for `act`.
 * It is what the tier costs, not why the tier is right.
 *
 * The cost of the tier is bounded, which is why it is affordable: a person
 * clicking a Shape in their own cockpit sends no agent header, clears
 * `trustedCaller`, and skips the gate entirely. Nobody who was not already a
 * machine sees a card.
 *
 * ## Why a {@link GatedAction} and not a registry capability
 *
 * The marketplace routes reach this same gate through `authorizeCapability`,
 * which looks their effect up in the Capability Registry. Shapes is not a registry
 * domain, and declaring a `shapes.apply` capability purely so there is something
 * to look up would ADD an agent-invocable path — `POST
 * /api/capabilities/shapes.apply/invoke` and `dorkos call shapes.apply` — to the
 * exact effect this is closing. `GatedAction` is the shape the gate already
 * defines for an effect that is not a capability (see its TSDoc; the hand-registered
 * MCP tools reached the gate the same way until they became capabilities, C9b). Everything downstream is identical either way: the same decision
 * type, the same 202/403, the same `X-DorkOS-Approval` retry header.
 *
 * The id is dotted so it reads like the capability it would become if shapes ever
 * migrates. `__tests__/shapes.test.ts` ("reserves the shapes.apply id") asserts
 * against `composeCapabilityRegistryForDocs` — which composes every domain
 * unconditionally — that no capability claims this id, so a migration has to
 * reconcile the two rather than quietly create a second action sharing one
 * approval id space.
 */
export const APPLY_SHAPE_ACTION: GatedAction = {
  id: 'shapes.apply',
  title: 'Switch to a Shape',
  tier: 'destructive',
  // No permission area yet: the tier alone gates it (spec `agent-permissions`
  // assigns areas to everything else in phase 3), so it resolves no permission.
  area: null,
  // The Shape name is the whole decision: it names the manifest whose schedules,
  // permission modes, and extensions are about to be applied.
  approvalDisplayFields: ['name'],
};

/**
 * The Shapes routes.
 *
 * @param deps - Injected data directory and collaborators.
 * @returns The routes, for `app.route('/api/shapes', …)`.
 */
export function createShapesRoutes(deps: ShapesRouterDeps): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();

  /**
   * Run the tier gate for the apply this route is about to perform itself.
   *
   * Deliberately the same sequence `routes/marketplace/context.ts` uses, in the same
   * order, so the two cannot drift in what they accept: read the caller's
   * authority once through the shared reader, mint a trusted marker if it is a
   * person, otherwise attribute the call to whatever agent identity resolved and
   * let the tier decide.
   *
   * @param c - The request, for its headers and the session gate's resolved user.
   * @param name - The Shape being applied; the approval binds to this value.
   * @returns What the gate decided. Proceed only on `allowed`.
   */
  const authorizeApply = (c: Context<ApiEnv>, name: string): TierEnforcementDecision => {
    const facts = honoRequestFacts(c);
    const identity = facts.agentIdentity;
    const header = facts.headers[APPROVAL_TOKEN_HEADER];
    const approvalToken = (Array.isArray(header) ? header[0] : header)?.trim();
    // A caller that may DECIDE an approval may act without one — the same
    // reasoning, and the same predicate, as every other route that skips the gate
    // for the person in the cockpit (see `capabilities/trusted-caller.ts`).
    if (trustedCaller(readCallerAuthority(facts))) return { outcome: 'allowed' };
    // A yes to a program's key is for that key alone.
    const boundCaller = boundKeyOf(keyWritesOf({ identity, user: facts.user }));
    return enforceCapabilityTier({
      action: APPLY_SHAPE_ACTION,
      input: { name },
      // `APPLY_SHAPE_ACTION.area` is null, so there is no permission to resolve.
      permission: null,
      ...(identity ? { identity } : {}),
      ...(approvalToken ? { approvalToken } : {}),
      ...(boundCaller ? { boundCaller } : {}),
      retryChannel: 'http-header',
    });
  };

  // GET /api/shapes is `shapes.list` on the capability mount (DOR-4978).

  // POST /api/shapes/:name/applications — apply a Shape. Only "not installed" is fatal.
  router.post('/:name/applications', async (c) => {
    const name = c.req.param('name');
    const malformed = refuseNonSlug(c, name);
    if (malformed) return malformed;
    // Gated BEFORE the Shape is resolved, so a refused caller learns nothing about
    // what is installed and no collaborator is touched (DOR-625).
    const decision = authorizeApply(c, name);
    if (decision.outcome !== 'allowed') return gateResponse(c, decision);
    const apply = async (): Promise<Response> => {
      try {
        const result = await applyShape(name, deps.applyDeps);
        return c.json(result);
      } catch (err) {
        if (err instanceof ShapeNotInstalledError) return notInstalled(c, name);
        throw err;
      }
    };
    // An agent's apply waited on the card the gate raises.
    const person = trustedCaller(readCallerAuthority(honoRequestFacts(c))) !== undefined;
    if (!person) return apply();
    // A Shape that is not installed is answered before anyone is asked.
    if (!(await deps.applyDeps.manifestResolver.resolve(name))) {
      return notInstalled(c, name);
    }
    // Applying one turns on its extensions and schedules, so the owner
    // confirms it's them first (DOR-4355).
    return runFrontDoorWrite(c, {
      kind: 'shapes.apply',
      target: name,
      input: { name },
      reason: `Apply the ${name} Shape, which turns on its extensions and schedules.`,
      subject: 'which Shape runs here',
      run: apply,
    });
  });

  // POST /api/shapes/:name/fork is `shapes.fork` on the capability mount (DOR-4978).

  return router;
}

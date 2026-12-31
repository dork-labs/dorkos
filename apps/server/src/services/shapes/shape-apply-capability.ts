/**
 * Applying an installed Shape on `POST /api/shapes/{name}/applications` (DOR-355, spec §9), as
 * the capability the mount serves (DOR-4978), with the answers and refusals the hand route had.
 *
 * ## Why `destructive`
 *
 * "Restore my layout" is what the name suggests, and the chrome half really is cosmetic. The rest
 * is not. `applyShape` writes a `SKILL.md` into the person's own skills root for every schedule
 * the Shape declares, records a write receipt naming what it wrote, rewrites `ui.shapes.active`
 * in `~/.dork/config.json`, and turns extensions on and off. Each is a standing change to
 * somebody's machine that outlives the call, and the moment to look at it is the moment it is made
 * (DOR-625).
 *
 * It is not that one call arms unattended execution with the prompts off. It cannot:
 * `clampSchedulePermissionMode` downgrades a manifest's `bypassPermissions`, a schedule is created
 * enabled only when the manifest says so and its agent exists, and the row waits at
 * `pending_approval` on first sighting (DOR-607, DOR-1486). Nor is it the schedules an apply
 * removes, which are only ever ones this Shape created.
 *
 * ## A person and an agent get different answers (`callerSplit`)
 *
 * A person waits for "Confirm it's you" (DOR-4355), and an agent for the approval card, under the
 * id and the input the card always had. Both are bound to the Shape's name. An agent is asked
 * about before the Shape is looked up, so a refused one learns nothing about what is installed.
 *
 * @module services/shapes/shape-apply-capability
 */
import { z } from 'zod';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
} from '../core/capabilities/capability-definition.js';
import type { RebuiltRefusal } from '../core/capabilities/declarations/refusal-sentences.js';
import { logger } from '../../lib/logger.js';
import { applyShape, ShapeNotInstalledError, type ApplyShapeDeps } from './apply-shape.js';
import { isShapeName, notAShapeName, shapeNotInstalled } from './shape-names.js';

/** The tool code every refused apply throws. */
const SHAPE_NOT_APPLIED = 'SHAPE_NOT_APPLIED';

/** The refusal's problem, as the mount may send it: nothing its schema does not read. */
const RefusalSchema = z.object({
  problem: z.discriminatedUnion('code', [
    z.object({
      status: z.literal(400),
      code: z.literal('invalid_request'),
      detail: z.string().min(1),
    }),
    z.object({ status: z.literal(404), code: z.literal('not_found'), detail: z.string().min(1) }),
    z.object({
      status: z.literal(500),
      code: z.literal('internal_error'),
      detail: z.string().min(1),
    }),
  ]),
});

/** Read a refusal back for the mount (`httpErrors.rebuilds`). */
function rebuilt(payload: unknown): RebuiltRefusal | undefined {
  const read = RefusalSchema.safeParse(payload);
  return read.success ? read.data.problem : undefined;
}

/** Refuse an apply with the hand route's own problem. */
function refused(problem: z.infer<typeof RefusalSchema>['problem']): CapabilityToolError {
  return new CapabilityToolError({
    code: SHAPE_NOT_APPLIED,
    error: 'The Shape was not applied.',
    problem,
  });
}

/** The refusal of a Shape that is not installed. */
const notInstalled = (name: string) =>
  refused({ status: 404, code: 'not_found', detail: shapeNotInstalled(name) });

/** What applying works with, or a fault: the domain is composed only with it. */
function applyDepsOf(deps: CapabilityDeps): ApplyShapeDeps {
  if (!deps.shapeListDeps) throw new Error('Shapes are unavailable.');
  return deps.shapeListDeps.applyDeps;
}

/** The chrome a Shape restores. Mirrors `ShapeLayoutSchema` in `@dorkos/marketplace`. */
const ShapeLayoutSchema = z.object({
  sidebarOpen: z.boolean(),
  // Legacy sidebar tab metadata remains accepted so installed manifests with a
  // pinned tab still validate. Applying a Shape ignores it.
  sidebarTab: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/)
    .describe('Legacy sidebar tab id retained for stored Shape manifests.')
    .optional(),
  openPanels: z.array(z.enum(['settings', 'tasks', 'relay', 'picker'])),
  focusDashboardSections: z.array(z.string()),
});

/** An agent a Shape offers. Mirrors `OfferedAgent`. */
const OfferedAgentSchema = z.object({
  ref: z.string(),
  affinity: z.enum(['suggested', 'default']),
  satisfied: z.boolean(),
  arrival: z.boolean(),
  autoFollow: z.boolean(),
  agentId: z.string().optional(),
  projectPath: z.string().optional(),
  displayName: z.string(),
  template: z.record(z.string(), z.unknown()).optional(),
  scheduleSummary: z.string().optional(),
});

/** What an apply did. Mirrors `ApplyShapeResult`. */
const ApplyShapeResultSchema = z.object({
  ok: z.boolean(),
  applied: z.object({
    layout: ShapeLayoutSchema,
    activatedExtensions: z.array(z.string()),
    deactivatedExtensions: z.array(z.string()).optional(),
    schedulesCreated: z.array(z.string()),
    schedulesRebound: z.array(z.string()),
    schedulesRemoved: z.array(z.string()).optional(),
  }),
  warnings: z.array(z.string()),
  offeredAgents: z.array(OfferedAgentSchema),
});

/** `shapes.apply`: switch to an installed Shape. */
export const applyShapeCapability = defineCapability({
  id: 'shapes.apply',
  title: 'Switch to a Shape',
  description:
    'Enables the Shape’s extensions, resolves connections, stands up schedules, offers agents ' +
    '(never forces one), and records the active Shape. Only "Shape not installed" is fatal ' +
    '(404); every other missing piece is a `warnings[]` entry. `applied.layout` carries the ' +
    "chrome the client restores without a second fetch. A person confirms it's them first " +
    '(`428`); an agent waits for a person to approve the card (202), then sends the same call ' +
    'with the `X-DorkOS-Approval` header.',
  tier: 'destructive',
  area: 'packages',
  // It writes files, rewires extensions and sets up scheduled work.
  asksByDefault: true,
  // The Shape's name is the whole decision: it names the manifest whose schedules, permission
  // modes and extensions are about to be applied.
  approvalDisplayFields: ['name'],
  input: z.preprocess(
    // Judged before anyone is asked, in the hand route's own sentence.
    (raw) => {
      const name = (raw as { name?: unknown } | null | undefined)?.name;
      if (typeof name === 'string' && !isShapeName(name)) {
        throw refused({ status: 400, code: 'invalid_request', detail: notAShapeName(name) });
      }
      return raw;
    },
    z.object({ name: z.string().describe('The installed Shape to apply.') })
  ),
  output: ApplyShapeResultSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/shapes/{name}/applications',
      stepUp: { kind: 'setting', subject: 'which Shape runs here' },
    },
  },
  httpErrors: {
    400: {
      description: '`invalid_request`: not a Shape name.',
      rebuilds: { [SHAPE_NOT_APPLIED]: rebuilt },
    },
    404: { description: '`not_found`: the Shape is not installed.' },
    500: { description: '`internal_error`: the apply failed.' },
  },
  callerSplit: { person: 'held' },
  stepUpHold: {
    action: 'shapes.apply',
    statement: async (deps, { name }) => {
      // A Shape that is not installed is answered before anyone is asked.
      if (!(await applyDepsOf(deps).manifestResolver.resolve(name))) throw notInstalled(name);
      return {
        target: name,
        input: { name },
        reason: `Apply the ${name} Shape, which turns on its extensions and schedules.`,
      };
    },
  },
  invoke: async (deps, { name }) => {
    try {
      return await applyShape(name, applyDepsOf(deps));
    } catch (err) {
      if (err instanceof ShapeNotInstalledError) throw notInstalled(name);
      // The error's own words can hold a folder's path, so only its class is logged.
      logger.error('[Shapes] apply failed', {
        capability: 'shapes.apply',
        error: err instanceof Error ? err.name : typeof err,
      });
      throw refused({
        status: 500,
        code: 'internal_error',
        detail: 'DorkOS hit an error. It’s in the server log.',
      });
    }
  },
});

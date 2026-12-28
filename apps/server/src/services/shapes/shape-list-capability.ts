/**
 * The installed Shapes, as the capability the mount serves on `GET /api/shapes`
 * (DOR-4978), a page at a time (DOR-4982). Forking one is beside it
 * (`shape-fork-capability.ts`), and so is applying one (`shape-apply-capability.ts`).
 *
 * ## Who may read it: the hand route's readers
 *
 * The hand route asked nobody who was calling, so this is no person-only read:
 * an agent reads it as it could before, now through `dorkos call`, and gets no
 * MCP tool for it. Each row is a Shape's name, display name, active flag and
 * fork lineage, what the marketplace page already shows. No permission area.
 *
 * The order is the hand route's: A to Z by name, each row keyed by its place in
 * that list, so every page read in turn keeps it. The domain is composed only
 * where the hand routes were mounted: when the marketplace started.
 *
 * @module services/shapes/shape-list-capability
 */
import { z } from 'zod';
import { PageQuerySchema, nextCursorOutput } from '@dorkos/shared/paging';

import {
  defineCapability,
  invalidCursor,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../core/capabilities/capability-definition.js';
import { assertPageCursor, keysetPage, listPosition } from '../../lib/paging/keyset-page.js';
import type { ApplyShapeDeps } from './apply-shape.js';
import type { ForkShapeDeps } from './fork.js';
import { applyShapeCapability } from './shape-apply-capability.js';
import { forkShapeCapability } from './shape-fork-capability.js';
import { listInstalledShapes } from './shape-services.js';

/** What the Shape list reads, and what a fork works with. */
export interface ShapeListDeps {
  /** The resolved data directory, whose `shapes/` holds each installed Shape. */
  readonly dorkHome: string;
  /** The name of the Shape applied now (`ui.shapes.active`), if any. */
  readonly activeShape: () => string | null;
  /** The collaborators of `shapes.apply`. */
  readonly applyDeps: ApplyShapeDeps;
  /** The collaborators of `shapes.fork`. */
  readonly forkDeps: ForkShapeDeps;
}

/** What the Shape doors are wired with, where the marketplace started. */
export type ShapeDoorDeps = Omit<ShapeListDeps, 'activeShape'>;

declare module '../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The installed Shapes on `/api/shapes`, where the marketplace started (DOR-4978). */
    shapeListDeps?: ShapeListDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function shapeListDepsOf(deps: CapabilityDeps): ShapeListDeps {
  if (!deps.shapeListDeps) throw new Error('Shapes are unavailable.');
  return deps.shapeListDeps;
}

/**
 * The Shape doors' deps, so all read the same data directory and the same `ui.shapes.active`.
 *
 * @param shapes - What the marketplace wired for them.
 */
export function shapeListDepsFrom(shapes: ShapeDoorDeps): ShapeListDeps {
  const { dorkHome, applyDeps, forkDeps } = shapes;
  return {
    dorkHome,
    activeShape: () => applyDeps.configStore.getShapePrefs().active,
    applyDeps,
    forkDeps,
  };
}

/** The list name, bound into its cursors. Every reader sees the same Shapes: a plain cursor. */
const SHAPES_LIST = 'shapes';

/** One installed Shape, as the list shows it. */
const InstalledShapeSummarySchema = z.object({
  name: z.string().describe('The Shape’s name, its install folder.'),
  displayName: z.string().optional().describe('What its manifest calls it, when it says.'),
  active: z.boolean().describe('Whether it is the Shape applied now (`ui.shapes.active`).'),
  lineage: z
    .object({
      forkedFrom: z.string(),
      forkedFromVersion: z.string().optional(),
      forkedAt: z.string(),
    })
    .optional()
    .describe('Where a forked Shape came from; only on a fork.'),
});

/** `shapes.list`: every installed Shape, A to Z. */
const listShapesCapability = defineCapability({
  id: 'shapes.list',
  title: 'List installed Shapes',
  description:
    'Every installed Shape with its display name, active flag (`ui.shapes.active`), and fork ' +
    'lineage, A to Z by name, a page at a time: pass `nextCursor` back as `cursor` for the ' +
    'next page; a cursor this list did not give is refused with `400 invalid_request`. A ' +
    'Shape installed or removed while paging can repeat or be missed.',
  tier: 'observe',
  area: null,
  areaNote: 'reading which Shapes are installed, as the marketplace page shows them',
  input: PageQuerySchema.strict(),
  output: z.object({ shapes: z.array(InstalledShapeSummarySchema), nextCursor: nextCursorOutput }),
  surfaces: { http: { method: 'get', path: '/api/shapes' } },
  invoke: async (deps, query) => {
    const { dorkHome, activeShape } = shapeListDepsOf(deps);
    // A cursor this list did not give is refused before the Shapes are read.
    assertPageCursor(SHAPES_LIST, query.cursor, invalidCursor);
    const shapes = await listInstalledShapes(dorkHome, activeShape());
    const page = keysetPage(
      SHAPES_LIST,
      shapes.map((shape, index) => ({ shape, index })),
      ({ shape, index }) => [listPosition(index), shape.name],
      query,
      invalidCursor
    );
    return { shapes: page.items.map(({ shape }) => shape), nextCursor: page.nextCursor };
  },
});

/** The Shape list, the fork and the apply, served on `/api/shapes` by the mount. */
export const shapeListDomain: CapabilityDomain = {
  name: 'shapes',
  assertDeps: shapeListDepsOf,
  capabilities: [listShapesCapability, applyShapeCapability, forkShapeCapability],
};

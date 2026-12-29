/**
 * Forking an installed Shape on `POST /api/shapes/{name}/fork`, as the
 * capability the mount serves (DOR-4978, ADR 261123-170830), with the body,
 * answers and refusals the hand route had.
 *
 * ## Who may call it: the hand route's callers
 *
 * Any caller the session gate let in, a person's device on the network too
 * (`handler-rules`, with no rule of its own). It copies a manifest into
 * `{dorkHome}/shapes/<name>/` and nothing else: no schedule, extension or
 * permission changes, and the copy is inert until somebody applies it, which
 * is the gated step (`shapes.apply`, `shape-apply-capability.ts`).
 *
 * ## The order and the words are the hand route's
 *
 * A source name that is not a Shape name answers before the body is judged, so
 * the input drops the rest of such a call and the handler refuses the name.
 * Its refusals name the Shape, so the handler throws the whole problem and the
 * `httpErrors` reader sends what its schema reads
 * (`declarations/refusal-sentences.ts`).
 *
 * @module services/shapes/shape-fork-capability
 */
import { z } from 'zod';
import { ForkShapeRequestSchema } from '@dorkos/shared/schemas';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
} from '../core/capabilities/capability-definition.js';
import type { RebuiltRefusal } from '../core/capabilities/declarations/refusal-sentences.js';
import { logger } from '../../lib/logger.js';
import { ShapeNotInstalledError } from './apply-shape.js';
import { ShapeForkConflictError, forkShape, type ForkShapeDeps } from './fork.js';
import { isShapeName, notAShapeName, shapeNotInstalled } from './shape-names.js';

/** The capability's id. */
const SHAPES_FORK = 'shapes.fork';

/** The tool code every refused fork throws. */
const SHAPE_FORK_FAILED = 'SHAPE_FORK_FAILED';

/** The refusal's problem, as the mount may send it: nothing its schema does not read. */
const RefusalSchema = z.object({
  problem: z.discriminatedUnion('code', [
    z.object({
      status: z.literal(400),
      code: z.literal('invalid_request'),
      detail: z.string().min(1),
    }),
    z.object({ status: z.literal(404), code: z.literal('not_found'), detail: z.string().min(1) }),
    z.object({ status: z.literal(409), code: z.literal('conflict'), detail: z.string().min(1) }),
    z.object({
      status: z.literal(500),
      code: z.literal('internal_error'),
      detail: z.string().min(1),
    }),
  ]),
});

/** One refusal of a fork, as the hand route sent it. */
type ForkProblem = z.infer<typeof RefusalSchema>['problem'];

/** Read a refusal back for the mount (`httpErrors.rebuilds`). */
function rebuilt(payload: unknown): RebuiltRefusal | undefined {
  const read = RefusalSchema.safeParse(payload);
  return read.success ? read.data.problem : undefined;
}

/** Refuse a fork with the hand route's own problem. */
function refused(problem: ForkProblem): CapabilityToolError {
  return new CapabilityToolError({
    code: SHAPE_FORK_FAILED,
    error: 'The Shape was not forked.',
    problem,
  });
}

/** The refusal of a name that is not a Shape name. */
function refusedName(name: string): CapabilityToolError {
  return refused({ status: 400, code: 'invalid_request', detail: notAShapeName(name) });
}

/** What forking works with, or a fault: the domain is composed only with it. */
function forkDepsOf(deps: CapabilityDeps): ForkShapeDeps {
  if (!deps.shapeListDeps) throw new Error('Shapes are unavailable.');
  return deps.shapeListDeps.forkDeps;
}

/**
 * The hand route judged the source name before the body, so a call whose name
 * is not a Shape name keeps only that name, for the handler to refuse.
 */
function nameFirst(raw: unknown): unknown {
  const name = (raw as { name?: unknown } | null | undefined)?.name;
  return typeof name === 'string' && !isShapeName(name) ? { name } : raw;
}

/** `shapes.fork`: copy an installed Shape into a new one of your own. */
export const forkShapeCapability = defineCapability({
  id: SHAPES_FORK,
  title: 'Fork a Shape',
  description:
    'Clones an installed Shape into a new, independently editable one and stamps `lineage`. ' +
    '`captureCurrent` snapshots the live arrangement when forking the active Shape: the ' +
    'extensions that are on, plus the caller’s `liveLayout`, a partial snapshot merged field ' +
    'by field over the source Shape’s `layout`, so a field left out keeps the source’s value. ' +
    'The copy changes nothing until somebody applies it.',
  tier: 'act',
  area: null,
  areaNote: 'copies a Shape’s files beside it; nothing runs or changes until one is applied',
  network: 'handler-rules',
  input: z.preprocess(
    nameFirst,
    z.object({
      name: z.string().describe('The installed Shape to copy.'),
      ...ForkShapeRequestSchema.shape,
    })
  ),
  output: z.object({
    ok: z.literal(true),
    name: z.string().describe('The new Shape’s name.'),
    forkedFrom: z.string().describe('Where it came from, as `<name>@<source>`.'),
    installPath: z.string(),
    manifest: z.record(z.string(), z.unknown()),
  }),
  surfaces: { http: { method: 'post', path: '/api/shapes/{name}/fork', success: 201 } },
  httpErrors: {
    400: {
      description:
        '`invalid_request`: not a Shape name, a body that fails its check, or a forked ' +
        'manifest that is not valid.',
      rebuilds: { [SHAPE_FORK_FAILED]: rebuilt },
    },
    404: { description: '`not_found`: the source Shape is not installed.' },
    409: { description: '`conflict`: the fork name is taken or the same as the source.' },
    500: { description: '`internal_error`: the fork failed, and nothing was left behind.' },
  },
  invoke: async (deps, { name, ...options }) => {
    if (!isShapeName(name)) throw refusedName(name);
    // A malformed target name is a client error (400), not a conflict (409);
    // the fork service's own slug check stays as defense in depth.
    if (options.as !== undefined && !isShapeName(options.as)) throw refusedName(options.as);
    const forkDeps = forkDepsOf(deps);
    try {
      const { manifest, ...forked } = await forkShape(name, options, forkDeps);
      return { ...forked, manifest: { ...manifest } };
    } catch (err) {
      if (err instanceof ShapeNotInstalledError) {
        throw refused({ status: 404, code: 'not_found', detail: shapeNotInstalled(name) });
      }
      if (err instanceof ShapeForkConflictError) {
        throw refused({
          status: 409,
          code: 'conflict',
          detail: 'That name is taken or matches the source Shape. Pick another name.',
        });
      }
      // Belt: the fork re-validates the forked manifest through the marketplace
      // union. A refused manifest is a client-visible input problem, not a
      // server fault.
      if (err instanceof z.ZodError) {
        throw refused({
          status: 400,
          code: 'invalid_request',
          detail: 'The forked Shape’s manifest isn’t valid.',
        });
      }
      // The error's own words can hold a folder's path, so only its class is logged.
      logger.error('[Shapes] fork failed', {
        capability: SHAPES_FORK,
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

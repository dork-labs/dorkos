/**
 * Marketplace routes: The request schemas, error answers and refusals more than one marketplace route group uses.
 *
 * @module routes/marketplace/shared
 */
import type { Context } from 'hono';
import { z } from 'zod';
import { DisclosedEffectsSchema } from '../../services/marketplace/preview/disclosed-effects.js';
import { problem, sendProblem, validationProblem } from '@dorkos/http-kit';
import type { Problem } from '@dorkos/shared/problem';
import { marketplaceProblemOf } from '../../services/marketplace/lib/error-problem.js';
import { adapterClash } from '../../services/marketplace/doors/marketplace-write-refusals.js';
import { validateBoundary, BoundaryError } from '../../lib/boundary.js';
import type { ApiEnv } from '../../http/api-chain.js';

/** The request context every marketplace route answers on. */
type MarketplaceContext = Context<ApiEnv>;

/**
 * Body schema for `POST /api/marketplace/packages/:name/previews`: everything on
 * {@link InstallRequest} except `name`, which is the URL param. The same body an install sends
 * (`marketplace.install_package`), so a caller can preview exactly what it will install.
 */
export const InstallRequestBodySchema = z.object({
  marketplace: z.string().optional(),
  source: z.string().optional(),
  force: z.boolean().optional(),
  yes: z.boolean().optional(),
  projectPath: z.string().optional(),
  // What the person was shown the package runs (the preview's `disclosed`),
  // sent back untouched. The install refuses a package that now runs anything
  // else (DOR-2306); preview ignores it.
  approvedDisclosure: DisclosedEffectsSchema.optional(),
  // The preview's `contentHash`, sent back with the disclosure: a global
  // package loads into sessions only when its installed copy hashes the same.
  approvedContentHash: z.string().min(1).optional(),
  // An agent's install that waited on an approval card carries its token; preview ignores it.
  confirmationToken: z.string().min(1).optional(),
});

/**
 * The problem document a marketplace route answers an error with: the
 * marketplace's own mapping (`services/marketplace/lib/error-problem.ts`),
 * plus a chat app connection's name clash, which an install can meet.
 *
 * @param err - What was thrown.
 * @returns The problem document; its `status` is the HTTP status.
 */
function mapErrorToProblem(err: unknown): Problem {
  return marketplaceProblemOf(err, adapterClash);
}

/**
 * Answer with the problem document {@link mapErrorToProblem} chose.
 *
 * @param c - The request to answer.
 * @param err - What was thrown.
 * @returns The sent response.
 */
export function errorResponse(c: Context, err: unknown): Response {
  return sendProblem(c, mapErrorToProblem(err));
}

/**
 * The `400` a body that does not fit its schema gets.
 *
 * @param c - The request to answer.
 * @param error - The schema's error.
 * @returns The sent response.
 */
export function validationFailed(c: Context, error: z.ZodError): Response {
  return validationProblem(c, error);
}

/**
 * Confine a body-supplied `projectPath` to the directory boundary, answering
 * `403` with a message that names the field, and hand back the CANONICAL
 * spelling of the path it accepted, so the folder looked at is the folder
 * that was checked (DOR-711).
 *
 * Kept separate from the routes' catch blocks so a boundary refusal raised
 * DEEPER in the install pipeline (a `./local/path` install identifier pointing
 * off the boundary, refused by the package resolver) is not mislabelled as a
 * `projectPath` problem. That one falls through to {@link errorResponse}.
 *
 * @param c - The request to answer.
 * @param projectPath - The body's `projectPath`, when it sent one.
 * @returns `{ refused }` carrying the sent `403`, or `{ projectPath }` with
 *   the canonical path (or `undefined` when the body sent none). Callers must
 *   `return` the refusal so the work below never runs.
 */
export async function confineProjectPath(
  c: MarketplaceContext,
  projectPath: string | undefined
): Promise<{ refused: Response } | { refused?: undefined; projectPath?: string }> {
  if (!projectPath) return {};
  try {
    return { projectPath: await validateBoundary(projectPath) };
  } catch (err) {
    if (err instanceof BoundaryError) {
      return {
        refused: problem(c, 'outside_boundary', {
          detail: '`projectPath` is outside the folders DorkOS may use.',
        }),
      };
    }
    throw err;
  }
}

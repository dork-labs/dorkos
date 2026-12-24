/**
 * A refused path as a capability's refusal: the boundary's answer
 * (`lib/boundary.ts`) and a path the operating system could not follow, as the
 * `CapabilityToolError` codes the HTTP doors answer with the same problem the
 * hand routes did (`http/problems/boundary-refusal.ts`).
 *
 * The codes and payloads are the pure part, in `@dorkos/shared/path-refusal`,
 * which the computer's tools read too. What stays here is the space's own
 * wrapping: the `instanceof` check of the boundary's error and the
 * capability port's refusal class, named by its own file, not the barrel.
 *
 * @module services/core/directory/path-refusal
 */
import { boundaryRefusal, unfollowableRefusal } from '@dorkos/shared/path-refusal';
import { BoundaryError } from '../../../lib/boundary.js';
import { CapabilityToolError } from '../capabilities/capability-definition.js';

export { PATH_REFUSAL_CODES } from '@dorkos/shared/path-refusal';

/**
 * The refusal for a path the boundary check refused, or `null` when the error
 * is something else.
 *
 * @param err - What `validateBoundary` (or a sibling) threw.
 */
export function boundaryToolError(err: unknown): CapabilityToolError | null {
  return err instanceof BoundaryError ? new CapabilityToolError(boundaryRefusal(err)) : null;
}

/**
 * The refusal for a path the file guards refused (`lib/file-route-guards.ts`):
 * the boundary's refusal, or a path the operating system could not follow.
 * `null` for an unexpected error, which the caller lets fail as a 500.
 *
 * @param err - What `resolveWithinCwd` (or a sibling) threw.
 */
export function pathToolError(err: unknown): CapabilityToolError | null {
  const boundary = boundaryToolError(err);
  if (boundary) return boundary;
  const refusal = unfollowableRefusal((err as NodeJS.ErrnoException | null)?.code);
  return refusal ? new CapabilityToolError(refusal) : null;
}

/**
 * The project a marketplace door's caller names, held to the folders DorkOS may
 * use, refused with the field's name (DOR-4978).
 *
 * @module services/marketplace/doors/marketplace-confined-project
 */
import { BoundaryError, validateBoundary } from '../../../lib/boundary.js';
import { marketplaceRefusal } from './marketplace-refusals.js';

/**
 * The project a call names, at the canonical path the boundary resolved, or
 * none. A folder outside the boundary is refused.
 *
 * @param projectPath - The input's `projectPath`.
 */
export async function confinedProject(
  projectPath: string | undefined
): Promise<string | undefined> {
  if (!projectPath) return undefined;
  try {
    return await validateBoundary(projectPath);
  } catch (err) {
    if (err instanceof BoundaryError) throw marketplaceRefusal('MARKETPLACE_PROJECT_PATH_OUTSIDE');
    throw err;
  }
}

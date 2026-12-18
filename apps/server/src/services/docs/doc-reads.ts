/**
 * The docs reads the space-side doors in `docs/doors` call (DOR-4978). The
 * registry hands them in, so the doors import no computer-side docs code: the
 * side map places `docs/doors` on the space side, as it does `session/reads`.
 *
 * @module services/docs/doc-reads
 */
import { DocPathError, resolveDocSpace } from './doc-space.js';
import { buildDocIndex, DOC_INDEX_LIMITS } from './links/doc-index.js';
import { resolveDocTarget, DOC_RESOLVE_LIMITS } from './links/doc-resolve.js';

/** Every doc reached from a working directory, and one wiki-link target looked for through it. */
export const docReads = {
  indexLimits: DOC_INDEX_LIMITS,
  resolveLimits: DOC_RESOLVE_LIMITS,
  list: async (cwd: string) => buildDocIndex(await resolveDocSpace(cwd)),
  find: async (cwd: string, target: string, from: string | null) =>
    resolveDocTarget(await resolveDocSpace(cwd), target, from),
  isMissingFolder: (err: unknown) => err instanceof DocPathError,
};

/**
 * How installing, updating, removing and linking a package refuse over HTTP on the capability
 * mount (DOR-4978): the whole problem document their hand routes answered with.
 *
 * The other marketplace doors pick a fixed sentence from a table
 * (`marketplace-refusals.ts`). These refusals also carry facts the app and the command line act
 * on (`errors`, `codes`, `conflicts`, `packageNames`, `installPaths`, `changed`), so the handler
 * throws the problem the server built and each capability's `httpErrors` reads it back through
 * {@link RefusalSchema}: nothing the schema does not name is sent. Every sentence comes from
 * `marketplaceProblemOf`, a dev link's fixed list or this folder, never from an error's own words.
 *
 * @module services/marketplace/doors/marketplace-write-refusals
 */
import { z } from 'zod';
import { problemBody } from '@dorkos/http-kit';
import { PROBLEM_CODES, type Problem, type ProblemCode } from '@dorkos/shared/problem';

import { CapabilityToolError } from '../../core/capabilities/capability-definition.js';
import type {
  CapabilityHttpError,
  RebuiltRefusal,
} from '../../core/capabilities/declarations/refusal-sentences.js';
import { logger } from '../../../lib/logger.js';
import type { AdapterError, AdapterErrorCode } from '../../relay/adapter-error.js';
import { marketplaceProblemOf } from '../lib/error-problem.js';
import { keptFromLog } from './marketplace-refusals.js';

/** The tool code every one of these refusals throws. */
const WRITE_REFUSED = 'MARKETPLACE_WRITE_REFUSED';

const Rows = z.array(z.record(z.string(), z.unknown()));

/** The facts a refusal may carry beside its sentence. */
const ExtensionsSchema = z
  .object({
    errors: z.array(z.string()),
    codes: z.array(z.string()),
    conflicts: Rows,
    packageNames: z.array(z.string()),
    installPaths: z.array(z.string()),
    changed: Rows,
    // A dev link's own (`DevLinkError.details`).
    name: z.string(),
    installedVersion: z.string(),
    realPath: z.string(),
  })
  .partial();

/** The refusal's problem, as the mount may send it: nothing its schema does not read. */
const RefusalSchema = z.object({
  problem: z.object({
    status: z.union([
      z.literal(400),
      z.literal(403),
      z.literal(404),
      z.literal(409),
      z.literal(412),
      z.literal(500),
      z.literal(502),
      z.literal(503),
    ]),
    code: z.custom<ProblemCode>(
      (code) => typeof code === 'string' && Object.hasOwn(PROBLEM_CODES, code)
    ),
    detail: z.string().min(1),
  }),
  facts: ExtensionsSchema,
});

/** Read a refusal back for the mount (`httpErrors.rebuilds`). */
function rebuilt(payload: unknown): RebuiltRefusal | undefined {
  const read = RefusalSchema.safeParse(payload);
  if (!read.success) return undefined;
  const { problem, facts } = read.data;
  return { ...problem, ...(Object.keys(facts).length > 0 ? { extensions: facts } : {}) };
}

/**
 * The reader a capability declares under one of its `httpErrors`, for every refusal
 * {@link writeRefusal} throws.
 */
export const WRITE_REFUSALS: Pick<CapabilityHttpError, 'rebuilds'> = {
  rebuilds: { [WRITE_REFUSED]: rebuilt },
};

/**
 * Refuse with a problem the server built, whole. The facts beside its sentence go to the caller
 * and stay out of the log.
 *
 * @param problem - The problem document.
 */
export function writeRefusal(problem: Problem): CapabilityToolError {
  const refusal = {
    code: WRITE_REFUSED,
    error: problem.detail,
    problem: { status: problem.status, code: problem.code, detail: problem.detail },
  };
  return new CapabilityToolError(keptFromLog(refusal, 'facts', problem));
}

/** The chat app connection's own error for an id already in use, known by its name and code. */
const ID_IN_USE: { name: AdapterError['name']; code: AdapterErrorCode } = {
  name: 'AdapterError',
  code: 'DUPLICATE_ID',
};

/**
 * An adapter package whose name an app the person already connected is using (DOR-2607): what a
 * forced install gets instead of a 500 naming an internal id.
 *
 * @param err - What was thrown.
 * @returns The problem, or `null` for any other error.
 */
export function adapterClash(err: unknown): Problem | null {
  if (!(err instanceof Error) || err.name !== ID_IN_USE.name) return null;
  if (!('code' in err) || err.code !== ID_IN_USE.code) return null;
  return problemBody('conflict', {
    detail: 'An app with that name is already connected. Remove or rename it, then install again.',
  });
}

/**
 * Run one of these writes, or the look that comes before it. A refusal already worded passes
 * through. Anything else is logged as the hand route logged it and answers with the
 * marketplace's own mapping, the chat app connection's clash included.
 *
 * @param what - What failed, for the log line: `install package northwind`.
 * @param work - The write.
 */
export async function orWriteRefusal<T>(what: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof CapabilityToolError) throw err;
    logger.error(`[Marketplace] Failed to ${what}`, err);
    throw writeRefusal(marketplaceProblemOf(err, adapterClash));
  }
}

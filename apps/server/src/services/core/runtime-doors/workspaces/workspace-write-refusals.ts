/**
 * How making and removing a workspace refuse over HTTP on the capability mount (DOR-4978): the
 * whole problem document their hand routes answered with, and what a new workspace brings, for
 * the caller to show.
 *
 * The handler throws the problem the server built and each capability's `httpErrors` reads it
 * back through {@link RefusalSchema}, so nothing the schema does not name is sent.
 *
 * @module services/core/runtime-doors/workspaces/workspace-write-refusals
 */
import { z } from 'zod';
import { WorkspaceProviderTypeSchema } from '@dorkos/shared/workspace';
import { problemBody } from '@dorkos/http-kit';

import { boundaryRefusal } from '@dorkos/shared/path-refusal';

import { BoundaryError } from '../../../../lib/boundary.js';
import { logger } from '../../../../lib/logger.js';
import { CapabilityToolError } from '../../capabilities/capability-definition.js';
import type {
  CapabilityHttpError,
  RebuiltRefusal,
} from '../../capabilities/declarations/refusal-sentences.js';

/** The tool code every one of these refusals throws. */
const WRITE_REFUSED = 'WORKSPACE_WRITE_REFUSED';

const SettingsFileSchema = z.object({
  path: z.string(),
  bytes: z.number(),
  content: z.string().optional(),
  omitted: z.enum(['too-long', 'not-text', 'link']).optional(),
});

/**
 * What a new workspace brings: every settings file written out, every link, and the hooks DorkOS
 * runs, with the hash that binds them.
 */
export const WorkspaceShownSchema = z.object({
  source: z.string(),
  provider: WorkspaceProviderTypeSchema,
  path: z.string().describe('The folder it lands in.'),
  reviewHash: z.string().describe('Send this back as `approvedReviewHash` to allow all of it.'),
  contentHash: z.string().nullable(),
  findings: z.array(z.object({ path: z.string(), message: z.string() })),
  settings: z.array(SettingsFileSchema),
  disclosed: z
    .record(z.string(), z.unknown())
    .nullable()
    .describe('What its skills run, and may do without asking.'),
  links: z.array(z.object({ path: z.string(), target: z.string() })),
  hooks: z.object({ after_create: z.array(z.string()), before_remove: z.array(z.string()) }),
});

/** What a new workspace brings, as the caller is shown it. */
export type WorkspaceShown = z.infer<typeof WorkspaceShownSchema>;

/** The refusal's problem, as the mount may send it: nothing its schema does not read. */
const RefusalSchema = z.object({
  problem: z.object({
    status: z.union([
      z.literal(400),
      z.literal(403),
      z.literal(404),
      z.literal(409),
      z.literal(500),
    ]),
    code: z.enum(['invalid_request', 'declined', 'not_found', 'needs_review', 'internal_error']),
    detail: z.string().min(1),
  }),
  facts: z
    .object({
      workspace: WorkspaceShownSchema,
      commands: z.array(z.string()),
      reviewHash: z.string(),
    })
    .partial(),
});

type Refusal = z.infer<typeof RefusalSchema>;

/** Read a refusal back for the mount (`httpErrors.rebuilds`). */
function rebuilt(payload: unknown): RebuiltRefusal | undefined {
  const read = RefusalSchema.safeParse(payload);
  if (!read.success) return undefined;
  const { problem, facts } = read.data;
  return { ...problem, ...(Object.keys(facts).length > 0 ? { extensions: facts } : {}) };
}

/** The reader each capability declares under one of its `httpErrors`. */
export const WRITE_REFUSALS: Pick<CapabilityHttpError, 'rebuilds'> = {
  rebuilds: { [WRITE_REFUSED]: rebuilt },
};

/**
 * Refuse with one of the problems above.
 *
 * @param code - The problem's code.
 * @param detail - Its sentence.
 * @param facts - What the caller shows beside it. The mount writes a refusal to the debug log, and
 *   these hold files and commands, so they are not enumerable: the caller gets them, the log not.
 */
export function workspaceRefusal(
  code: Refusal['problem']['code'],
  detail: string,
  facts: Refusal['facts'] = {}
): CapabilityToolError {
  const { status } = problemBody(code);
  const payload = { code: WRITE_REFUSED, error: detail, problem: { status, code, detail } };
  Object.defineProperty(payload, 'facts', { value: facts, enumerable: false });
  return new CapabilityToolError(payload);
}

/** The refusal of an id no workspace has. */
export const noSuchWorkspace = () => workspaceRefusal('not_found', 'No workspace with that id.');

/**
 * Run one of these writes, or the look that comes before it. A refusal passes through,
 * and anything else is logged and answers `500`.
 *
 * @param route - The hand route it was, for the log line.
 * @param work - The write.
 */
export async function orWorkspaceRefusal<T>(route: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof CapabilityToolError) throw err;
    if (err instanceof BoundaryError) throw new CapabilityToolError(boundaryRefusal(err));
    logger.error(`[workspaces] ${route} failed`, { err });
    throw workspaceRefusal('internal_error', 'DorkOS hit an error. It’s in the server log.');
  }
}

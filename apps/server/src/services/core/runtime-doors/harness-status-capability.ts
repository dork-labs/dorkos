/**
 * What every agent tool does with every agent file in one project, as the
 * capability the mount serves on `GET /api/harness/status` (spec
 * `harness-sync-status` §2.1, DOR-4978). Sync now and adopt stay hand routes
 * (`routes/harness.ts`).
 *
 * **Who may read it: anyone the hand route answered.** It asked nobody who was
 * calling: it is a read of names and reasons anybody with a shell can already
 * print, inside the directory boundary or `{dorkHome}/agents`, and it writes
 * nothing. So it is an `observe` read with no area, and no MCP surface. Every
 * refusal keeps the hand route's code and sentence: the shared path refusals
 * and {@link HARNESS_TOOL_REFUSALS}.
 *
 * The read runs on the computer side (`services/harness/status-read.ts`) and
 * is wired in by the composition layer (`harnessStatusDeps`), so this
 * front-door module imports no harness code.
 *
 * @module services/core/runtime-doors/harness-status-capability
 */
import { isAbsolute } from 'node:path';
import {
  HarnessStatusQuerySchema,
  HarnessStatusResponseSchema,
  type HarnessStatusResponse,
} from '@dorkos/shared/harness-schemas';
import type { ProblemCode } from '@dorkos/shared/problem';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';

/** Why the computer-side read did not answer (`services/harness/status-read.ts`). */
type HarnessStatusRefusal =
  | 'null-byte'
  | 'outside'
  | 'not-readable'
  | 'check-failed'
  | 'not-a-folder'
  | 'missing'
  | 'unreadable'
  | 'failed';

/** What the status read reads. */
export interface HarnessStatusDeps {
  /** Read one project's status, or say why not; `projectPath` is absolute. */
  readonly read: (
    projectPath: string
  ) => Promise<
    | { readonly ok: true; readonly status: HarnessStatusResponse }
    | { readonly ok: false; readonly refusal: HarnessStatusRefusal }
  >;
}

declare module '../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The harness status read, on `/api/harness/status` (DOR-4978). */
    harnessStatusDeps?: HarnessStatusDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function harnessStatusDepsOf(deps: CapabilityDeps): HarnessStatusDeps {
  if (!deps.harnessStatusDeps) throw new Error('The harness status is unavailable.');
  return deps.harnessStatusDeps;
}

/** One refusal: its problem code and its fixed sentence. */
interface HarnessRefusal {
  readonly code: ProblemCode;
  readonly detail: string;
}

/** The read's own tool codes, each with the hand route's problem code and sentence. */
export const HARNESS_TOOL_REFUSALS = {
  HARNESS_NOT_A_FOLDER: { code: 'not_a_folder', detail: 'Pick a folder, not a file.' },
  HARNESS_PATH_CHECK_FAILED: {
    code: 'internal_error',
    detail: 'Couldn’t check that folder. Try again.',
  },
  HARNESS_STATUS_FAILED: {
    code: 'internal_error',
    detail: 'Couldn’t read this folder’s agent files.',
  },
} as const satisfies Readonly<Record<string, HarnessRefusal>>;

/**
 * The tool code each refusal answers with: the shared path refusals where the
 * hand route said what they say (`routes/capability-refusals.ts`), else this
 * read's own.
 */
const REFUSAL_CODE: Record<HarnessStatusRefusal, string> = {
  'null-byte': 'PATH_NULL_BYTE',
  outside: 'PATH_OUTSIDE_BOUNDARY',
  'not-readable': 'FOLDER_NOT_READABLE',
  'check-failed': 'HARNESS_PATH_CHECK_FAILED',
  'not-a-folder': 'HARNESS_NOT_A_FOLDER',
  missing: 'FOLDER_MISSING',
  unreadable: 'FOLDER_UNREADABLE',
  failed: 'HARNESS_STATUS_FAILED',
};

/** The query, refusing a relative path rather than resolving it against the server's folder. */
const HarnessStatusInputSchema = HarnessStatusQuerySchema.refine(
  ({ projectPath }) => isAbsolute(projectPath),
  { path: ['projectPath'], error: 'projectPath must be an absolute path' }
);

/** `harness.status`: what every agent tool does with every agent file in one project. */
export const harnessStatusCapability = defineCapability({
  id: 'harness.status',
  title: 'Read a project’s agent-file sharing',
  description:
    'One row per agent file, one cell per agent tool the project has turned on, and the ' +
    'projection plan’s own sentence under each. It writes nothing. `state` is `ready`, ' +
    '`not-set-up` (no `.agents/harness.manifest.json`, still `200`) or `unreadable`; on ' +
    'anything but `ready` every list is empty. No file bytes, and no hook commands. ' +
    '`projectPath` must be absolute, inside the directory boundary or under ' +
    '`{dorkHome}/agents`.',
  tier: 'observe',
  area: null,
  areaNote: 'reading which agent files a project shares, by name and reason only',
  input: HarnessStatusInputSchema,
  output: HarnessStatusResponseSchema,
  surfaces: { http: { method: 'get', path: '/api/harness/status' } },
  httpErrors: {
    400: { description: '`invalid_request` or `not_a_folder`: a missing, relative or file path.' },
    403: { description: '`outside_boundary`: outside the boundary and `{dorkHome}/agents`.' },
    404: { description: '`not_found`: no folder there.' },
  },
  invoke: async (deps, { projectPath }) => {
    const outcome = await harnessStatusDepsOf(deps).read(projectPath);
    if (outcome.ok) return outcome.status;
    const code = REFUSAL_CODE[outcome.refusal];
    throw new CapabilityToolError({ code, error: code });
  },
});

/** The harness status read, served on `/api/harness/status` by the mount. */
export const harnessStatusDomain: CapabilityDomain = {
  name: 'harness',
  assertDeps: harnessStatusDepsOf,
  capabilities: [harnessStatusCapability],
};

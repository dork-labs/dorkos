/**
 * Sync now, and moving one skill into `.agents/skills`, as the capabilities the mount serves on
 * `POST /api/harness/syncs` and `POST /api/harness/adopt` (spec `harness-sync-status` §2.2,
 * DOR-4978).
 *
 * **A person, never an agent or an API key** (`http.callerBar: 'person'`, `lib/http/person-bar.ts`):
 * a caller naming itself an agent, holding an approval token or using a key is refused
 * `person_only`, before the body is read, so a caller that may not do this at all gets one answer
 * whatever it sent. Wherever somebody can sign in, only their browser session passes. That holds on
 * the REST path and by id; `KEY_WRITES` (`lib/program-reach/key-writes.ts`) answers `person` for
 * both too. A project's owner syncs from their own terminal with `dorkos harness sync`, which
 * writes the files itself. The central network list refuses both from the network, and they declare
 * no network mode.
 *
 * If either is ever given to agents it is `act`, never `destructive`: an approval card in front of
 * every routine re-sync is the harm DOR-504 and DOR-506 refused twice. The card that matters is on
 * the content.
 *
 * The work runs on the computer side (`services/harness/agent-files/agent-file-writes.ts`) and is wired in by
 * the composition layer (`harnessWriteDeps`), so this front-door module imports no harness code.
 *
 * @module services/core/runtime-doors/settings/harness-write-capabilities
 */
import { isAbsolute } from 'node:path';
import {
  HarnessAdoptBodySchema,
  HarnessAdoptResponseSchema,
  HarnessSyncBodySchema,
  HarnessSyncResponseSchema,
  type HarnessAdoptBody,
  type HarnessAdoptResponse,
  type HarnessSyncResponse,
} from '@dorkos/shared/harness-schemas';
import type { PersonBarCopy } from '@dorkos/shared/capabilities';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../capabilities/capability-definition.js';
import {
  HARNESS_FOLDER_CODES,
  HARNESS_TOOL_REFUSALS,
  type HarnessFolderRefusal,
} from '../harness-status-capability.js';

/** What a write did, or why it did nothing (`services/harness/agent-files/agent-file-writes.ts`). */
type WriteOutcome<T> =
  | { readonly ok: true; readonly result: T }
  | { readonly ok: false; readonly refusal: HarnessFolderRefusal | 'not-set-up' | 'failed' };

/** What the two writes run. */
interface HarnessWriteDeps {
  /** Share one project's agent files; `projectPath` is absolute. */
  readonly sync: (projectPath: string) => Promise<WriteOutcome<HarnessSyncResponse>>;
  /** Move one skill, by name; `projectPath` is absolute. */
  readonly moveSkill: (request: HarnessAdoptBody) => Promise<WriteOutcome<HarnessAdoptResponse>>;
}

declare module '../../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The two agent-file writes, on `/api/harness/syncs` and `/api/harness/adopt` (DOR-4978). */
    harnessWriteDeps?: HarnessWriteDeps;
  }
}

/** The deps, or a fault: the domain is composed only with them. */
function harnessWriteDepsOf(deps: CapabilityDeps): HarnessWriteDeps {
  if (!deps.harnessWriteDeps) throw new Error('The agent-file writes are unavailable.');
  return deps.harnessWriteDeps;
}

/**
 * The write's answer, or its refusal in the hand route's code and sentence.
 *
 * @param outcome - What the write did.
 * @param failed - The tool code for a write that failed.
 */
function answerOf<T>(
  outcome: WriteOutcome<T>,
  failed: 'HARNESS_SYNC_FAILED' | 'HARNESS_MOVE_FAILED'
): T {
  if (outcome.ok) return outcome.result;
  const { refusal } = outcome;
  if (refusal !== 'failed' && refusal !== 'not-set-up') {
    const code = HARNESS_FOLDER_CODES[refusal];
    throw new CapabilityToolError({ code, error: code });
  }
  const code = refusal === 'failed' ? failed : 'HARNESS_NOT_SET_UP';
  throw new CapabilityToolError({ code, error: HARNESS_TOOL_REFUSALS[code].detail });
}

/**
 * Both bodies refuse a relative path. Without that rule one is resolved against the server's own
 * working folder, a directory the caller never named, and a move would rename a file inside
 * whatever repository DorkOS happened to be started in. It is bolted on here because `isAbsolute`
 * is `node:path`, whose answer depends on the platform, and the browser-safe schemas cannot ask it.
 */
const ABSOLUTE = { path: ['projectPath'], error: 'projectPath must be an absolute path' };
const SyncInputSchema = HarnessSyncBodySchema.refine(
  ({ projectPath }) => isAbsolute(projectPath),
  ABSOLUTE
);
const MoveSkillInputSchema = HarnessAdoptBodySchema.refine(
  ({ projectPath }) => isAbsolute(projectPath),
  ABSOLUTE
);

/** What each write says to a caller that is not a person. */
const SYNC_BAR = {
  code: 'person_only',
  subject: 'agent files, in the DorkOS app',
  agent: 'Only a person can sync agent files, in DorkOS.',
} as const satisfies PersonBarCopy;
const MOVE_BAR = {
  code: 'person_only',
  subject: 'agent files, in the DorkOS app',
  agent: 'Only a person can move a skill, in DorkOS.',
} as const satisfies PersonBarCopy;

const AREA_NOTE = 'a person’s own yes to files changing in a project; no agent can call it';
const WHERE =
  ' `projectPath` must be absolute, and inside the configured directory boundary or under ' +
  '`{dorkHome}/agents`.';

/** What both document beyond the mount's own answers. */
const writeErrors = (conflict: string) => ({
  400: { description: '`invalid_request` or `not_a_folder`: a missing, relative or file path.' },
  403: {
    description:
      '`person_only`: an agent, an approval token, an API key, or nobody signed in. ' +
      '`outside_boundary`: outside the boundary and `{dorkHome}/agents`.',
  },
  404: { description: '`not_found`: no folder there.' },
  409: { description: `\`conflict\`: no \`.agents/harness.manifest.json\`, so ${conflict}.` },
  500: { description: '`internal_error`: it failed. The reason is logged, never echoed.' },
});

/** `harness.create_sync`: share one project's agent files with every agent tool it has turned on. */
const createSyncCapability = defineCapability({
  id: 'harness.create_sync',
  title: 'Share this project’s agent files with every agent tool it has turned on',
  description:
    'Writes what is missing and rewrites what is out of date, then answers with the status ' +
    'recomputed after the write. **It also removes files**: links whose skill is gone, a ' +
    'generated hooks file nothing projects hooks to any more, the command wrappers of a package ' +
    'that is no longer installed. Each is removed only when DorkOS can prove it wrote it, and ' +
    'comes back in `swept`, with why it went in `removals`. The same list is readable before the ' +
    'call, as `sweepPreview` and `removals` on `GET /api/harness/status`. One path there is not ' +
    'a deletion: `.claude/settings.local.json` keeps every key you own and loses only the hook ' +
    'entries DorkOS added. Only a person, never an agent or an API key. A package whose hooks nobody has allowed does ' +
    'not hold up the answer: its commands are left out, an approval card goes up, and the ' +
    'package is named in `askedAbout`. When somebody allows it, the projection runs again.' +
    WHERE,
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: SyncInputSchema,
  output: HarnessSyncResponseSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/harness/syncs',
      audience: 'person',
      callerBar: 'person',
      personCopy: SYNC_BAR,
    },
  },
  httpErrors: writeErrors('there is nothing to share yet'),
  invoke: async (deps, { projectPath }) =>
    answerOf(await harnessWriteDepsOf(deps).sync(projectPath), 'HARNESS_SYNC_FAILED'),
});

/** `harness.move_skill`: move one skill to `.agents/skills`, where every agent reads it. */
const moveSkillCapability = defineCapability({
  id: 'harness.move_skill',
  title: 'Move one skill into `.agents/skills`, where every agent reads it',
  description:
    'Moves one skill, by name, out of the folder only some agent tools look in and into ' +
    '`.agents/skills`, plus the link Claude Code reads it through when this project has Claude ' +
    'Code turned on. It answers with the status recomputed after the move, in the same lock. ' +
    '**A refusal is a `200`**: a skill that is not there, one already shared, one whose settings ' +
    'only Claude Code understands, or a target that already holds something comes back in ' +
    '`refusals` with one sentence saying what to do. Only a person, never an agent or an API key. With ' +
    '`claudeOnly: true` nothing moves: the skill is recorded as belonging to Claude Code, and ' +
    'the other tools are told why they do not get it.' +
    WHERE,
  tier: 'act',
  area: null,
  areaNote: AREA_NOTE,
  input: MoveSkillInputSchema,
  output: HarnessAdoptResponseSchema,
  surfaces: {
    http: {
      method: 'post',
      path: '/api/harness/adopt',
      audience: 'person',
      callerBar: 'person',
      personCopy: MOVE_BAR,
    },
  },
  httpErrors: writeErrors('there is nothing to move a skill within'),
  invoke: async (deps, request) =>
    answerOf(await harnessWriteDepsOf(deps).moveSkill(request), 'HARNESS_MOVE_FAILED'),
});

/** The two agent-file writes, served on `/api/harness` by the mount. */
export const harnessWriteDomain: CapabilityDomain = {
  name: 'harness',
  assertDeps: harnessWriteDepsOf,
  capabilities: [createSyncCapability, moveSkillCapability],
};

/**
 * Read one project's agent-file status for `GET /api/harness/status`, the read
 * the capability mount serves as `harness.status`
 * (`services/core/runtime-doors/harness-status-capability.ts`, DOR-4978).
 *
 * It writes nothing (DOR-678's rule): no manifest is scaffolded, nothing is
 * turned on, and no settings store is opened beyond the running server's own.
 * The answer is {@link buildHarnessStatus}'s model as-is, plus `claudeOnly`,
 * the one field the model cannot compute. A path the read may not answer about
 * comes back as a refusal kind, never thrown, so the capability keeps the hand
 * route's codes and sentences; a failure's cause goes to the log, never the
 * answer, because the engine's message can name a path the caller did not send.
 *
 * Computer-side: the capability is handed this reader by the composition layer.
 *
 * @module services/harness/status-read
 */
import { stat } from 'node:fs/promises';
import type { HarnessId, HarnessStatusResponse } from '@dorkos/shared/harness-schemas';
import { BoundaryError, validateBoundaryOrDorkHome } from '../../lib/boundary.js';
import { logger } from '../../lib/logger.js';
import { storedHookDecisions, type HookDecisions } from './hook-consent.js';
import { collectClaudeOnlyPlugins } from './claude-enabled-plugins.js';
import { buildHarnessStatus } from './status.js';
import { dorkosHarness } from './dorkos-harness.js';
import { provenDorkosInstallsIfFull } from './dorkos-installed.js';

/** What the read reads. */
export interface HarnessStatusReadOptions {
  /** Resolved DorkOS data directory (see `.claude/rules/dork-home.md`). */
  readonly dorkHome: string;
  /** The stored hook decisions; the running server's open store by default. */
  readonly readHookDecisions?: () => HookDecisions;
  /** Which agent tool DorkOS's own sessions run on; the running server's store by default. */
  readonly dorkosHarness?: () => HarnessId | undefined;
}

/**
 * Why the read did not answer, each the hand route's own refusal: the
 * boundary's three (`null-byte`, `outside`, `not-readable`), a check that
 * failed, a file where a folder was asked for, no folder there, a folder that
 * would not stat, and a status read that failed.
 */
export type HarnessStatusRefusal =
  | 'null-byte'
  | 'outside'
  | 'not-readable'
  | 'check-failed'
  | 'not-a-folder'
  | 'missing'
  | 'unreadable'
  | 'failed';

/** The status, or why there is none. */
export type HarnessStatusOutcome =
  | { readonly ok: true; readonly status: HarnessStatusResponse }
  | { readonly ok: false; readonly refusal: HarnessStatusRefusal };

/** A refusal, as the outcome carries it. */
const refused = (refusal: HarnessStatusRefusal): HarnessStatusOutcome => ({ ok: false, refusal });

/**
 * The canonical folder the read may answer about, or why not.
 *
 * @param projectPath - The absolute path the caller sent.
 */
async function resolveProject(
  projectPath: string
): Promise<{ path: string } | { refusal: HarnessStatusRefusal }> {
  let resolved: string;
  try {
    resolved = await validateBoundaryOrDorkHome(projectPath);
  } catch (err: unknown) {
    if (err instanceof BoundaryError) {
      if (err.code === 'NULL_BYTE') return { refusal: 'null-byte' };
      return { refusal: err.code === 'OUTSIDE_BOUNDARY' ? 'outside' : 'not-readable' };
    }
    logger.error('[harness] GET /status boundary check failed', { err, projectPath });
    return { refusal: 'check-failed' };
  }
  try {
    if (!(await stat(resolved)).isDirectory()) return { refusal: 'not-a-folder' };
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { refusal: 'missing' };
    if (code === 'EACCES') return { refusal: 'not-readable' };
    logger.error('[harness] GET /status could not read the project directory', {
      err,
      projectPath: resolved,
    });
    return { refusal: 'unreadable' };
  }
  return { path: resolved };
}

/**
 * Read one project's status, or say why not.
 *
 * @param projectPath - An absolute path; the caller checks that it is.
 * @param options - See {@link HarnessStatusReadOptions}.
 */
export async function readHarnessStatus(
  projectPath: string,
  options: HarnessStatusReadOptions
): Promise<HarnessStatusOutcome> {
  const { dorkHome } = options;
  const readHookDecisions = options.readHookDecisions ?? storedHookDecisions;
  const readDorkosHarness = options.dorkosHarness ?? dorkosHarness;
  const project = await resolveProject(projectPath);
  if ('refusal' in project) return refused(project.refusal);
  const resolved = project.path;
  try {
    // Which packages DorkOS installed here, when the preset is Full (DOR-3422).
    const proven = await provenDorkosInstallsIfFull(
      resolved,
      dorkHome,
      readHookDecisions().full === true
    );
    const status = buildHarnessStatus({
      projectPath: resolved,
      dorkHome,
      decisions: readHookDecisions(),
      ...(proven === undefined ? {} : { dorkosInstalled: proven }),
      // The one fact about this DorkOS the tree cannot show (DOR-1901).
      dorkosHarness: readDorkosHarness(),
    });
    const claudeOnly = await collectClaudeOnlyPlugins({ projectPath: resolved, dorkHome });
    return { ok: true, status: { ...status, claudeOnly } };
  } catch (err: unknown) {
    logger.error('[harness] GET /status failed', { err, projectPath: resolved });
    return refused('failed');
  }
}

/**
 * The reader the `harness.status` capability is handed: {@link readHarnessStatus}
 * bound to one server's options.
 *
 * @param options - See {@link HarnessStatusReadOptions}.
 */
export function harnessStatusReader(
  options: HarnessStatusReadOptions
): (projectPath: string) => Promise<HarnessStatusOutcome> {
  return (projectPath) => readHarnessStatus(projectPath, options);
}

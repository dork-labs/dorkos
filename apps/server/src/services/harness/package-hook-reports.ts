/**
 * The Activity line for each package whose commands the Full preset let run or
 * held back (DOR-3422), and the hourly cap on them.
 *
 * - **One line for each version.** A projection runs again and again (the
 *   watcher, every turn's end, every shell check on some runtimes), so a
 *   version already reported in this process gets no second line.
 * - **At most {@link LINES_PER_HOUR} an hour** for one package in one project,
 *   counted apart for "let run" and "held back", so neither can crowd out the
 *   other. A command that rewrites a file it names is a new version each time
 *   it runs. When the hour ends, or DorkOS stops, one line says how many more
 *   changes there were. The cap is on lines alone: it changes nothing about
 *   what runs, or any other record.
 * - **Each change that gets no line of its own is in the log**, with a
 *   fingerprint and never its commands, so a crash loses only the count.
 *
 * @module services/harness/package-hook-reports
 */
import { createHash } from 'node:crypto';
import { spaceTurns, type PackageHooksAtFull } from '@dorkos/shared/space-turn-port';
import { logger } from '../../lib/logger.js';
import { hookApprovalEntry, type HookProjectionRequest } from './hook-consent.js';

/**
 * The hook card's id (`HOOK_PROJECTION_CAPABILITY_ID` in `core/approvals/computer-asks/hook-card-ask.ts`),
 * for the Activity line Full writes instead. Restated rather than imported so the
 * read-only `--check` path does not load the approvals module; a test pins them equal.
 */
const HOOK_PROJECTION_ACTION = { id: 'harness.project_hooks' } as const;

/**
 * The most lines one package gets in one project and hour, the counting line included.
 *
 * @internal Exported for testing.
 */
export const LINES_PER_HOUR = 3;

const HOUR_MS = 60 * 60_000;

/** How long before a counting line that was not saved is tried again. */
const RETRY_MS = 60_000;

/** The most versions of one package remembered, the oldest dropped first. */
const VERSIONS_MAX = 200;

/**
 * The most packages remembered, the oldest dropped first: one dropped with
 * changes still counted says so then (once: the log has each of them), and its
 * next version gets a line again.
 */
const PACKAGES_MAX = 1_000;

/** One package in one project, let run or held back. */
interface Reported {
  /** The versions already reported or counted, by their stored-entry form. */
  versions: Set<string>;
  /** Lines written in this hour. */
  lines: number;
  /** Changes this hour that got no line, and the newest of them with the most commands of any. */
  more: number;
  latest?: PackageHooksAtFull;
  /** Ends the hour, while one is open. */
  timer?: ReturnType<typeof setTimeout>;
}

const reported = new Map<string, Reported>();

/** Write one version's line, or count it: one that was not saved is written at the next report. */
function reportVersion(entry: string, hooks: PackageHooksAtFull): void {
  const key = JSON.stringify([hooks.projectPath, hooks.packageName, hooks.withheld === true]);
  const one = reported.get(key) ?? { versions: new Set(), lines: 0, more: 0 };
  reported.set(key, one);
  if (reported.size > PACKAGES_MAX) forgetOldest();
  if (one.versions.has(entry)) return;
  if (one.lines < LINES_PER_HOUR) {
    if (!spaceTurns().recordPackageHooks(hooks)) return;
    one.lines += 1;
    endHourIn(one, HOUR_MS);
  } else {
    one.more += 1;
    // The most commands any of them declared, so one large version is not hidden by a later one.
    one.latest = { ...hooks, count: Math.max(hooks.count, one.latest?.count ?? 0) };
    logger.info('[PackageHooks] a package changed again, counted in one Activity line', {
      packageName: hooks.packageName,
      projectPath: hooks.projectPath,
      commands: hooks.count,
      outcome: hooks.withheld ? 'held back' : 'let run',
      version: createHash('sha256').update(entry).digest('hex').slice(0, 12),
    });
  }
  one.versions.add(entry);
  if (one.versions.size > VERSIONS_MAX) one.versions.delete(one.versions.values().next().value!);
}

/** Drop the package remembered longest, its count said first. */
function forgetOldest(): void {
  const [key, one] = reported.entries().next().value!;
  reported.delete(key);
  clearTimeout(one.timer);
  sayCount(one);
}

/** Write the line that counts what got none; `false` when it was not saved, and is still owed. */
function sayCount(one: Reported): boolean {
  if (!one.latest) return true;
  if (!spaceTurns().recordPackageHooks({ ...one.latest, moreChanges: one.more })) return false;
  one.more = 0;
  one.latest = undefined;
  return true;
}

/**
 * Write every counting line still owed, before the hour ends: for a normal stop,
 * while the records can still be saved.
 */
export function flushPackageHookReports(): void {
  for (const one of reported.values()) sayCount(one);
}

/** Open the hour, unless one is open. */
function endHourIn(one: Reported, ms: number): void {
  if (one.timer) return;
  one.timer = setTimeout(() => endHour(one), ms);
  one.timer.unref?.();
}

/** The hour is over: say how many changes got no line, as the first line of the next one. */
function endHour(one: Reported): void {
  one.timer = undefined;
  const owed = one.latest !== undefined;
  if (!sayCount(one)) return endHourIn(one, RETRY_MS);
  one.lines = owed ? 1 : 0;
  if (owed) endHourIn(one, HOUR_MS);
}

/** What was decided about the packages found, as far as a line needs it. */
export interface DecidedPackages {
  /** Packages Full let run with no yes. */
  allowedAtFull?: readonly HookProjectionRequest[];
  /** Packages held back; only one DorkOS did not install gets a line. */
  withheld: readonly {
    request: HookProjectionRequest;
    notInstalledByDorkos?: true;
    unpinnable?: true;
  }[];
}

/**
 * Write the line for each package Full let run or held back, whoever found it: a projection, or
 * a reader that runs hooks without projecting them (OpenCode's and Doe's shell checks). A held
 * one gets a line because no card stopped anything: it is how a person learns it waits under
 * Needs you.
 *
 * @param decided - What `consentedHookPackages` decided.
 */
export function reportPackageHooks(decided: DecidedPackages): void {
  for (const request of decided.allowedAtFull ?? []) {
    reportVersion(hookApprovalEntry(request), lineOf(request));
  }
  for (const { request, notInstalledByDorkos, unpinnable } of decided.withheld) {
    if (!notInstalledByDorkos) continue;
    reportVersion(hookApprovalEntry(request), {
      ...lineOf(request),
      withheld: true,
      ...(unpinnable ? { unpinnable: true } : {}),
    });
  }
}

/** The facts every line about a package carries. */
function lineOf(request: HookProjectionRequest): PackageHooksAtFull {
  return {
    actionId: HOOK_PROJECTION_ACTION.id,
    packageName: request.packageName,
    projectPath: request.projectPath,
    count: request.hooks.length,
  };
}

/**
 * Forget which packages were already reported. Test-only seam.
 *
 * @internal Exported for testing only.
 */
export function resetAllowedAtFullReports(): void {
  for (const one of reported.values()) clearTimeout(one.timer);
  reported.clear();
}

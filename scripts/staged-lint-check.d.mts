/**
 * Types for `staged-lint-check.mjs`, the pre-commit lint: ESLint on the staged
 * files only, run per package from that package's directory (DOR-5629).
 *
 * @module scripts/staged-lint-check
 */

/** One ESLint run: a package directory and the staged files in it. */
export interface StagedLintRun {
  /** The package directory relative to the repo root, or `.` for root files. */
  dir: string;
  /** `files` lints the listed files; `package` runs the package's own lint script. */
  mode: 'files' | 'package';
  /** Staged files, relative to `dir`. */
  files: string[];
}

/** A staged file the hook leaves alone, and why. */
export interface StagedLintSkip {
  file: string;
  reason: string;
}

/**
 * The ESLint targets named in a package.json lint script (`.` or `src`), or null
 * when the script cannot be read as an ESLint call.
 *
 * @param script - A package.json script.
 */
export function eslintTargets(script: string | undefined): string[] | null;

/**
 * Group staged files into one ESLint run per package and list the files skipped.
 *
 * @param files - Staged paths, relative to `cwd` or absolute.
 * @param options - The repo root, and the directory the paths are relative to.
 */
export function planStagedLint(
  files: string[],
  options: { repoRoot: string; cwd?: string }
): { runs: StagedLintRun[]; skipped: StagedLintSkip[] };

/**
 * The command for one run: the package's local ESLint on its files, or its own
 * lint script.
 *
 * @param run - One run from {@link planStagedLint}.
 * @param repoRoot - The repo root.
 */
export function eslintCommand(
  run: StagedLintRun,
  repoRoot: string
): { cwd: string; bin: string; args: string[] };

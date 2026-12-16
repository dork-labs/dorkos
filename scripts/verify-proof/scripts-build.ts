import { statSync } from 'node:fs';
import path from 'node:path';

// Relative dist imports in scripts/harness-smoke and its tests.
const HARNESS_SMOKE_IMPORTS = [
  'index',
  'apply/apply',
  'manifest/schema',
  'vendor-facts/coverage',
  'vendor-facts/index',
];

/**
 * The harness smoke's compiled JavaScript and declarations, plus one readiness
 * marker per workspace package it loads. The hosted job builds the same graph.
 * @internal Exported for testing.
 */
export const SCRIPTS_BUILD_OUTPUTS: readonly string[] = [
  ...HARNESS_SMOKE_IMPORTS.flatMap((entry) => [
    `packages/harness/dist/${entry}.js`,
    `packages/harness/dist/${entry}.d.ts`,
  ]),
  'packages/shared/dist/bounded-read.js',
  'packages/skills/dist/parser.js',
  'packages/marketplace/dist/index.js',
  'packages/operating-skills/dist/index.js',
  'packages/extension-api/dist/manifest-schema.js',
];

/**
 * Plan the cold-worktree build before a caller runs the full scripts suite.
 * Turbo follows the harness build's workspace dependencies. This prerequisite
 * leaves the verification steps and their run summaries to the caller.
 *
 * @param cwd - The checkout where the scripts suite will run.
 * @returns Arguments to pnpm when build outputs are missing.
 */
export function scriptsBuildArgs(cwd: string): readonly string[] | undefined {
  const ready = SCRIPTS_BUILD_OUTPUTS.every((file) =>
    statSync(path.join(cwd, file), { throwIfNoEntry: false })?.isFile()
  );
  return ready
    ? undefined
    : ['heavy', 'pnpm', 'exec', 'turbo', 'build', '--filter=@dorkos/harness'];
}

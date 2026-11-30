/**
 * Start a release-branch publish, only when the ship gate passes the routine
 * base it was cut at. The Release Publish workflow's own `gate` job runs the
 * same gate again on GitHub right before npm; this local check stops a dispatch
 * that would only be refused there:
 *
 *   pnpm release:dispatch <X.Y.Z> <expected-sha> <base-sha>
 *
 * Routine mode only: hotfix publishing is off in the workflow itself.
 */
import { execFileSync } from 'node:child_process';
import { runIfMain } from '../release-branch/entry.ts';
import { checkShipProof, ReleaseGateRefusal, type ReleaseGateRunner } from './ship-proof.ts';

/** What {@link releaseDispatch} starts. */
export interface ReleaseDispatchRequest {
  /** The release version, `X.Y.Z` (the branch is `release/vX.Y.Z`). */
  version: string;
  /** The full SHA the branch tip must equal. */
  expectedSha: string;
  /** The main commit the branch was cut at, the routine base the gate checks. */
  base: string;
  /** The repository to resolve the SHAs in. */
  cwd: string;
  /** Runs the ship gate; the real one by default. */
  gate?: ReleaseGateRunner;
}

/**
 * Check the ship gate for the base, then dispatch Release Publish on main with
 * the same values. Returns the PASS line.
 *
 * @param request - The version, SHAs, repository and gate.
 * @param gh - Runs `gh` with these arguments; the real CLI by default.
 */
export function releaseDispatch(
  request: ReleaseDispatchRequest,
  gh: (args: string[]) => void = (args) => {
    execFileSync('gh', args, { cwd: request.cwd, stdio: 'inherit' });
  }
): string {
  const { version, expectedSha, base, cwd, gate } = request;
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))
    throw new ReleaseGateRefusal(`"${version}" is not a release version (X.Y.Z).`);
  for (const sha of [expectedSha, base])
    if (!/^[0-9a-f]{40}$/.test(sha))
      throw new ReleaseGateRefusal(`"${sha}" is not a full 40-hex commit SHA.`);
  const pass = checkShipProof({ version, target: base, cwd, gate });
  gh([
    'workflow',
    'run',
    'release-publish.yml',
    '--ref',
    'main',
    '-f',
    `version=${version}`,
    '-f',
    `expected_sha=${expectedSha}`,
    '-f',
    'mode=routine',
    '-f',
    `base=${base}`,
  ]);
  return pass;
}

runIfMain(import.meta.url, () => {
  const rest = process.argv.slice(2);
  if (rest.length !== 3)
    throw new ReleaseGateRefusal('Usage: pnpm release:dispatch <X.Y.Z> <expected-sha> <base-sha>');
  console.log(
    releaseDispatch({
      version: rest[0]!,
      expectedSha: rest[1]!,
      base: rest[2]!,
      cwd: process.cwd(),
    })
  );
});

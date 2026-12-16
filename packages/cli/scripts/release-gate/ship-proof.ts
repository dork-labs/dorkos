/**
 * The ship gate the tag and publish steps run themselves. The proof is what
 * GitHub records for the exact commit, read by `scripts/release-gate.sh`, the
 * same decision the daily release and the Release Publish workflow make:
 *
 *   1. the commit is on main's first-parent history and nothing reverted it;
 *   2. its own full runs on main (browser-test, test) concluded success;
 *   3. every required check passed on it in the merge queue;
 *   4. Security read every merge since the previous release, or signed a
 *      RELEASE-OK naming this version and the commit's full SHA;
 *   5. QA's GO, on a release-ok issue, names this version and the commit's
 *      full SHA (DOR-5689).
 *
 * The gate passes only on the exact line `SHIP`. Any other answer, or a gate
 * that cannot run, refuses, naming the version and the commit. The gate script
 * is the committed one in this file's own checkout (for a publish, the tag,
 * which reached main through the merge queue), run by `/bin/bash` with an
 * environment built from nothing ({@link releaseGateEnv}).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// Release Publish loads this checkout with plain Node before its dependencies are built.
import { links } from '../../../shared/src/links.ts';

/**
 * The gate script, from the same checkout as this file.
 *
 * @internal Exported for testing.
 */
export const RELEASE_GATE_SCRIPT = fileURLToPath(
  new URL('../../../../scripts/release-gate.sh', import.meta.url)
);

/** A refusal to tag or publish, naming the version and the commit it was asked about. */
export class ReleaseGateRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReleaseGateRefusal';
  }
}

/** Runs `scripts/release-gate.sh` with these arguments and returns its standard output. */
export type ReleaseGateRunner = (args: string[]) => string;

/**
 * The repository every release is proven against.
 *
 * @internal Exported for testing.
 */
export const RELEASE_REPOSITORY = links.repoSlug;

/**
 * The only places the gate looks for `gh`, `jq` and `git` (Homebrew, then the system).
 *
 * @internal Exported for testing.
 */
export const RELEASE_GATE_PATH = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin';

/** How long the gate may take before it counts as not having run. */
const RELEASE_GATE_TIMEOUT_MS = 300_000;

/**
 * The gate's whole environment, built from nothing: `HOME` (where `gh` keeps its
 * sign-in), `GH_TOKEN` when the caller has one, a fixed `PATH`, and the settings
 * release-publish.yml's `gate` job pins. Nothing else from the shell reaches it,
 * so no `BASH_ENV`, exported function, `GH_HOST`, proxy or gate setting can
 * change what it reads or decides.
 *
 * @param env - The caller's environment.
 * @internal Exported for testing.
 */
export function releaseGateEnv(
  env: Record<string, string | undefined> = process.env
): Record<string, string> {
  return {
    ...(env.HOME ? { HOME: env.HOME } : {}),
    ...(env.GH_TOKEN ? { GH_TOKEN: env.GH_TOKEN } : {}),
    PATH: RELEASE_GATE_PATH,
    REPO: RELEASE_REPOSITORY,
    FULL_RUN_WORKFLOWS: 'browser-test.yml test.yml',
    FULL_RUN_EVENTS: 'push schedule',
  };
}

/**
 * The first uncommitted change to the gate or its repository pin in the
 * checkout at `root`, or an empty string when there is none. The gate that runs
 * must be the one that was committed and reviewed.
 *
 * @param root - The checkout that holds the gate (the repository root).
 * @internal Exported for testing.
 */
export function uncommittedGateChange(root: string): string {
  return (
    execFileSync(
      'git',
      [
        'status',
        '--porcelain',
        '--',
        'scripts/release-gate.sh',
        'packages/cli/scripts/release-gate',
        'packages/shared/src/links.ts',
      ],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    )
      .trim()
      .split('\n')[0] ?? ''
  );
}

/** The real gate: `/bin/bash scripts/release-gate.sh <args>`, reading GitHub through `gh`. */
const runReleaseGate: ReleaseGateRunner = (args) =>
  execFileSync('/bin/bash', [RELEASE_GATE_SCRIPT, ...args], {
    encoding: 'utf8',
    env: releaseGateEnv(),
    timeout: RELEASE_GATE_TIMEOUT_MS,
    stdio: ['ignore', 'pipe', 'inherit'],
  });

/** What {@link checkShipProof} checks. */
export interface ShipProofCheck {
  /** The release version, `X.Y.Z`. */
  version: string;
  /** The commit (or tag) about to be tagged, published or dispatched. */
  target: string;
  /** The repository to resolve `target` in. */
  cwd: string;
  /** Runs the gate script; the real one by default. */
  gate?: ReleaseGateRunner;
}

/**
 * Pass only when the gate says `SHIP` for the target's exact commit. Returns the
 * PASS line; throws {@link ReleaseGateRefusal} naming the version and the commit
 * otherwise.
 *
 * @param check - The version, target, repository and gate.
 */
export function checkShipProof(check: ShipProofCheck): string {
  const { version, target, cwd, gate = runReleaseGate } = check;
  let sha: string;
  try {
    sha = execFileSync('git', ['rev-parse', '--verify', `${target}^{commit}`], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    throw new ReleaseGateRefusal(`No ship proof for ${version}: ${target} is not a commit here.`);
  }
  const refuse = (why: string): never => {
    throw new ReleaseGateRefusal(`No ship proof for ${version} at ${sha}: ${why}.`);
  };
  if (gate === runReleaseGate) {
    const root = dirname(dirname(RELEASE_GATE_SCRIPT));
    let change: string;
    try {
      change = uncommittedGateChange(root);
    } catch {
      return refuse(`the release gate's checkout at ${root} could not be read`);
    }
    if (change) return refuse(`the release gate has uncommitted changes in ${root} (${change})`);
  }
  const dir = mkdtempSync(join(tmpdir(), 'release-gate-'));
  let decision: string;
  try {
    const facts = join(dir, 'facts.json');
    writeFileSync(facts, gate(['facts', version, sha]));
    decision = gate(['decide', facts]).trim();
  } catch {
    return refuse('the release gate could not run (is gh signed in?)');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (decision !== 'SHIP')
    return refuse(decision.replace(/^REFUSE /, '') || 'the gate said nothing');
  return `PASS: ${sha} ships as ${version} (on main, full runs green, required checks green in the merge queue, Security read, QA GO for this commit).`;
}

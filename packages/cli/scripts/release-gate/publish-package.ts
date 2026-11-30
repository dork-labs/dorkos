/**
 * Publish one of the release's other npm packages (`@dork-labs/cloud-api`,
 * `@dork-labs/connector-providers`), only from the exact release tag and only
 * at a commit the ship gate passes, the same gate `publish:cli` runs:
 *
 *   tsx publish-package.ts <@dork-labs/name>
 *
 * The release version is the checkout's VERSION, and HEAD must be its `vX.Y.Z`
 * tag. Then `pnpm publish --filter <name>` runs with pnpm's own checks.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runIfMain } from '../release-branch/entry.ts';
import { checkShipProof, ReleaseGateRefusal, type ReleaseGateRunner } from './ship-proof.ts';

/** The packages this step may publish. */
export const RELEASE_PACKAGES = ['@dork-labs/cloud-api', '@dork-labs/connector-providers'];

/**
 * Check that HEAD is the release tag and the ship gate passes it. Returns the
 * PASS line; throws {@link ReleaseGateRefusal} otherwise.
 *
 * @param name - The package to publish.
 * @param cwd - The release checkout.
 * @param gate - Runs the ship gate; the real one by default.
 */
export function checkPackagePublish(name: string, cwd: string, gate?: ReleaseGateRunner): string {
  if (!RELEASE_PACKAGES.includes(name))
    throw new ReleaseGateRefusal(`${name} is not one of ${RELEASE_PACKAGES.join(', ')}.`);
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  if (git('status', '--porcelain'))
    throw new ReleaseGateRefusal(
      'The release checkout has changes. Publish only a clean checkout of the tag.'
    );
  const version = readFileSync(join(cwd, 'VERSION'), 'utf8').trim();
  const head = git('rev-parse', 'HEAD');
  let tagged: string;
  try {
    tagged = git('rev-parse', '--verify', `v${version}^{commit}`);
  } catch {
    throw new ReleaseGateRefusal(
      `v${version} is not tagged here. Tag it with pnpm release:tag first.`
    );
  }
  if (tagged !== head)
    throw new ReleaseGateRefusal(
      `HEAD ${head} is not v${version} (${tagged}). Publish from the tag.`
    );
  return checkShipProof({ version, target: head, cwd, gate });
}

/** How {@link publishPackage} runs its tools; the real ones by default. */
export interface PublishTools {
  /** Runs `pnpm` with these arguments. */
  pnpm?: (args: string[]) => void;
  /** Runs the ship gate. */
  gate?: ReleaseGateRunner;
}

/**
 * Check, then publish with pnpm's own checks. Returns the PASS line.
 *
 * @param name - The package to publish.
 * @param cwd - The release checkout.
 * @param tools - The pnpm and gate runners.
 */
export function publishPackage(name: string, cwd: string, tools: PublishTools = {}): string {
  const {
    pnpm = (args) => {
      execFileSync('pnpm', args, { cwd, stdio: 'inherit' });
    },
    gate,
  } = tools;
  const pass = checkPackagePublish(name, cwd, gate);
  pnpm(['publish', `--filter=${name}`]);
  return pass;
}

runIfMain(import.meta.url, () => {
  const rest = process.argv.slice(2);
  if (rest.length !== 1)
    throw new ReleaseGateRefusal('Usage: publish-package.ts <@dork-labs/name>');
  console.log(publishPackage(rest[0]!, process.cwd()));
});

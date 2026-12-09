/**
 * Tag a release, only at a commit the ship gate passes ({@link checkShipProof}).
 * Replaces the hand-typed `git tag` + `git push` of `/system:release` 6.9:
 *
 *   pnpm release:tag <X.Y.Z> <merged-squash-sha>
 *
 * Refuses, before anything is tagged, a malformed version or SHA, a commit
 * whose VERSION is not the version, a tag that already exists here or on the
 * remote, a version with no GitHub Release yet, and anything the ship gate
 * refuses.
 *
 * The Release must exist (as a draft) before the tag is pushed: the push starts
 * `publish-community.yml`, which waits only ten minutes for it before it gives
 * up attaching the signed Community manifest (0.147.0 shipped without one).
 */
import { execFileSync } from 'node:child_process';
import { runIfMain } from '../release-branch/entry.ts';
import { checkShipProof, ReleaseGateRefusal, type ReleaseGateRunner } from './ship-proof.ts';

/** What {@link releaseTag} tags. */
export interface ReleaseTagRequest {
  /** The release version, `X.Y.Z`. */
  version: string;
  /** The full SHA of the merged release commit. */
  sha: string;
  /** The repository to tag in. */
  cwd: string;
  /** The remote to push the tag to. */
  remote?: string;
  /** Runs the ship gate; the real one by default. */
  gate?: ReleaseGateRunner;
  /** Whether a GitHub Release (draft or published) exists for the tag; asks `gh` by default. */
  releaseExists?: (tag: string) => boolean;
}

/**
 * Ask `gh` whether the repository in `cwd` has a GitHub Release for `tag`. Any
 * failure, a missing Release or a `gh` that cannot answer, reads as no Release.
 *
 * @param cwd - The repository whose remote `gh` resolves.
 */
function ghReleaseExists(cwd: string): (tag: string) => boolean {
  return (tag) => {
    try {
      execFileSync('gh', ['release', 'view', tag, '--json', 'tagName'], {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return true;
    } catch {
      return false;
    }
  };
}

/**
 * Check the ship gate for the exact commit, then create the annotated tag and
 * push it. Returns the PASS line and what was pushed.
 *
 * @param request - The version, commit, repository and gate.
 */
export function releaseTag(request: ReleaseTagRequest): string[] {
  const { version, sha, cwd, remote = 'origin', gate } = request;
  const releaseExists = request.releaseExists ?? ghReleaseExists(cwd);
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version))
    throw new ReleaseGateRefusal(`"${version}" is not a release version (X.Y.Z).`);
  if (!/^[0-9a-f]{40}$/.test(sha))
    throw new ReleaseGateRefusal(`"${sha}" is not a full 40-hex commit SHA.`);
  const tag = `v${version}`;
  let declared: string;
  try {
    declared = git('show', `${sha}:VERSION`);
  } catch {
    throw new ReleaseGateRefusal(`${sha} has no VERSION file here, so it is not a release commit.`);
  }
  if (declared !== version)
    throw new ReleaseGateRefusal(`${sha} is version ${declared}, not ${version}.`);
  if (git('tag', '--list', tag))
    throw new ReleaseGateRefusal(`${tag} already exists here. Never move a release tag.`);
  if (git('ls-remote', '--tags', remote, `refs/tags/${tag}`))
    throw new ReleaseGateRefusal(`${tag} already exists on ${remote}. Never move a release tag.`);
  if (!releaseExists(tag))
    throw new ReleaseGateRefusal(
      `No GitHub Release ${tag} yet (or gh could not read it). Create the draft first: ` +
        `gh release create ${tag} --draft --target ${sha} --title "${tag}" --notes "Notes to follow." ` +
        `The tag push starts the Community image, which waits only ten minutes for the ` +
        `Release to attach its signed manifest.`
    );
  const pass = checkShipProof({ version, target: sha, cwd, gate });
  git('tag', '-a', tag, '-m', `Release ${tag}`, sha);
  try {
    git('push', remote, `refs/tags/${tag}`);
  } catch (error) {
    // Unpushed, the local tag would make the retry refuse as "already exists".
    git('tag', '-d', tag);
    throw error;
  }
  return [pass, `Tagged ${tag} at ${sha} and pushed it to ${remote}.`];
}

/** Parse `<version> <sha>`. */
export function parseReleaseTagArgs(argv: string[]): { version: string; sha: string } {
  if (argv.length !== 2) throw new ReleaseGateRefusal('Usage: pnpm release:tag <X.Y.Z> <sha>');
  return { version: argv[0]!, sha: argv[1]! };
}

runIfMain(import.meta.url, () => {
  const args = parseReleaseTagArgs(process.argv.slice(2));
  for (const line of releaseTag({ version: args.version, sha: args.sha, cwd: process.cwd() }))
    console.log(line);
});

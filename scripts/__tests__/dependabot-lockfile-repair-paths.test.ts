/**
 * Drift guard for `.github/workflows/ci-dependabot-lockfile-repair.yml` and its
 * trigger, `ci-dependabot-lockfile-repair-request.yml` (DOR-4458; since Dec 8, 2026
 * the paths live in the request workflow, ledger 261208-150000).
 *
 * Dependabot's security updates open a PR per workspace directory ("bump hono
 * in /apps/space") that edits only that package's `package.json` and leaves
 * `pnpm-lock.yaml` alone. When the lockfile does not already satisfy the new
 * range, every job on such a PR dies at `pnpm install --frozen-lockfile` with
 * ERR_PNPM_OUTDATED_LOCKFILE (#3662: 17 jobs red on Nov 12). The repair
 * workflow fixes exactly that with a resolver-only run, but it used to trigger
 * on `pnpm-lock.yaml` alone, so it never ran on those PRs.
 *
 * Losing a path here changes no output until the next such PR goes red, so the
 * trigger is pinned from the file. It also pins the two things that keep the
 * wider trigger safe: the `dependabot[bot]` actor gate and the resolver-only
 * flags. The workflow is read as text, like the other workflow guards here,
 * because this directory has no YAML parser.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '../..');
const workflow = readFileSync(
  path.join(repo, '.github/workflows/ci-dependabot-lockfile-repair.yml'),
  'utf8'
);
const request = readFileSync(
  path.join(repo, '.github/workflows/ci-dependabot-lockfile-repair-request.yml'),
  'utf8'
);

/** The `paths:` entries under the request workflow's `on.pull_request`, quotes stripped. */
function triggerPaths(): string[] {
  const block = request.split(/^on:\n {2}pull_request:\n/m)[1]?.split(/^\S/m)[0] ?? '';
  const list = block.split(/^ {4}paths:\n/m)[1] ?? '';
  return [...list.matchAll(/^ {6}- '?([^'\n]+)'?$/gm)].map((m) => m[1] as string);
}

/** GitHub's path-filter glob, for the subset used here: `*` stops at `/`, `**` does not. */
function matches(glob: string, file: string): boolean {
  const re = glob
    .split('**')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*'))
    .join('.*');
  return new RegExp(`^${re}$`).test(file);
}

/** Workspace globs from pnpm-workspace.yaml, e.g. `apps/*`. */
function workspaceGlobs(): string[] {
  const text = readFileSync(path.join(repo, 'pnpm-workspace.yaml'), 'utf8');
  const block = text.split(/^packages:\n/m)[1]?.split(/^\S/m)[0] ?? '';
  return [...block.matchAll(/^ {2}- '?([^'\n]+)'?$/gm)].map((m) => m[1] as string);
}

describe('dependabot-lockfile-repair trigger', () => {
  it('still fires on a lockfile change', () => {
    expect(triggerPaths()).toContain('pnpm-lock.yaml');
  });

  it.each([
    'apps/space/package.json',
    'apps/server/package.json',
    'apps/site/package.json',
    'packages/cli/package.json',
    'package.json',
  ])('fires on a Dependabot PR that changes only %s', (file) => {
    expect(triggerPaths().some((glob) => matches(glob, file))).toBe(true);
  });

  it('covers every workspace package glob in pnpm-workspace.yaml', () => {
    const globs = workspaceGlobs();
    expect(globs.length).toBeGreaterThan(0);
    for (const ws of globs) {
      const sample = `${ws.replace(/\*+/g, 'example')}/package.json`;
      expect(
        triggerPaths().some((glob) => matches(glob, sample)),
        sample
      ).toBe(true);
    }
  });

  it("starts only from the request workflow, on main's copy", () => {
    expect(workflow).toMatch(
      /^on:\n {2}workflow_run:\n {4}workflows: \[ci-dependabot-lockfile-repair-request\]\n {4}types: \[completed\]$/m
    );
    expect(request).toMatch(/^name: ci-dependabot-lockfile-repair-request$/m);
    expect(request).toMatch(/^permissions: \{\}$/m);
  });

  it('keeps the actor gate and the resolver-only run that make the wider trigger safe', () => {
    expect(workflow).toContain(
      "if: github.event.workflow_run.event == 'pull_request' && github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.head_repository.full_name == github.repository && github.event.workflow_run.actor.login == 'dependabot[bot]' && github.event.workflow_run.triggering_actor.login == 'dependabot[bot]'"
    );
    // find-pr's live checks: the part of the gate only a live read provides.
    for (const line of [
      '[ "$author" = "dependabot[bot]" ] || nothing',
      '[ "$repo" = "$REPO" ] && [ "$base" = "main" ] && [ "$state" = "open" ] || nothing',
      '[ "$ref" = "$HEAD_BRANCH" ] || nothing',
      '[ "$sha" = "$HEAD_SHA" ] || nothing',
      'select(.head.sha == $h and .base.ref == "main")',
    ]) {
      expect(workflow, line).toContain(line);
    }
    expect(workflow).toContain("if: needs.find-pr.outputs.number != ''");
    // The concurrency group sits on the repair job, after the gate, keyed on the PR.
    expect(workflow).not.toMatch(/^concurrency:/m);
    expect(workflow).toContain(
      'group: dependabot-lockfile-repair-${{ needs.find-pr.outputs.number }}'
    );
    expect(workflow).toContain(
      'run: pnpm install --lockfile-only --no-frozen-lockfile --ignore-scripts'
    );
  });
});

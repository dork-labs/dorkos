/**
 * A Spaces image is published only from a commit where the space server's Postgres suite passed
 * (Security, Dec 7). The suite, the route isolation census included, runs after merge
 * (test.yml's community-pg, DOR-5130), so the release is where it must be green.
 *
 * Pins the wiring in publish-community.yml (the image build waits on the gate job, which reads
 * runs and nothing more) and the decision in scripts/ci/community-pg-green.jq.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '../..');
const workflow = readFileSync(join(root, '.github/workflows/publish-community.yml'), 'utf8');

/** One job's block: from its `  <name>:` line to the next job, comment lines left out. */
function job(name: string): string {
  const lines = workflow.split('\n');
  const start = lines.indexOf(`  ${name}:`);
  expect(start, `job ${name}`).toBeGreaterThan(-1);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^ {2}[a-z][a-z0-9-]*:$/.test(line));
  return rest
    .slice(0, end === -1 ? undefined : end)
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
}

describe('publish-community.yml', () => {
  it('builds and publishes only after the community-pg gate', () => {
    expect(job('build-and-publish')).toMatch(
      /^ {4}needs: \[tag-is-on-main, community-pg-green\]$/m
    );
  });

  it('runs the gate on a tag push, reading runs and nothing more', () => {
    const gate = job('community-pg-green');
    expect(gate).toMatch(/^ {4}if: startsWith\(github\.ref, 'refs\/tags\/v'\)$/m);
    expect(gate).toMatch(/^ {4}permissions:\n {6}actions: read\n {6}contents: read\n {4}steps:$/m);
  });

  it('fails the job on the script, for this exact commit', () => {
    const gate = job('community-pg-green');
    expect(gate).toMatch(/^ {10}SHA: \$\{\{ github\.sha \}\}$/m);
    expect(gate).toMatch(/^ {8}run: bash scripts\/ci\/community-pg-green\.sh$/m);
  });
});

const SHA = 'a'.repeat(40);
type Run = {
  id: number;
  event: string;
  status: string;
  conclusion: string | null;
  head_branch: string;
  head_sha: string;
  display_title: string;
  jobs: { name: string; status: string; conclusion: string | null }[];
};
const run = (overrides: Partial<Run> = {}): Run => ({
  id: 1,
  event: 'push',
  status: 'completed',
  conclusion: 'success',
  head_branch: 'main',
  head_sha: SHA,
  display_title: 'feat: something',
  jobs: [{ name: 'community-pg', status: 'completed', conclusion: 'success' }],
  ...overrides,
});
const decide = (runs: Run[]) =>
  execFileSync('jq', ['-r', '-f', join(root, 'scripts/ci/community-pg-green.jq')], {
    input: JSON.stringify({ sha: SHA, runs }),
    encoding: 'utf8',
  }).trim();
const pgJob = (status: string, conclusion: string | null) => [
  { name: 'community-pg', status, conclusion },
];

describe('community-pg-green.jq', () => {
  it('passes on a push or canary run on main where community-pg succeeded', () => {
    expect(decide([run()])).toBe('PASS 1');
    expect(decide([run({ id: 7, event: 'schedule' })])).toBe('PASS 7');
  });

  it('fails when nothing has tested this commit, and never waits', () => {
    expect(decide([])).toMatch(/^FAIL no push or canary run/);
    const running = run({ status: 'in_progress', jobs: pgJob('in_progress', null) });
    expect(decide([running])).toMatch(/^FAIL community-pg has not finished/);
  });

  it('fails when community-pg failed, was skipped or is missing', () => {
    expect(decide([run({ jobs: pgJob('completed', 'failure') })])).toMatch(/^FAIL .*failure/);
    expect(decide([run({ jobs: pgJob('completed', 'skipped') })])).toMatch(/^FAIL .*skipped/);
    expect(decide([run({ jobs: [] })])).toMatch(/^FAIL no community-pg job/);
  });

  it('never counts a pull request, a queue build, a dispatch or a bisect', () => {
    for (const event of ['pull_request', 'merge_group', 'workflow_dispatch']) {
      expect(decide([run({ event })]), event).toMatch(/^FAIL/);
    }
    // A bisect is a dispatch, but its title is the tell even if its event were read loosely.
    expect(decide([run({ display_title: 'bisect 1234567 for run 99' })])).toMatch(/^FAIL/);
    expect(decide([run({ head_branch: 'release/v1.2.3' })])).toMatch(/^FAIL/);
    expect(decide([run({ head_sha: 'b'.repeat(40) })])).toMatch(/^FAIL/);
  });

  it('passes when one run passed even if a later one is still going', () => {
    const later = run({ id: 2, status: 'in_progress', jobs: pgJob('in_progress', null) });
    expect(decide([later, run()])).toBe('PASS 1');
  });
});

/** Execute the actual workflow fan-in against complete and damaged shard evidence. */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '../..');
const workflow = readFileSync(path.join(root, '.github/workflows/test.yml'), 'utf8');

// The child git must not inherit a session's GIT_* settings or a person's own config.
const gitEnv = Object.fromEntries(
  // eslint-disable-next-line no-restricted-syntax -- the real step runs under a real environment.
  Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
);
Object.assign(gitEnv, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });

/** Run git in a fixture repo with a fixed identity. */
function git(cwd: string, ...args: string[]): void {
  const result = spawnSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8', env: gitEnv }
  );
  expect(result.status, result.stderr).toBe(0);
}

/** Write a file in a fixture repo, making its folders. */
function put(cwd: string, file: string): void {
  mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  writeFileSync(path.join(cwd, file), `${file}\n`);
}

type Repo =
  | { kind: 'none' }
  | { kind: 'plain'; files: string[] }
  | { kind: 'merge'; files: string[]; removed?: string[] };

/**
 * Run the real "Pick the shard count" step for one event over a fixture repo
 * shaped like actions/checkout's pull request checkout: a test-merge commit
 * whose first parent is the base and whose second parent is the PR's head.
 * `plan` is what the step before it, "Plan this change's suites",
 * handed over; by default a narrow plan that selected one client suite.
 */
function pick(
  event: string,
  repo: Repo,
  plan: { scope: string; dirs?: string } = { scope: 'selected', dirs: 'apps/client ' }
): number[] {
  const cwd = mkdtempSync(path.join(tmpdir(), 'dorkos-shard-count-'));
  try {
    if (repo.kind !== 'none') {
      git(cwd, 'init', '-q', '-b', 'main');
      put(cwd, 'README.md');
      put(cwd, 'apps/server/src/moved.ts');
      git(cwd, 'add', '-A');
      git(cwd, 'commit', '-q', '-m', 'base');
      if (repo.kind === 'merge') git(cwd, 'checkout', '-q', '-b', 'pr');
      for (const file of repo.files) put(cwd, file);
      for (const file of repo.kind === 'merge' ? (repo.removed ?? []) : [])
        git(cwd, 'rm', '-q', file);
      git(cwd, 'add', '-A');
      git(cwd, 'commit', '-q', '-m', 'change');
      if (repo.kind === 'merge') {
        git(cwd, 'checkout', '-q', 'main');
        put(cwd, 'docs/elsewhere.md');
        git(cwd, 'add', '-A');
        git(cwd, 'commit', '-q', '-m', 'main moved on');
        git(cwd, 'merge', '-q', '--no-ff', '-m', 'test merge', 'pr');
      }
    }
    const output = path.join(cwd, 'output.txt');
    writeFileSync(output, '');
    const result = spawnSync('bash', ['-c', step('Pick the shard count')], {
      cwd,
      encoding: 'utf8',
      env: {
        ...gitEnv,
        EVENT: event,
        GITHUB_OUTPUT: output,
        SCOPE: plan.scope,
        DIRS: plan.dirs ?? '',
      },
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const line = readFileSync(output, 'utf8').trim();
    expect(line).toMatch(/^matrix=\[/);
    return JSON.parse(line.slice('matrix='.length)) as number[];
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

const TEN = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
// The full sweep's list (the queue with every suite planned, the push run on
// main and the canary), read from the real step (ledger 261031-150702, ten since
// DOR-5113, ledger 261123-194400).
const shardIds = pick('merge_group', { kind: 'none' }, { scope: 'full' });
const prShardIds = pick('pull_request', { kind: 'merge', files: ['apps/client/src/a.ts'] });

/** Extract the real shell body; no copy of the lane intersection algorithm. */
function step(name: string): string {
  const lines = workflow.split('\n');
  const start = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  expect(start).toBeGreaterThanOrEqual(0);
  const run = lines.findIndex((line, index) => index > start && line.trim() === 'run: |');
  expect(run).toBeGreaterThan(start);
  const indent = lines[run]!.search(/\S/) + 2;
  const body: string[] = [];
  for (const line of lines.slice(run + 1)) {
    if (line.trim() && line.search(/\S/) < indent) break;
    body.push(line.slice(indent));
  }
  return body.join('\n');
}

type Copy = { id: number; total?: number; missingLane?: boolean };
/** Run the actual identity writer and fan-in over finite artifact fixtures. */
function lane(copies: Copy[]) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'dorkos-six-shards-'));
  try {
    const summary = path.join(cwd, 'summary.md');
    writeFileSync(summary, '');
    const writer = step('Read the quarantine lane')
      .split('\n')
      .find((line) => line.includes('> "$RUNNER_TEMP/shard.txt"'))!;
    expect(writer).toBeTruthy();
    for (const [index, copy] of copies.entries()) {
      const dir = path.join(cwd, 'lane', `copy-${index}`);
      mkdirSync(dir, { recursive: true });
      const command = writer
        .replaceAll('${{ matrix.shard }}', String(copy.id))
        .replaceAll('${{ strategy.job-total }}', String(shardIds.length));
      const written = spawnSync('bash', ['-e', '-c', command], {
        cwd,
        encoding: 'utf8',
        // eslint-disable-next-line no-restricted-syntax -- real bash step reads runner paths.
        env: { ...process.env, RUNNER_TEMP: dir },
      });
      expect(written.status, written.stderr).toBe(0);
      if (copy.total !== undefined)
        writeFileSync(path.join(dir, 'shard.txt'), `${copy.id}/${copy.total}\n`);
      if (!copy.missingLane)
        writeFileSync(
          path.join(dir, 'quarantine.txt'),
          `apps/client/shared.test.ts > same\napps/client/only-${index}.test.ts > distinct\n`
        );
    }
    const result = spawnSync(
      'bash',
      ['-e', '-o', 'pipefail', '-c', step('Agree on the lane this build ran under')],
      {
        cwd,
        encoding: 'utf8',
        // eslint-disable-next-line no-restricted-syntax -- real bash step reads runner paths.
        env: { ...process.env, RUNNER_TEMP: cwd, GITHUB_STEP_SUMMARY: summary },
      }
    );
    return {
      status: result.status,
      output: result.stdout + result.stderr,
      intersection: (() => {
        try {
          return readFileSync(path.join(cwd, 'quarantine.txt'), 'utf8');
        } catch {
          return '';
        }
      })(),
    };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

const complete = () => shardIds.map((id) => ({ id }));
describe('ten-way unit file work division in the queue', () => {
  it('uses every matrix identity once and each sweep partitions its own leg', () => {
    expect(shardIds).toEqual(TEN);
    // A narrow pull request runs fewer shards. Both sweeps read their total from
    // the matrix itself, so no line can name a total the matrix did not run.
    expect(prShardIds).toEqual([1, 2]);
    expect(workflow).not.toMatch(/--shard=\$\{\{ matrix\.shard \}\}\/\d/);
    expect(
      workflow.match(/--shard=\$\{\{ matrix\.shard \}\}\/\$\{\{ strategy\.job-total \}\}/g)
    ).toHaveLength(2);
    // Nothing in the shard job names a literal total: titles, shard.txt, the retry report.
    const start = workflow.indexOf('\n  test-shard:\n');
    expect(start).toBeGreaterThan(0);
    const end = workflow.indexOf('\n  test-binary:\n', start);
    const job = workflow.slice(start, end > start ? end : undefined);
    expect(job).not.toMatch(/\$\{\{ matrix\.shard \}\}\/\d|%s\/\d/);
    const result = lane(complete());
    expect(result.status, result.output).toBe(0);
    expect(result.intersection).toBe('apps/client/shared.test.ts > same\n');
  });
  it('refuses a missing matrix copy instead of widening the intersection', () => {
    const result = lane(complete().slice(0, -1));
    expect(result.status).not.toBe(0);
    expect(result.output).toContain(`only ${shardIds.length - 1} handed over`);
  });
  it('refuses duplicate identities even with a full set of artifact directories', () => {
    const result = lane([...complete().slice(0, -1), { id: shardIds.length - 1 }]);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain(`not shards 1..${shardIds.length} exactly`);
  });
  it('refuses a stale denominator rather than mixing runs', () => {
    const result = lane([...complete().slice(0, -1), { id: shardIds.length, total: 6 }]);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain('disagree about how many');
  });
  it('refuses a missing lane body even when every identity arrived', () => {
    const result = lane([...complete().slice(0, -1), { id: shardIds.length, missingLane: true }]);
    expect(result.status).not.toBe(0);
    expect(result.output).toContain('not every shard handed over');
  });
});

describe('the memory watch (ledger 270101-210706)', () => {
  // A shard froze in the queue on Jan 1, 2027 before the watch had started.
  it('starts once, before both suite steps', () => {
    const start = 'run: bash scripts/ci-memory-watch.sh start';
    expect(workflow.split(start)).toHaveLength(2);
    for (const suite of [
      "Run every package's test suite",
      "Run the affected packages' test suites",
    ]) {
      const at = workflow.indexOf(`- name: ${suite} (shard`);
      expect(at, `no step named "${suite}"`).toBeGreaterThan(-1);
      expect(workflow.indexOf(start)).toBeLessThan(at);
    }
  });
});

describe('how many shards a run gets (ledger 261031-150702)', () => {
  it('reads the matrix from the picker job, which test-shard needs', () => {
    expect(workflow).toMatch(/^ {2}test-shard:\n {4}needs: \[test-shard-count\]\n/m);
    expect(workflow).toMatch(
      /^ {8}shard: \$\{\{ fromJSON\(needs\.test-shard-count\.outputs\.matrix\) \}\}$/m
    );
    expect(workflow).toMatch(/^ {6}matrix: \$\{\{ steps\.count\.outputs\.matrix \}\}$/m);
  });
  it.each(['push', 'schedule', 'workflow_dispatch'])(
    '%s always gets ten, whatever plan it is handed',
    (event) => {
      expect(pick(event, { kind: 'none' })).toEqual(TEN);
      expect(pick(event, { kind: 'none' }, { scope: 'full' })).toEqual(TEN);
    }
  );
  // The queue runs its plan (DOR-5130): ten for every suite or a plan that
  // reaches apps/server or packages/shared, two for anything narrower. Any
  // doubt keeps ten.
  it.each([
    [{ scope: 'full' }, TEN],
    [{ scope: '' }, TEN],
    [{ scope: 'selected', dirs: '' }, TEN],
    [{ scope: 'selected', dirs: 'apps/client packages/shared ' }, TEN],
    [{ scope: 'selected', dirs: 'apps/client apps/server ' }, TEN],
    [{ scope: 'selected', dirs: 'apps/client packages/shared-ui ' }, [1, 2]],
    [{ scope: 'selected', dirs: 'apps/server-notes packages/ci-steward ' }, [1, 2]],
  ])('merge_group with plan %j gets %j', (plan, expected) => {
    expect(pick('merge_group', { kind: 'none' }, plan)).toEqual(expected);
  });
  // A release pull request runs the full sweep, like the queue's every suite.
  it('release_pull_request always gets ten', () => {
    expect(pick('release_pull_request', { kind: 'none' })).toEqual(TEN);
  });
  // The last four are files `turbo --affected` reads as touching every package
  // (#3361 ran all 33 suites on two shards for a turbo.json edit).
  it.each([
    'apps/server/src/services/a.ts',
    'packages/shared/src/b.ts',
    'turbo.json',
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
  ])('a pull request that changes %s gets ten', (file) => {
    expect(pick('pull_request', { kind: 'merge', files: ['apps/client/src/a.ts', file] })).toEqual(
      TEN
    );
  });
  it('a pull request that only deletes a server file still gets ten', () => {
    expect(
      pick('pull_request', { kind: 'merge', files: [], removed: ['apps/server/src/moved.ts'] })
    ).toEqual(TEN);
  });
  it('a pull request near but outside those folders keeps two', () => {
    expect(
      pick('pull_request', {
        kind: 'merge',
        files: [
          'packages/shared-ui/a.ts',
          'apps/server-notes.md',
          'docs/apps/server/a.md',
          'apps/client/package.json',
          'docs/turbo.json',
        ],
      })
    ).toEqual([1, 2]);
  });
  it('falls back to ten when HEAD is not a test-merge commit', () => {
    expect(pick('pull_request', { kind: 'plain', files: ['apps/client/src/a.ts'] })).toEqual(TEN);
  });
  it('falls back to ten when there is no repository to diff', () => {
    expect(pick('pull_request', { kind: 'none' })).toEqual(TEN);
  });
  // The test plan (DOR-3518, ledger 261031-164008) widens a narrow diff.
  const narrow: Repo = { kind: 'merge', files: ['apps/client/src/a.ts'] };
  it('a narrow change whose plan runs every suite gets ten', () => {
    expect(pick('pull_request', narrow, { scope: 'full' })).toEqual(TEN);
  });
  it('a narrow change with no plan at all gets ten', () => {
    expect(pick('pull_request', narrow, { scope: '' })).toEqual(TEN);
  });
  it.each(['apps/server ', 'apps/client packages/shared '])(
    'a narrow change whose plan reaches %s gets ten',
    (dirs) => {
      expect(pick('pull_request', narrow, { scope: 'selected', dirs })).toEqual(TEN);
    }
  );
  it('a narrow change whose plan stays narrow keeps two', () => {
    expect(
      pick('pull_request', narrow, { scope: 'selected', dirs: 'apps/client packages/shared-ui ' })
    ).toEqual([1, 2]);
  });
});

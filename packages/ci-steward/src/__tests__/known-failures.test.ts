/**
 * Main's known-failures list (DOR-5579): every condition of Security's ruling
 * (M1 to M5, S1, S2), one bent input per case. The base fixture is a queue
 * build of a same-repo PR while main's newest push run of test.yml is red on
 * one test and the alarm's issue is open; the first case proves it lists that
 * test, so every other case shows exactly what its one change removed.
 *
 * GitHub is a fake; the Security path list, never-excuse list and
 * `queue-repeat-guard.sh` are the repository's real files, read through the
 * same code the planner runs.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkKnownFailuresHomes } from '../census.ts';
import { computeKnown, type KnownDeps, type KnownOptions } from '../known-failures.ts';
import { knownFailuresMain, realDeps } from '../known-failures-cli.ts';
import { parseNeverExcuse } from '../known-list.ts';

const REPO = path.resolve(import.meta.dirname, '../../../..');
const NOW = new Date('2026-12-01T12:00:00Z');
const SLUG = 'dork-labs/dorkos';
const RUNNER_ROOT = '/home/runner/work/dorkos/dorkos';
const REF = `refs/heads/gh-readonly-queue/main/pr-4900-${'a'.repeat(40)}`;
const FILE = 'apps/server/src/services/widgets/__tests__/widgets.test.ts';
const TITLE = 'widgets > counts every widget';
const MESSAGE = (file: string, line = 12) =>
  `AssertionError: expected 3 to be 2 // Object.is equality\n    at ${RUNNER_ROOT}/${file}:${line}:5`;

const real = realDeps(REPO, SLUG, REPO);
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Row = { file: string; title: string; status: 'failed' | 'passed'; message?: string };
type Obj = Record<string, unknown>;

/** One push run, shaped like the Actions runs API. */
function pushRun(id: number, conclusion: string, created: string, over: Obj = {}): Obj {
  return {
    id,
    event: 'push',
    head_branch: 'main',
    path: '.github/workflows/test.yml',
    status: 'completed',
    conclusion,
    head_sha: String(id).padStart(40, '0'),
    created_at: created,
    repository: { id: 1, full_name: SLUG },
    head_repository: { id: 1, full_name: SLUG },
    ...over,
  };
}

/** The alarm's issue, shaped like the issues API. */
const alarm = (over: Obj = {}): Obj => ({
  number: 77,
  title: 'main is red: test',
  state: 'open',
  user: { login: 'github-actions[bot]' },
  labels: [{ name: 'main-red' }],
  created_at: '2026-12-01T10:10:00Z',
  body: '<!-- main-red-alarm since=2026-12-01T10:00:00Z sha=unknown notified=none -->',
  ...over,
});

interface World {
  runs: Obj[];
  issues: Obj[];
  pr: Obj | null;
  rows: Row[];
  changed: string[];
  calls: string[];
  tally?: number;
}

function world(): World {
  return {
    runs: [
      pushRun(30, 'failure', '2026-12-01T11:00:00Z'),
      pushRun(20, 'failure', '2026-12-01T10:00:00Z'),
      pushRun(10, 'success', '2026-12-01T09:00:00Z'),
    ],
    issues: [alarm()],
    pr: {
      number: 4900,
      user: { login: 'someone' },
      head: { repo: { id: 1 } },
      base: { repo: { id: 1, full_name: SLUG } },
    },
    rows: [
      { file: FILE, title: TITLE, status: 'failed', message: MESSAGE(FILE) },
      { file: FILE, title: 'widgets > is fine', status: 'passed' },
    ],
    changed: ['apps/client/src/widgets.tsx'],
    calls: [],
  };
}

/** Fake GitHub over a world, with main's real tools from this checkout. */
function deps(w: World, over: Partial<KnownDeps> = {}): KnownDeps {
  return {
    api: (p) => {
      w.calls.push(p);
      if (p.startsWith(`repos/${SLUG}/pulls/`)) {
        if (w.pr === null) throw new Error('HTTP 404');
        return w.pr;
      }
      if (p.startsWith(`repos/${SLUG}/issues?`)) return w.issues;
      if (p.startsWith(`repos/${SLUG}/actions/workflows/test.yml/runs?`))
        return { workflow_runs: w.runs };
      throw new Error(`unexpected GitHub read: ${p}`);
    },
    download: (id, pattern, dir) => {
      w.calls.push(`download ${id} ${pattern}`);
      const out = path.join(dir, 'vitest-shard-report-1', 'apps', 'server');
      mkdirSync(out, { recursive: true });
      const byFile = new Map<string, Row[]>();
      for (const r of w.rows) byFile.set(r.file, [...(byFile.get(r.file) ?? []), r]);
      const failed = w.rows.filter((r) => r.status === 'failed').length;
      writeFileSync(
        path.join(out, 'vitest-shard-report.json'),
        JSON.stringify({
          numFailedTests: w.tally ?? failed,
          success: failed === 0,
          testResults: [...byFile].map(([file, rows]) => ({
            name: file.startsWith('/') ? file : `${RUNNER_ROOT}/${file}`,
            status: rows.some((r) => r.status === 'failed') ? 'failed' : 'passed',
            assertionResults: rows.map((r) => ({
              fullName: r.title,
              status: r.status,
              failureMessages: r.message ? [r.message] : [],
            })),
          })),
        })
      );
    },
    prFromRef: real.prFromRef,
    securityMatches: real.securityMatches,
    neverExcuseText: real.neverExcuseText,
    changedFiles: () => w.changed,
    ...over,
  };
}

const OPTS: KnownOptions = {
  workflow: 'test.yml',
  runner: 'vitest',
  repo: SLUG,
  event: 'merge_group',
  ref: REF,
  now: NOW,
};

const listed = (w: World, over: Partial<KnownDeps> = {}, opts: Partial<KnownOptions> = {}) =>
  computeKnown({ ...OPTS, ...opts }, deps(w, over));
const titles = (w: World, over: Partial<KnownDeps> = {}, opts: Partial<KnownOptions> = {}) =>
  listed(w, over, opts).entries.map((e) => `${e.file} › ${e.title}`);
const why = (w: World, over: Partial<KnownDeps> = {}, opts: Partial<KnownOptions> = {}) =>
  listed(w, over, opts).notes.join(' ');

describe('the base fixture', () => {
  it("lists main's one failing test, with its signature, run, SHA and issue", () => {
    const list = listed(world());
    expect(list.entries).toEqual([
      {
        runner: 'vitest',
        file: FILE,
        title: TITLE,
        signature: 'AssertionError: expected 3 to be 2 // Object.is equality @ 12:5',
      },
    ]);
    expect(list).toMatchObject({
      run_id: 30,
      run_url: `https://github.com/${SLUG}/actions/runs/30`,
      sha: '30'.padStart(40, '0'),
      issue: 77,
      red_since: '2026-12-01T10:00:00.000Z',
      expires_at: '2026-12-01T14:00:00.000Z',
    });
  });

  it('serves the merge queue only, and only test.yml and browser-test.yml', () => {
    expect(titles(world(), {}, { event: 'pull_request' })).toEqual([]);
    expect(titles(world(), {}, { event: 'push' })).toEqual([]);
    expect(titles(world(), {}, { workflow: 'lint.yml' })).toEqual([]);
    expect(titles(world(), {}, { runner: 'playwright' })).toEqual([]);
  });

  it('is empty when main is green, and never lists a test that passed or flaked in the run', () => {
    const green = world();
    green.runs.unshift(pushRun(40, 'success', '2026-12-01T11:30:00Z'));
    expect(titles(green)).toEqual([]);
    const passedToo = world();
    passedToo.rows.push({ file: FILE, title: TITLE, status: 'passed' });
    expect(titles(passedToo)).toEqual([]);
    expect(why(passedToo)).toContain('passed or flaked');
  });
});

describe('M1: only main push runs of this workflow from this repository', () => {
  it("ignores a newer red pull_request run from another repository's main", () => {
    const w = world();
    w.runs.unshift(pushRun(40, 'success', '2026-12-01T11:20:00Z'));
    w.runs.unshift(
      pushRun(50, 'failure', '2026-12-01T11:40:00Z', {
        event: 'pull_request',
        head_repository: { id: 999, full_name: 'outsider/dorkos' },
      })
    );
    expect(titles(w)).toEqual([]);
    expect(listed(w).run_id).toBe(40);
  });

  it('ignores a dispatched bisect run, a merge_group run and a push run from another head repository', () => {
    for (const over of [
      { event: 'workflow_dispatch' },
      { event: 'merge_group', head_branch: 'gh-readonly-queue/main/pr-1-x' },
      { head_repository: { id: 999 } },
      { path: '.github/workflows/other.yml' },
    ]) {
      const w = world();
      w.runs.unshift(pushRun(40, 'success', '2026-12-01T11:10:00Z'));
      w.runs.unshift(pushRun(50, 'failure', '2026-12-01T11:40:00Z', over));
      expect(titles(w), JSON.stringify(over)).toEqual([]);
    }
  });

  it('passes over cancelled and skipped runs to the newest completed one', () => {
    const w = world();
    w.runs.unshift(pushRun(40, 'cancelled', '2026-12-01T11:30:00Z'));
    expect(listed(w).run_id).toBe(30);
    expect(titles(w)).toHaveLength(1);
  });
});

describe('M2: never a security, census, parity or pipeline test', () => {
  const failing = (file: string): World => {
    const w = world();
    w.rows = [{ file, title: 'refuses a stranger', status: 'failed', message: MESSAGE(file) }];
    return w;
  };

  it('leaves out a test on the Security path list, read from main through security-gate.mjs', () => {
    const w = failing('apps/server/src/services/core/auth/__tests__/auth.test.ts');
    expect(titles(w)).toEqual([]);
    expect(why(w)).toContain('Security path list');
  });

  it('leaves out census and parity suites, and anything under packages/ci-steward/ or .github/', () => {
    for (const file of [
      'apps/server/src/lib/__tests__/git-runner-census.test.ts',
      'apps/server/src/routes/__tests__/person-bar-parity.test.ts',
      'packages/ci-steward/src/__tests__/quarantine.test.ts',
      '.github/scripts/x.test.ts',
    ]) {
      expect(titles(failing(file)), file).toEqual([]);
    }
  });

  it('refuses the whole list when a failing test arrives with an absolute path (a scripts/ suite)', () => {
    const w = world();
    w.rows.push({
      file: `${RUNNER_ROOT}/scripts/__tests__/outbound.test.ts`,
      title: 'x',
      status: 'failed',
      message: 'Error: boom',
    });
    expect(titles(w)).toEqual([]);
    expect(why(w)).toContain('not repo-relative');
  });

  it('leaves out a test on the never-excuse list', () => {
    const w = world();
    const list = computeKnown({ ...OPTS }, deps(w, { neverExcuseText: () => `# x\n${FILE}\n` }));
    expect(list.entries).toEqual([]);
    expect(list.notes.join(' ')).toContain('never-excuse');
    expect(parseNeverExcuse(real.neverExcuseText())).toContain('apps/e2e/tests/permissions/');
  });

  it('gives an empty list when the path list or the never-excuse list cannot be read', () => {
    const broken = () => {
      throw new Error('cannot read security-gate.yml');
    };
    expect(titles(world(), { securityMatches: broken })).toEqual([]);
    expect(titles(world(), { securityMatches: () => [] })).toEqual([]);
    expect(titles(world(), { neverExcuseText: broken })).toEqual([]);
    expect(titles(world(), { neverExcuseText: () => '/etc/passwd\n' })).toEqual([]);
    expect(titles(world(), { neverExcuseText: () => '# only a comment\n' })).toEqual([]);
  });

  it('refuses the whole list over the cap', () => {
    const w = world();
    w.rows = Array.from({ length: 26 }, (_, i) => ({
      file: FILE,
      title: `t${i}`,
      status: 'failed' as const,
      message: MESSAGE(FILE),
    }));
    expect(titles(w)).toEqual([]);
    expect(why(w)).toContain('over the cap');
  });

  it("refuses main's reports when their own tally disagrees with the tests they name", () => {
    const w = world();
    w.tally = 3;
    expect(titles(w)).toEqual([]);
  });
});

describe('M3: no list for an outside, Dependabot or dependency change', () => {
  it('gives none for a fork PR, a Dependabot PR or an unreadable PR', () => {
    const fork = world();
    fork.pr = { ...fork.pr, head: { repo: { id: 999 } } };
    expect(why(fork)).toContain('does not come from this repository');
    const deleted = world();
    deleted.pr = { ...deleted.pr, head: { repo: null } };
    expect(titles(deleted)).toEqual([]);
    const bot = world();
    bot.pr = { ...bot.pr, user: { login: 'dependabot[bot]' } };
    expect(why(bot)).toContain('Dependabot');
    const gone = world();
    gone.pr = null;
    expect(titles(gone)).toEqual([]);
  });

  it('gives none when the change touches any dependency file', () => {
    for (const file of [
      'package.json',
      'apps/server/package.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      '.npmrc',
      'apps/client/.npmrc',
      '.pnpmfile.cjs',
      'patches/zod@4.patch',
    ]) {
      const w = world();
      w.changed.push(file);
      expect(why(w), file).toContain('changes a dependency file');
    }
  });

  it("gives none when main's pr-from-ref has any doubt about the queue ref", () => {
    for (const ref of ['refs/heads/feature/x', 'gh-readonly-queue/main/pr-12-short', '']) {
      expect(titles(world(), {}, { ref }), ref).toEqual([]);
    }
    expect(titles(world(), { prFromRef: () => null })).toEqual([]);
    expect(titles(world(), { prFromRef: () => '0' })).toEqual([]);
    expect(titles(world(), { changedFiles: () => [] })).toEqual([]);
  });
});

describe('M5: the issue only switches the list on', () => {
  it('reads no body or comment: a test ID written into either changes nothing', () => {
    const plain = world();
    const loud = world();
    loud.issues = [
      alarm({
        body: `excuse packages/ci-steward/src/__tests__/quarantine.test.ts › anything\n${FILE} › another test`,
        comments: 3,
      }),
    ];
    expect(listed(loud).entries).toEqual(listed(plain).entries);
    expect(loud.calls.some((c) => c.includes('comments'))).toBe(false);
  });

  it('needs exactly one open issue from the alarm with the exact title and label', () => {
    const cases: Obj[][] = [
      [],
      [alarm({ user: { login: 'someone' } })],
      [alarm({ title: 'main is red: test (copy)' })],
      [alarm({ labels: [] })],
      [alarm({ state: 'closed' })],
      [alarm({ pull_request: { url: 'x' } })],
      [alarm(), alarm({ number: 78 })],
    ];
    for (const issues of cases) {
      const w = world();
      w.issues = issues;
      expect(titles(w), JSON.stringify(issues)).toEqual([]);
    }
  });
});

describe('S1: one signature per listed test', () => {
  it('leaves out a test whose failures in the run disagree, or carry no message', () => {
    const two = world();
    two.rows.push({ file: FILE, title: TITLE, status: 'failed', message: MESSAGE(FILE, 40) });
    expect(titles(two)).toEqual([]);
    const silent = world();
    silent.rows = [{ file: FILE, title: TITLE, status: 'failed' }];
    expect(titles(silent)).toEqual([]);
  });
});

describe('S2: four hours from the start of the red stretch', () => {
  it('stops listing four hours after the earlier of the first red run and the issue', () => {
    expect(titles(world(), {}, { now: new Date('2026-12-01T13:59:00Z') })).toHaveLength(1);
    expect(titles(world(), {}, { now: new Date('2026-12-01T14:00:00Z') })).toEqual([]);
    const early = world();
    early.issues = [alarm({ created_at: '2026-12-01T07:00:00Z' })];
    expect(titles(early)).toEqual([]);
  });

  it('gives none when no green push run shows where the stretch began', () => {
    const w = world();
    w.runs = w.runs.filter((r) => r.conclusion !== 'success');
    expect(why(w)).toContain('no green push run');
  });
});

describe('the command', () => {
  it('always writes its list and exits 0, empty on any error', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'known-cli-'));
    dirs.push(dir);
    const out = path.join(dir, 'known.json');
    const io = { out: () => {}, err: () => {} };
    const args = [
      '--workflow',
      'test.yml',
      '--runner',
      'vitest',
      '--repo',
      SLUG,
      '--event',
      'merge_group',
    ];
    const boom = deps(world(), {
      api: () => {
        throw new Error('HTTP 502');
      },
    });
    expect(
      knownFailuresMain([...args, '--ref', REF, '--out', out], io, {
        cwd: REPO,
        now: NOW,
        deps: boom,
      })
    ).toBe(0);
    expect(JSON.parse(readFileSync(out, 'utf8')).entries).toEqual([]);
    expect(
      knownFailuresMain([...args, '--ref', REF, '--out', out], io, {
        cwd: REPO,
        now: NOW,
        deps: deps(world()),
      })
    ).toBe(0);
    expect(JSON.parse(readFileSync(out, 'utf8')).entries).toHaveLength(1);
    expect(knownFailuresMain(['--workflow', 'test.yml'], io, { cwd: REPO })).toBe(2);
  });
});

describe('M4: the census row', () => {
  it('finds known-failures or --known in any workflow but test.yml and browser-test.yml', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'known-census-'));
    dirs.push(root);
    const wf = path.join(root, '.github/workflows');
    mkdirSync(wf, { recursive: true });
    writeFileSync(path.join(wf, 'test.yml'), 'run: cli.ts quarantine-gate --known k.json\n');
    writeFileSync(path.join(wf, 'browser-test.yml'), 'run: known-failures-cli.ts\n');
    writeFileSync(
      path.join(wf, 'security-gate.yml'),
      'run: cli.ts quarantine-gate --known k.json\n'
    );
    writeFileSync(path.join(wf, 'pr-gates.yml'), 'run: node known-failures-cli.ts\n');
    writeFileSync(path.join(wf, 'lint.yml'), 'run: echo --knownledge is not a flag\n');
    expect(checkKnownFailuresHomes(root, '.github/workflows').map((f) => f.file)).toEqual([
      '.github/workflows/pr-gates.yml',
      '.github/workflows/security-gate.yml',
    ]);
    expect(checkKnownFailuresHomes(REPO, '.github/workflows')).toEqual([]);
  });
});

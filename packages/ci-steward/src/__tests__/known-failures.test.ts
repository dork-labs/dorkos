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
import { checkKnownFailuresHomes, runCensus } from '../census.ts';
import { computeKnown, type KnownDeps, type KnownOptions } from '../known-failures.ts';
import { knownFailuresMain, realDeps } from '../known-failures-cli.ts';
import { parseNeverExcuse } from '../known-list.ts';
import { baseSpec, NOW as SPEC_NOW, writeRepo } from './fixture.ts';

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
    run_attempt: 1,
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

type World = ReturnType<typeof world>;
function world() {
  return {
    runs: [
      pushRun(30, 'failure', '2026-12-01T11:00:00Z'),
      pushRun(20, 'failure', '2026-12-01T10:00:00Z'),
      pushRun(10, 'success', '2026-12-01T09:00:00Z'),
    ],
    issues: [alarm()],
    tally: undefined as number | undefined,
    pr: {
      number: 4900,
      user: { login: 'someone' },
      head: { repo: { id: 1 } },
      base: { repo: { id: 1, full_name: SLUG } },
    } as Obj | null,
    rows: [
      { file: FILE, title: TITLE, status: 'failed', message: MESSAGE(FILE) },
      { file: FILE, title: 'widgets > is fine', status: 'passed' },
    ] as Row[],
    changed: ['apps/client/src/widgets.tsx'],
    jobs: [{ name: 'test-shard-count' }, { name: 'test-shard (1/1)' }] as Obj[],
    reports: ['1'],
    jobsTotal: undefined as number | undefined,
    // What `gh api` throws when the rules can't be read.
    rulesError: 'gh: Forbidden (HTTP 403)',
    // main's active branch rules, shaped like GET repos/{repo}/rules/branches/main.
    rules: [
      {
        type: 'merge_queue',
        parameters: { grouping_strategy: 'ALLGREEN', merge_method: 'SQUASH' },
      },
      { type: 'required_status_checks', parameters: { required_status_checks: [] } },
    ] as unknown,
    calls: [] as string[],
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
      if (p.startsWith(`repos/${SLUG}/rules/branches/main?`)) {
        if (w.rules === null) throw new Error(w.rulesError);
        return w.rules;
      }
      if (p.startsWith(`repos/${SLUG}/actions/workflows/test.yml/runs?`))
        return { workflow_runs: w.runs };
      if (/^repos\/[^/]+\/[^/]+\/actions\/runs\/[0-9]+\/jobs\?/.test(p))
        return { total_count: w.jobsTotal ?? w.jobs.length, jobs: w.jobs };
      throw new Error(`unexpected GitHub read: ${p}`);
    },
    download: (_id, _pattern, dir) => {
      for (const r of w.reports.slice(1)) mkdirSync(path.join(dir, `vitest-shard-report-${r}`));
      const out = path.join(dir, `vitest-shard-report-${w.reports[0]}`, 'apps', 'server');
      mkdirSync(out, { recursive: true });
      const byFile = new Map<string, Row[]>();
      for (const r of w.rows) byFile.set(r.file, [...(byFile.get(r.file) ?? []), r]);
      writeFileSync(
        path.join(out, 'vitest-shard-report.json'),
        JSON.stringify({
          numFailedTests: w.tally ?? w.rows.filter((r) => r.status === 'failed').length,
          testResults: [...byFile].map(([file, rows]) => ({
            name: file.startsWith('/') ? file : `${RUNNER_ROOT}/${file}`,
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

type Bend = (w: World) => { over?: Partial<KnownDeps>; opts?: Partial<KnownOptions> } | void;
const o =
  (opts: Partial<KnownOptions>): Bend =>
  () => ({ opts });
const d =
  (over: Partial<KnownDeps>): Bend =>
  () => ({ over });
const failing =
  (file: string, title = 'x', message = MESSAGE(file)) =>
  (w: World) => {
    w.rows = [{ file, title, status: 'failed', message }];
  };
const newer = (over: Obj) => (w: World) => {
  w.runs.unshift(pushRun(40, 'success', '2026-12-01T11:10:00Z'));
  w.runs.unshift(pushRun(50, 'failure', '2026-12-01T11:40:00Z', over));
};
const pr = (over: Obj | null) => (w: World) => void (w.pr = over && { ...w.pr, ...over });
const issues =
  (...list: Obj[]) =>
  (w: World) =>
    void (w.issues = list);
const shards = (...ids: string[]) => ids.map((i) => ({ name: `test-shard (${i})` }));
const reported =
  (reports: string[], ...ids: string[]) =>
  (w: World) =>
    void Object.assign(w, { reports, jobs: shards(...ids) });
// Off the Security path list (checked below), so only the name refuses them.
const CENSUS = 'apps/server/src/lib/__tests__/git-runner-census.test.ts';
const PARITY = 'apps/server/src/services/widgets/__tests__/widgets-parity.test.ts';
const broken = () => {
  throw new Error('cannot read it');
};
const grouping = (strategy: unknown) => (w: World) =>
  void (w.rules = [{ type: 'merge_queue', parameters: { grouping_strategy: strategy } }]);
const attempt = (value: unknown) => (w: World) => void (w.runs[0]!.run_attempt = value);

describe('the base fixture', () => {
  it('S4: lists with every shard and extra report present, and a skipped extra job', () => {
    const w = world();
    w.jobs = [...shards('2/2', '1/2'), { name: 'test-binary', conclusion: 'success' }];
    w.jobs.push({ name: 'codex-sandbox', conclusion: 'skipped' });
    w.reports = ['1', '2', 'binary'];
    expect(listed(w).entries).toHaveLength(1);
    expect(real.securityMatches([CENSUS, PARITY, FILE])).toEqual([false, false, false]);
  });

  it("reads the queue grouping from main's branch rules: ALLGREEN on attempt 1 lists", () => {
    const w = world();
    expect(listed(w).entries).toHaveLength(1);
    expect(w.calls).toContain(`repos/${SLUG}/rules/branches/main?per_page=100`);
  });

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

  it('passes over cancelled runs, and still lists until four hours after the stretch began (S2)', () => {
    const w = world();
    w.runs.unshift(pushRun(40, 'cancelled', '2026-12-01T11:30:00Z'));
    expect(listed(w).run_id).toBe(30);
    expect(listed(w, {}, { now: new Date('2026-12-01T13:59:00Z') }).entries).toHaveLength(1);
  });
});

// Each row bends one input of the base fixture, and every one must empty the list.
const DEPENDENCY_FILES = ['package.json', 'apps/server/package.json', 'pnpm-lock.yaml'];
DEPENDENCY_FILES.push('pnpm-workspace.yaml', '.npmrc', 'apps/client/.npmrc', '.pnpmfile.cjs');
DEPENDENCY_FILES.push('patches/zod@4.patch');
const EMPTY: Array<[string, Bend]> = [
  ['a pull_request build', o({ event: 'pull_request' })],
  ['a push build', o({ event: 'push' })],
  ['another workflow', o({ workflow: 'lint.yml' })],
  ['the wrong runner', o({ runner: 'playwright' })],
  ['main green', (w) => void w.runs.unshift(pushRun(40, 'success', '2026-12-01T11:30:00Z'))],
  ['a test that also passed', (w) => void w.rows.push({ ...w.rows[0]!, status: 'passed' })],
  [
    'M1: a newer red fork pull_request run',
    newer({ event: 'pull_request', head_repository: { id: 9 } }),
  ],
  ['M1: a dispatched bisect run', newer({ event: 'workflow_dispatch' })],
  ['M1: a merge_group run', newer({ event: 'merge_group', head_branch: 'gh-readonly-queue/x' })],
  ['M1: a push run from another head repository', newer({ head_repository: { id: 999 } })],
  ['M1: another workflow file', newer({ path: '.github/workflows/other.yml' })],
  ['M1: a push run on another branch of this repo', newer({ head_branch: 'feature/x' })],
  ['M2: a Security-path test', failing('apps/server/src/services/core/auth/__tests__/a.test.ts')],
  ['M2: a census suite', failing(CENSUS)],
  ['M2: a parity suite', failing(PARITY)],
  ['M2: a ci-steward test', failing('packages/ci-steward/src/__tests__/quarantine.test.ts')],
  ['M2: a .github test', failing('.github/scripts/x.test.ts')],
  ['M2: an absolute scripts/ path', failing(`${RUNNER_ROOT}/scripts/__tests__/o.test.ts`)],
  ['M2: the never-excuse list', d({ neverExcuseText: () => `# x\n${FILE}\n` })],
  ['M2: an unreadable path list', d({ securityMatches: broken })],
  ['M2: a path list with no answer per file', d({ securityMatches: () => [] })],
  ['M2: an unreadable never-excuse list', d({ neverExcuseText: broken })],
  ['M2: a never-excuse line not repo-relative', d({ neverExcuseText: () => '/etc/x\n' })],
  ['M2: an empty never-excuse list', d({ neverExcuseText: () => '# only\n' })],
  [
    'over the cap',
    (w) =>
      void w.rows.push(
        ...Array.from({ length: 26 }, (_, i) => ({ ...w.rows[0]!, title: `t${i}` }))
      ),
  ],
  ["main's reports disagreeing with themselves", (w) => void (w.tally = 3)],
  ['M3: a fork PR', pr({ head: { repo: { id: 999 } } })],
  ['M3: a PR whose head repository is gone', pr({ head: { repo: null } })],
  ['M3: a Dependabot PR', pr({ user: { login: 'dependabot[bot]' } })],
  ['M3: an unreadable PR', pr(null)],
  ...DEPENDENCY_FILES.map((f): [string, Bend] => [
    `M3: a change to ${f}`,
    (w) => void w.changed.push(f),
  ]),
  ['M3: a ref that is not a queue ref', o({ ref: 'refs/heads/feature/x' })],
  ['M3: a queue ref with a short sha', o({ ref: 'gh-readonly-queue/main/pr-12-short' })],
  ['M3: no ref', o({ ref: '' })],
  ['M3: pr-from-ref naming PR 0', d({ prFromRef: () => '0' })],
  ['M3: a change listing no file', d({ changedFiles: () => [] })],
  ['M5: no open issue', issues()],
  ['M5: an issue by someone else', issues(alarm({ user: { login: 'someone' } }))],
  ['M5: a near-miss title', issues(alarm({ title: 'main is red: test (copy)' }))],
  ['M5: no main-red label', issues(alarm({ labels: [] }))],
  ['M5: a closed issue', issues(alarm({ state: 'closed' }))],
  ['M5: a pull request', issues(alarm({ pull_request: { url: 'x' } }))],
  ['M5: two open issues', issues(alarm(), alarm({ number: 78 }))],
  [
    'S1: failures disagreeing on a signature',
    (w) => void w.rows.push({ ...w.rows[0]!, message: MESSAGE(FILE, 40) }),
  ],
  ['S1: a failure with no message', failing(FILE, TITLE, '')],
  // Each S4 row bends jobs and reports so that only its own check can refuse.
  ['S4: a shard with no report', (w) => void (w.jobs = shards('1/2', '2/2'))],
  ['S4: shard jobs disagreeing on the count', reported(['1', '2'], '1/2', '2/3')],
  ['S4: a shard job missing', reported(['2'], '2/2')],
  ['S4: test-binary ran with no report', (w) => void w.jobs.push({ name: 'test-binary' })],
  ['S4: a report no job made', (w) => void w.reports.push('7')],
  ['S4: jobs past one page', (w) => void (w.jobsTotal = 101)],
  ['the queue grouping HEADGREEN', grouping('HEADGREEN')],
  ['the queue grouping unreadable (HTTP 403)', (w) => void (w.rules = null)],
  ['the queue grouping missing', grouping(undefined)],
  ['no merge_queue rule on main', (w) => void (w.rules = [])],
  [
    'two merge_queue rules on main',
    (w) => void (w.rules = [...(w.rules as Obj[]), ...(w.rules as Obj[])]),
  ],
  ['branch rules that are not a list', (w) => void (w.rules = { message: 'Not Found' })],
  ['a re-run source: run_attempt 2', attempt(2)],
  ['a source with no run_attempt', attempt(undefined)],
  ['S2: four hours after the first red run', o({ now: new Date('2026-12-01T14:00:00Z') })],
  ['S2: four hours after the issue opened', issues(alarm({ created_at: '2026-12-01T07:00:00Z' }))],
  [
    'S2: no green run to date the stretch',
    (w) => void (w.runs = w.runs.filter((r) => r.conclusion !== 'success')),
  ],
];

describe('the list is empty for', () => {
  it.each(EMPTY)('%s', (_name, bend) => {
    const w = world();
    const { over = {}, opts = {} } = bend(w) ?? {};
    expect(listed(w, over, opts).entries).toEqual([]);
  });

  // The refusals Security named, by the reason they print.
  it.each([
    ['Security path list', failing('apps/server/src/services/core/auth/__tests__/a.test.ts')],
    ['not repo-relative', failing(`${RUNNER_ROOT}/scripts/__tests__/o.test.ts`)],
    ['never-excuse', d({ neverExcuseText: () => `${FILE}\n` })],
    ['does not come from this repository', pr({ head: { repo: { id: 999 } } })],
    ['Dependabot', pr({ user: { login: 'dependabot[bot]' } })],
    ['changes a dependency file', (w: World) => void w.changed.push('pnpm-lock.yaml')],
    ['groups by "HEADGREEN", not ALLGREEN', grouping('HEADGREEN')],
    ["main's branch rules could not be read (HTTP 403)", (w: World) => void (w.rules = null)],
    [
      "main's branch rules could not be read (no HTTP status)",
      (w: World) => void ((w.rules = null), (w.rulesError = 'connect ECONNRESET')),
    ],
    ['is attempt 2, not its first', attempt(2)],
  ] as Array<[string, Bend]>)('says why: %s', (note, bend) => {
    const w = world();
    const { over = {}, opts = {} } = bend(w) ?? {};
    expect(listed(w, over, opts).notes.join(' ')).toContain(note);
  });
});

describe('M5: the issue only switches the list on', () => {
  it('reads no body or comment: a test ID written into either changes nothing', () => {
    const loud = world();
    loud.issues = [alarm({ body: `excuse ${FILE} › another test`, comments: 3 })];
    expect(listed(loud).entries).toEqual(listed(world()).entries);
    expect(loud.calls.some((c) => c.includes('comments'))).toBe(false);
    expect(parseNeverExcuse(real.neverExcuseText())).toContain('apps/e2e/tests/permissions/');
  });
});

describe('the command', () => {
  it('always writes its list and exits 0, empty on any error', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'known-cli-'));
    dirs.push(dir);
    const out = path.join(dir, 'known.json');
    const io = { out: () => {}, err: () => {} };
    const args = ['--workflow', 'test.yml', '--runner', 'vitest', '--repo', SLUG];
    const run = (d: KnownDeps) =>
      knownFailuresMain([...args, '--event', 'merge_group', '--ref', REF, '--out', out], io, {
        cwd: REPO,
        now: NOW,
        deps: d,
      });
    expect(run(deps(world(), { api: broken }))).toBe(0);
    expect(JSON.parse(readFileSync(out, 'utf8')).entries).toEqual([]);
    expect(run(deps(world()))).toBe(0);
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
    for (const [file, text] of [
      ['test.yml', 'quarantine-gate --known k.json'],
      ['browser-test.yml', 'known-failures-cli.ts'],
      ['security-gate.yml', 'quarantine-gate --known k.json'],
      ['pr-gates.yml', 'node known-failures-cli.ts'],
      ['lint.yml', 'echo --knownledge is not a flag'],
    ])
      writeFileSync(path.join(wf, file), `run: ${text}\n`);
    expect(checkKnownFailuresHomes(root, '.github/workflows').map((f) => f.file)).toEqual([
      '.github/workflows/pr-gates.yml',
      '.github/workflows/security-gate.yml',
    ]);
    expect(checkKnownFailuresHomes(REPO, '.github/workflows')).toEqual([]);
  });

  it('runCensus flags a script under scripts/ or .github/scripts/, with or without an extension', () => {
    const spec = baseSpec();
    spec.extraFiles['scripts/ok.sh'] = 'quarantine-gate --lane x\n';
    spec.extraFiles['scripts/release/gate.sh'] =
      'args+=(--known "$f"); quarantine-gate "${args[@]}"\n';
    spec.extraFiles['scripts/release/gate'] = '#!/bin/sh\nquarantine-gate --known k.json\n';
    spec.extraFiles['.github/scripts/gate.mjs'] = "run(['--known', file]);\n";
    spec.extraFiles['.github/scripts/gate'] = 'node known-failures-cli.ts\n';
    spec.extraFiles['.github/scripts/ok.mjs'] = "run(['--lane', 'x']);\n";
    const root = writeRepo(spec);
    dirs.push(root);
    const found = runCensus({ root, now: SPEC_NOW }).findings;
    expect(found.map((f) => `${f.code} ${f.file}`)).toEqual([
      'known/elsewhere .github/scripts/gate',
      'known/elsewhere .github/scripts/gate.mjs',
      'known/elsewhere scripts/release/gate',
      'known/elsewhere scripts/release/gate.sh',
    ]);
  });
});

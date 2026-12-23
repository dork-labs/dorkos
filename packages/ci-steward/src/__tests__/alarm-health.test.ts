/**
 * `alarm-health` (DOR-5647): every alarm that is off, pending approval or
 * stale, with its age, and never an all-clear it cannot back.
 *
 * The fixture repo has five scheduled workflows and seven DorkOS schedules
 * (fixtures/alarm-health-schedules.json is their tasks_list export), judged
 * on Monday 2026-12-21 at 09:00 UTC, after a weekend.
 */
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml, stringify } from 'yaml';
import { alarmInventory, humanAge, safeName } from '../alarm-health.ts';
import { main } from '../cli.ts';
import { nextFire, parseCron } from '../cron.ts';
import { replayGh, type Recording } from '../gh.ts';
import { loadHandFiles } from '../load.ts';
import { loadWorkflows } from '../workflows.ts';
import { baseSpec, REPO, writeRepo } from './fixture.ts';

const SCHEDULES = path.join(import.meta.dirname, 'fixtures', 'alarm-health-schedules.json');
const MONDAY = '2026-12-21T09:00:00Z';
const LIST = 'repos/o/r/actions/workflows?per_page=100&page=1';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const scheduled = (cron: string) => ({
  name: 'scheduled',
  on: { schedule: [{ cron }], workflow_dispatch: {} },
  jobs: { run: { 'runs-on': 'ubuntu-latest', 'timeout-minutes': 5, steps: [{ run: 'true' }] } },
});

/** file -> [cron, GitHub state, created_at, newest schedule run's created_at or null]. */
type Wf = [string, string, string, string | null];
const ALL_WORKFLOWS: Record<string, Wf> = {
  'nightly.yml': ['0 3 * * *', 'active', '2026-01-01T00:00:00Z', '2026-12-21T03:40:00Z'],
  'weekday.yml': ['30 12 * * 1-5', 'active', '2026-01-01T00:00:00Z', '2026-12-18T12:45:00Z'],
  'paused.yml': ['0 4 * * *', 'disabled_manually', '2026-01-01T00:00:00Z', null],
  'quiet.yml': ['0 */6 * * *', 'active', '2026-01-01T00:00:00Z', '2026-12-20T06:10:00Z'],
  'never.yml': ['0 5 * * *', 'active', '2026-12-10T00:00:00Z', null],
};
const ALL_DORKOS = ['digest', 'hourly', 'waiting', 'nightly-job', 'fresh', 'old-never', 'gone'];

function repo(workflows: Record<string, Wf>, dorkos: string[]): { root: string; rec: Recording } {
  const spec = baseSpec();
  spec.workflows = {
    'push.yml': {
      on: { push: { branches: ['main'] } },
      jobs: { a: { 'runs-on': 'ubuntu-latest', 'timeout-minutes': 5, steps: [{ run: 'true' }] } },
    },
  };
  const rest: Record<string, unknown> = {};
  const listed: unknown[] = [];
  let id = 1;
  for (const [file, [cron, state, created, last]] of Object.entries(workflows)) {
    spec.workflows[file] = scheduled(cron);
    listed.push({
      id,
      path: `.github/workflows/${file}`,
      state,
      created_at: created,
      updated_at: state === 'active' ? created : '2026-12-16T09:00:00Z',
    });
    if (state === 'active')
      rest[`repos/o/r/actions/workflows/${id}/runs?event=schedule&per_page=1`] = {
        workflow_runs: last ? [{ created_at: last }] : [],
      };
    id++;
  }
  listed.push({ id: 99, path: '.github/workflows/push.yml', state: 'active' });
  rest[LIST] = { total_count: listed.length, workflows: listed };
  (spec.config.hand_files as Record<string, string>).alarms = 'ci/alarms.yaml';
  spec.extraFiles['ci/alarms.yaml'] = stringify({
    workflow_owners: { 'quiet.yml': 'security-auditor' },
    alarms: dorkos.map((name) => ({
      name,
      where: 'dorkos-schedule',
      owner: 'ci-steward',
      cron: '17 * * * *',
      purpose: `The ${name} fixture alarm.`,
    })),
  });
  const root = writeRepo(spec);
  dirs.push(root);
  return { root, rec: { rest } };
}

function run(root: string, rec: Recording, now: string, extra: string[] = []) {
  let out = '';
  let err = '';
  const code = main(
    ['alarm-health', '--root', root, '--now', now, ...extra],
    { out: (s) => (out += s), err: (s) => (err += s) },
    root,
    { gh: () => replayGh(rec) }
  );
  return { code, lines: out.trimEnd().split('\n'), err };
}

describe('alarm-health', () => {
  it('lists off, pending, stale, never-ran and missing alarms, sorted, with ages', () => {
    const { root, rec } = repo(ALL_WORKFLOWS, ALL_DORKOS);
    const r = run(root, rec, MONDAY, ['--schedules', SCHEDULES]);
    expect(r.lines).toEqual([
      'OFF hourly (ci-steward) for 3d', // enabled: false
      'OFF paused (ci-steward) for 5d', // disabled_manually, from its updated_at
      'PENDING waiting (ci-steward) for 1d 5h',
      'STALE never (ci-steward) last ran 11d 9h ago, expected every 1d', // never ran: from created_at
      'STALE nightly-job (ci-steward) last ran 2d 4h ago, expected every 1d',
      'STALE old-never (ci-steward) last ran 20d 9h ago, expected every 1h', // from createdAt
      'STALE quiet (security-auditor) last ran 1d 2h ago, expected every 6h',
      'MISSING gone (ci-steward): not in the schedules export',
      'alarm-health: 2 off, 1 pending, 4 stale, 1 unknown of 12 alarms',
    ]);
    expect(r.code).toBe(1);
  });

  it('exits 0 and counts every alarm when all are healthy, weekday crons over a weekend included', () => {
    const { root, rec } = repo(
      {
        'nightly.yml': ALL_WORKFLOWS['nightly.yml']!,
        'weekday.yml': ALL_WORKFLOWS['weekday.yml']!,
      },
      ['digest', 'fresh']
    );
    // weekday.yml and digest last ran on Friday: due Monday 12:30, not stale on Monday morning.
    const r = run(root, rec, MONDAY, ['--schedules', SCHEDULES]);
    expect(r).toMatchObject({
      code: 0,
      lines: ['alarm-health: 0 off, 0 pending, 0 stale, 0 unknown of 4 alarms'],
    });
  });

  it('calls a weekday cron stale once its Monday slot is a day overdue', () => {
    const { root, rec } = repo({ 'weekday.yml': ALL_WORKFLOWS['weekday.yml']! }, ['digest']);
    const r = run(root, rec, '2026-12-22T13:00:00Z', ['--schedules', SCHEDULES]);
    expect(r.lines).toEqual([
      'STALE digest (ci-steward) last ran 4d ago, expected every 1d',
      'STALE weekday (ci-steward) last ran 4d ago, expected every 1d',
      'alarm-health: 0 off, 0 pending, 2 stale, 0 unknown of 2 alarms',
    ]);
    expect(r.code).toBe(1);
  });

  it('allows a GitHub sub-hourly cron the 4-9.5 h gaps GitHub really gives it, but not 13 h', () => {
    // release-window-refresh (*/15) ran 4-9.5 h apart on Dec 21-23: lateness, not an off alarm.
    const late: Wf = ['*/15 * * * *', 'active', '2026-01-01T00:00:00Z', '2026-12-21T00:30:00Z'];
    const { root, rec } = repo({ 'refresh.yml': late }, []);
    expect(run(root, rec, MONDAY)).toMatchObject({
      code: 0,
      lines: ['alarm-health: 0 off, 0 pending, 0 stale, 0 unknown of 1 alarms'],
    });
    const r = run(root, rec, '2026-12-21T13:30:00Z');
    expect(r.lines).toEqual([
      'STALE refresh (ci-steward) last ran 13h ago, expected every 15m',
      'alarm-health: 0 off, 0 pending, 1 stale, 0 unknown of 1 alarms',
    ]);
    expect(r.code).toBe(1);
  });

  it('without --schedules says the DorkOS half is unknown and exits 1, never an all-clear', () => {
    const { root, rec } = repo({ 'nightly.yml': ALL_WORKFLOWS['nightly.yml']! }, ['digest']);
    const r = run(root, rec, MONDAY);
    expect(r).toMatchObject({
      code: 1,
      lines: [
        'dorkos schedules: unknown (no export)',
        'alarm-health: 0 off, 0 pending, 0 stale, 1 unknown of 2 alarms',
      ],
    });
  });

  it('counts an export that does not parse as unknown', () => {
    const { root, rec } = repo({}, ['digest']);
    const bad = path.join(root, 'schedules.json');
    writeFileSync(bad, '{"schedules": "nope"}');
    const r = run(root, rec, MONDAY, ['--schedules', bad]);
    expect(r.code).toBe(1);
    expect(r.lines).toEqual([
      'dorkos schedules: unknown (export unreadable)',
      'alarm-health: 0 off, 0 pending, 0 stale, 1 unknown of 1 alarms',
    ]);
  });

  it('counts every workflow as unknown when GitHub cannot be read', () => {
    const { root } = repo(ALL_WORKFLOWS, ['digest']);
    const r = run(root, { rest: { [LIST]: new Error('HTTP 401') } }, MONDAY, [
      '--schedules',
      SCHEDULES,
    ]);
    expect(r.code).toBe(1);
    expect(r.lines).toEqual([
      'github workflows: unknown (unreadable)',
      'alarm-health: 0 off, 0 pending, 0 stale, 5 unknown of 6 alarms',
    ]);
    expect(r.err).toContain('HTTP 401');
  });

  it('counts one workflow as unknown when its runs cannot be read', () => {
    const { root, rec } = repo({ 'nightly.yml': ALL_WORKFLOWS['nightly.yml']! }, []);
    rec.rest['repos/o/r/actions/workflows/1/runs?event=schedule&per_page=1'] = new Error(
      'HTTP 502'
    );
    const r = run(root, rec, MONDAY);
    expect(r.lines).toEqual([
      'UNKNOWN nightly (ci-steward) newest scheduled run unreadable',
      'alarm-health: 0 off, 0 pending, 0 stale, 1 unknown of 1 alarms',
    ]);
    expect(r.code).toBe(1);
  });

  it('prints only names in the safe set', () => {
    expect(safeName('ci-digest (Mac)')).toBe('ci-digest (Mac)');
    expect(safeName('x`rm -rf`')).toBe('<unnamed>');
    expect(safeName('@here ping')).toBe('<unnamed>');
    expect(safeName('a'.repeat(81))).toBe('<unnamed>');
  });

  it('formats ages', () => {
    expect(humanAge(40 * 60_000)).toBe('40m');
    expect(humanAge(5 * 3_600_000 + 59 * 60_000)).toBe('5h');
    expect(humanAge((3 * 24 + 4) * 3_600_000)).toBe('3d 4h');
    expect(humanAge(-1)).toBe('0m');
  });

  it('reads cron steps, ranges and weekday lists', () => {
    const at = (cron: string, after: string) =>
      nextFire([parseCron(cron)!], new Date(after))?.toISOString();
    expect(at('7-59/15 * * * *', '2026-12-21T10:00:00Z')).toBe('2026-12-21T10:07:00.000Z');
    expect(at('30 12 * * 1-5', '2026-12-18T12:45:00Z')).toBe('2026-12-21T12:30:00.000Z');
    expect(at('0 0 1 * *', '2026-12-21T00:00:00Z')).toBe('2027-01-01T00:00:00.000Z');
    expect(at('17,37,57 * * * *', '2026-12-21T10:57:00Z')).toBe('2026-12-21T11:17:00.000Z');
    expect(parseCron('61 * * * *')).toBeNull();
    expect(parseCron('* * *')).toBeNull();
  });
});

describe('alarm-health on the real repo', () => {
  it('has every scheduled workflow in .github/workflows/ in its inventory', () => {
    const files = loadHandFiles(REPO).files!;
    const dir = path.join(REPO, files.config.workflows_dir);
    // Read the YAML independently of workflows.ts, so a parser gap cannot hide one.
    const expected = readdirSync(dir)
      .filter((f) => /\.ya?ml$/.test(f))
      .filter((f) => {
        const on = (parseYaml(readFileSync(path.join(dir, f), 'utf8')) as { on?: unknown }).on;
        const s =
          typeof on === 'object' && on !== null
            ? (on as { schedule?: unknown }).schedule
            : undefined;
        return Array.isArray(s) && s.length > 0;
      })
      .map((f) => f.replace(/\.ya?ml$/, ''))
      .sort();
    expect(expected.length).toBeGreaterThan(10);
    const inventory = alarmInventory(
      loadWorkflows(REPO, files.config.workflows_dir, () => undefined),
      files.alarms
    );
    const github = inventory.filter((a) => a.source === 'github').map((a) => a.name);
    expect(github.sort()).toEqual(expected);
    for (const name of github) expect(safeName(name)).toBe(name);
  });

  it('loads ci/alarms.yaml and lists its DorkOS schedules, retired ones excluded', () => {
    const { files, findings } = loadHandFiles(REPO);
    expect(findings).toEqual([]);
    const names = files!.alarms!.alarms.map((a) => a.name);
    expect(names).toEqual(expect.arrayContaining(['ci-digest', 'gate-start-alarm']));
    expect(names).not.toContain('main-red-alarm');
  });
});

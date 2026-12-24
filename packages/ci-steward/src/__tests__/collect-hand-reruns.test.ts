/**
 * Hand re-runs of PR test runs (`Snapshot.hand_reruns`): attempts above 1 that
 * neither flake-rerun (github-actions[bot]) nor queue-reentry (the merge-tail
 * App) started. Kept apart from collect.test.ts, which is over its line budget.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { collect } from '../collect.ts';
import { readData, snapshotPath, SnapshotSchema } from '../data.ts';
import { replayGh, type Recording } from '../gh.ts';
import { fillHandRerunPrs, handReruns } from '../hand-reruns.ts';
import { loadHandFiles } from '../load.ts';
import { trimRun } from '../series.ts';
import { loadWorkflows } from '../workflows.ts';
import { baseSpec, writeRepo } from './fixture.ts';
import { DAY, RUNS, RUNS_PATH, dayRecording } from './gh-fixture.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = (prefix: string) => {
  const d = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};

function collectDay(rec: Recording) {
  const root = writeRepo(baseSpec());
  dirs.push(root);
  const { files } = loadHandFiles(root);
  const dataDir = temp('ci-steward-data-');
  collect({
    gh: replayGh(rec, 700, () => undefined),
    files: files!,
    workflows: loadWorkflows(root, '.github/workflows', () => undefined),
    dataDir,
    now: new Date('2026-09-19T05:00:00Z'),
    days: [DAY],
    tmpDir: temp('ci-steward-tmp-'),
  });
  return readData(dataDir, snapshotPath(DAY), SnapshotSchema)!;
}

const run = (extra: Record<string, unknown> = {}) =>
  trimRun({
    id: 1,
    path: '.github/workflows/test.yml',
    event: 'pull_request',
    status: 'completed',
    conclusion: 'success',
    created_at: `${DAY}T10:00:00Z`,
    updated_at: `${DAY}T10:10:00Z`,
    run_attempt: 2,
    run_started_at: `${DAY}T11:00:00Z`,
    triggering_actor: { login: 'doriancollier' },
    pull_requests: [{ number: 42 }],
    head_branch: 'feat/x',
    head_sha: 'aaa',
    ...extra,
  });

describe('handReruns', () => {
  it('counts a human re-run of a PR test run, with its PR, run, attempt, actor and day', () => {
    expect(handReruns([run()], DAY)).toEqual([
      { pr: 42, branch: 'feat/x', run_id: 1, attempt: 2, actor: 'doriancollier', day: DAY },
    ]);
    // The day is when the latest attempt started, not when the run was created.
    expect(handReruns([run({ run_started_at: '2026-09-19T01:00:00Z' })], DAY)[0]!.day).toBe(
      '2026-09-19'
    );
  });

  it('skips the pipeline s own re-runs: flake-rerun s github-actions[bot] and the merge-tail App', () => {
    expect(handReruns([run({ triggering_actor: { login: 'github-actions[bot]' } })], DAY)).toEqual(
      []
    );
    expect(
      handReruns([run({ triggering_actor: { login: 'dorkos-merge-tail[bot]' } })], DAY)
    ).toEqual([]);
  });

  it('skips a first attempt, a non-pull_request event, another workflow and an unknown actor', () => {
    expect(handReruns([run({ run_attempt: 1 })], DAY)).toEqual([]);
    expect(handReruns([run({ event: 'merge_group' })], DAY)).toEqual([]);
    expect(handReruns([run({ event: 'push' })], DAY)).toEqual([]);
    expect(handReruns([run({ path: '.github/workflows/lint.yml' })], DAY)).toEqual([]);
    expect(handReruns([run({ triggering_actor: undefined })], DAY)).toEqual([]);
  });

  it('leaves pr null when GitHub no longer links the run to a PR', () => {
    expect(handReruns([run({ pull_requests: [] })], DAY)[0]!.pr).toBeNull();
  });

  it('keeps a plain branch name and drops any other (a fork author picks it)', () => {
    expect(handReruns([run({ head_branch: 'fix/a-b_c.1' })], DAY)[0]!.branch).toBe('fix/a-b_c.1');
    for (const bad of ['has space', 'x'.repeat(101), 'emoji-✓', '', null]) {
      expect(handReruns([run({ head_branch: bad })], DAY)[0]!.branch).toBeNull();
    }
  });
});

describe('fillHandRerunPrs', () => {
  it('names the PR from the head commit s PRs, preferring the one on the run s branch', () => {
    const runs = [run({ pull_requests: [] })];
    const items = handReruns(runs, DAY);
    const gh = replayGh({
      rest: {
        'repos/o/r/commits/aaa/pulls?per_page=10': [
          { number: 9, head: { ref: 'other' } },
          { number: 7, head: { ref: 'feat/x' } },
        ],
      },
    });
    fillHandRerunPrs(gh, 'o/r', items, runs);
    expect(items[0]!.pr).toBe(7);
  });

  it('credits no PR when several share the commit and none is on the run s branch', () => {
    const runs = [run({ pull_requests: [] })];
    const many = handReruns(runs, DAY);
    fillHandRerunPrs(
      replayGh({
        rest: {
          'repos/o/r/commits/aaa/pulls?per_page=10': [
            { number: 9, head: { ref: 'other' } },
            { number: 8, head: { ref: 'another' } },
          ],
        },
      }),
      'o/r',
      many,
      runs
    );
    expect(many[0]!.pr).toBeNull();
    const lone = handReruns(runs, DAY);
    fillHandRerunPrs(
      replayGh({
        rest: {
          'repos/o/r/commits/aaa/pulls?per_page=10': [{ number: 9, head: { ref: 'other' } }],
        },
      }),
      'o/r',
      lone,
      runs
    );
    expect(lone[0]!.pr).toBe(9);
  });

  it('leaves pr null when the read fails or the budget is spent', () => {
    const runs = [run({ pull_requests: [] })];
    const failed = handReruns(runs, DAY);
    fillHandRerunPrs(replayGh({ rest: {} }), 'o/r', failed, runs);
    expect(failed[0]!.pr).toBeNull();
    const spent = handReruns(runs, DAY);
    fillHandRerunPrs(replayGh({ rest: {} }, 0), 'o/r', spent, runs);
    expect(spent[0]!.pr).toBeNull();
  });
});

describe('collect records hand re-runs', () => {
  it('writes an empty list on a day with none, and the re-run on a day with one', () => {
    expect(collectDay(dayRecording()).hand_reruns).toEqual([]);

    const rec = dayRecording();
    const runs = RUNS.map((r) =>
      r.id === 102
        ? {
            ...r,
            run_attempt: 2,
            triggering_actor: { login: 'doriancollier' },
            pull_requests: [{ number: 7 }],
          }
        : r.id === 101
          ? { ...r, run_attempt: 2, triggering_actor: { login: 'github-actions[bot]' } }
          : r
    );
    rec.rest[`${RUNS_PATH}&page=1`] = { total_count: runs.length, workflow_runs: runs };
    expect(collectDay(rec).hand_reruns).toEqual([
      { pr: 7, branch: 'feat/x', run_id: 102, attempt: 2, actor: 'doriancollier', day: DAY },
    ]);
  });

  it('reads a snapshot written before hand re-runs as unrecorded, not as none', () => {
    const old = structuredClone(collectDay(dayRecording()));
    delete old.hand_reruns;
    expect(SnapshotSchema.parse(old).hand_reruns).toBeUndefined();
  });
});

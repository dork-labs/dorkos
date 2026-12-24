/**
 * Queue time per gate job (`GateDay.queued`): how long each job waited for a
 * runner, measured from its run's latest attempt start. Kept apart from
 * collect.test.ts, which is over its line budget.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { collect, queuedSeconds } from '../collect.ts';
import { readData, snapshotPath, SnapshotSchema } from '../data.ts';
import { replayGh, type Recording } from '../gh.ts';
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

describe('collect records queue time per gate job', () => {
  it('takes each job s start minus its run s start, timed like durations by the job s end', () => {
    // The recording has no run_started_at, so created_at stands in.
    const snap = collectDay(dayRecording());
    expect(snap.gates['wf.lint.lint@pull_request']!.queued).toEqual([[36250, 10]]);
    expect(snap.gates['wf.lint.lint@merge_group']!.queued!.map((d) => d[1])).toEqual([10, 10]);
    expect(snap.gates['wf.test.test@merge_group']!.queued!.map((d) => d[1])).toEqual([678, 678]);
  });

  it('measures from a re-run s latest attempt, and records nothing for an earlier attempt s job', () => {
    const rec = dayRecording();
    // Run 101 was re-run: its latest attempt started after its lint job did.
    const runs = RUNS.map((r) =>
      r.id === 101 ? { ...r, run_attempt: 2, run_started_at: `${DAY}T10:05:00Z` } : r
    );
    // Run 102's latest attempt started at 10:00:07, after it was created at 10:00:05.
    runs[1] = { ...runs[1]!, run_started_at: `${DAY}T10:00:07Z` };
    rec.rest[`${RUNS_PATH}&page=1`] = { total_count: runs.length, workflow_runs: runs };
    const snap = collectDay(rec);
    // The job is still a duration, but its queue time is unknown, not 0.
    expect(snap.gates['wf.lint.lint@pull_request']!.durations.map((d) => d[1])).toEqual([240]);
    expect(snap.gates['wf.lint.lint@pull_request']!.queued).toEqual([]);
    expect(snap.gates['wf.test.test@pull_request']!.queued!.map((d) => d[1])).toEqual([733]);
  });

  it('reads a snapshot written before queue time as having none, not as zero waits', () => {
    const old = structuredClone(collectDay(dayRecording()));
    for (const g of Object.values(old.gates)) delete g.queued;
    expect(SnapshotSchema.parse(old).gates['wf.lint.lint@pull_request']!.queued).toBeUndefined();
  });
});

describe('queuedSeconds', () => {
  const run = (extra: Record<string, unknown> = {}) =>
    trimRun({
      id: 1,
      path: '.github/workflows/lint.yml',
      event: 'pull_request',
      status: 'completed',
      conclusion: 'success',
      created_at: `${DAY}T10:00:00Z`,
      updated_at: `${DAY}T10:10:00Z`,
      head_branch: 'feat/x',
      head_sha: 'aaa',
      ...extra,
    });
  const at = (t: string) => Date.parse(`${DAY}T${t}Z`);

  it('prefers run_started_at, and falls back to created_at', () => {
    expect(queuedSeconds(run({ run_started_at: `${DAY}T10:01:00Z` }), at('10:01:30'))).toBe(30);
    expect(queuedSeconds(run(), at('10:01:30'))).toBe(90);
  });

  it('keeps a real zero, and returns null for a missing start or a job before the attempt', () => {
    expect(queuedSeconds(run(), at('10:00:00'))).toBe(0);
    expect(queuedSeconds(run(), NaN)).toBeNull();
    expect(queuedSeconds(run({ run_started_at: `${DAY}T10:05:00Z` }), at('10:01:00'))).toBeNull();
    expect(queuedSeconds(run({ created_at: 'nope' }), at('10:01:00'))).toBeNull();
  });
});

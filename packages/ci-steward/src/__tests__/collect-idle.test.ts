/**
 * A collector run with no day due: it still reports what is wrong with the live
 * rulesets. Kept apart from collect.test.ts, which is over its line budget.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { collect } from '../collect.ts';
import { replayGh, type Recording } from '../gh.ts';
import { loadHandFiles } from '../load.ts';
import { loadWorkflows } from '../workflows.ts';
import { baseSpec, writeRepo } from './fixture.ts';
import { dayRecording } from './gh-fixture.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = (prefix: string) => {
  const d = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};

function collectNoDays(rec: Recording) {
  const root = writeRepo(baseSpec());
  dirs.push(root);
  return collect({
    gh: replayGh(rec, 700, () => undefined),
    files: loadHandFiles(root).files!,
    workflows: loadWorkflows(root, '.github/workflows', () => undefined),
    dataDir: temp('ci-steward-data-'),
    now: new Date('2026-09-19T05:00:00Z'),
    days: [],
    tmpDir: temp('ci-steward-tmp-'),
  });
}

it('is red on a drifted ruleset, and green without the drift', () => {
  expect(collectNoDays(dayRecording())).toMatchObject({ days: [], healthy: true, failures: [] });

  const rec = dayRecording();
  const rs = rec.rest['repos/o/r/rulesets/1'] as {
    rules: { parameters?: { required_status_checks: unknown[] } }[];
  };
  rs.rules[1]!.parameters!.required_status_checks.pop();
  const drifted = collectNoDays(rec);
  expect(drifted).toMatchObject({ days: [], healthy: false });
  expect(drifted.failures.join(' ')).toContain('not in the ruleset: test');
});

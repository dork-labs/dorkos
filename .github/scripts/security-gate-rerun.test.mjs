/* global URL */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test, { describe } from 'node:test';

const SCRIPTS = fileURLToPath(new URL('.', import.meta.url));
const REPO = 'example-org/example-repo';
const PR = 7;

/** What the re-run step would pick from this runs response, as its shell reads it. */
function pick(runs, { repo = REPO, pr = PR } = {}) {
  return execFileSync(
    'jq',
    [
      '-r',
      '-L',
      SCRIPTS,
      '--arg',
      'repo',
      repo,
      '--argjson',
      'pr',
      String(pr),
      'include "security-gate-rerun"; newest_gate_run($repo; $pr)',
    ],
    { input: JSON.stringify(runs), encoding: 'utf8' }
  ).replace(/\n$/, '');
}

function run(
  id,
  created,
  { repo = REPO, prs = [PR], status = 'completed', conclusion = 'failure' } = {}
) {
  return {
    id,
    status,
    conclusion,
    created_at: created,
    head_repository: { full_name: repo },
    pull_requests: prs.map((number) => ({ number })),
  };
}

const runs = (...list) => ({ total_count: list.length, workflow_runs: list });

describe("the re-run step picks this PR's own security-gate run", () => {
  test('the newest run linked to this PR, whatever order the API lists them in', () => {
    const picked = pick(
      runs(
        run(3, '2026-12-12T10:02:00Z'),
        run(1, '2026-12-12T10:00:00Z'),
        run(2, '2026-12-12T10:01:00Z')
      )
    );
    assert.equal(picked, '3\tcompleted\tfailure');
  });

  test("a fork PR's newer run at the same sha is never picked", () => {
    // Anyone can open a fork PR at a reviewed commit; its run is newer, and has no linked PR.
    const fork = run(9, '2026-12-12T10:05:00Z', { repo: 'someone/fork', prs: [] });
    assert.equal(pick(runs(run(1, '2026-12-12T10:00:00Z'), fork)), '1\tcompleted\tfailure');
  });

  test("another same-repo PR's run at the same sha is never picked", () => {
    const other = run(9, '2026-12-12T10:05:00Z', { prs: [8] });
    assert.equal(pick(runs(run(1, '2026-12-12T10:00:00Z'), other)), '1\tcompleted\tfailure');
  });

  test('a run from another repository is refused even if it names this PR number', () => {
    const spoof = run(9, '2026-12-12T10:05:00Z', { repo: 'someone/fork', prs: [PR] });
    assert.equal(pick(runs(spoof)), '');
  });

  test('a run linked to several PRs counts when this PR is one of them', () => {
    assert.equal(
      pick(runs(run(4, '2026-12-12T10:00:00Z', { prs: [8, PR] }))),
      '4\tcompleted\tfailure'
    );
  });

  test('nothing to pick prints nothing, so the step re-runs nothing', () => {
    assert.equal(pick(runs()), '');
    assert.equal(pick({}), '');
    assert.equal(pick(runs(run(1, '2026-12-12T10:00:00Z', { prs: [] }))), '');
  });

  test('a run still going reports an empty conclusion, so the step waits for it', () => {
    const going = run(5, '2026-12-12T10:00:00Z', { status: 'in_progress', conclusion: null });
    assert.equal(pick(runs(going)), '5\tin_progress\t');
  });
});

test('the workflow loads this module with the PR number, never a bare head_sha pick', () => {
  const yaml = readFileSync(
    new URL('../workflows/security-review-initialize.yml', import.meta.url),
    'utf8'
  );
  assert.match(
    yaml,
    /jq -r -L \.github\/scripts --arg repo "\$REPO" --argjson pr "\$PR" \\\n\s+'include "security-gate-rerun"; newest_gate_run\(\$repo; \$pr\)'/
  );
  assert.doesNotMatch(yaml, /--jq '\.workflow_runs \| sort_by/);
  // $PR is checked before it reaches --argjson.
  assert.ok(
    yaml.indexOf('[[ "$PR" =~ ^[1-9][0-9]*$ ]]') < yaml.indexOf('--argjson pr "$PR"'),
    'the PR number is validated before jq reads it'
  );
});

/**
 * No workflow starts on `pull_request_target` (Dec 8, 2026).
 *
 * Since Dec 2, 2026 GitHub refuses to start `pull_request_target` workflows on a
 * public repository unless an Actions policy allows the event. The run ends in
 * `startup_failure` before any job, the API gives no reason (0 jobs, 0 check
 * runs), and GitHub will not re-run it. security-review-initialize started that
 * way, so from Dec 2 no PR got a `security-review` verdict and `security-gate`
 * failed on every security path for six days before anyone traced it.
 *
 * Use `workflow_run` after a `pull_request` workflow (security-review-request.yml
 * and security-review-initialize.yml are the pattern), or `pull_request` itself.
 * Both run the default branch's copy or the PR's, and both still start.
 *
 * The files below still name the event, each with its reason, so a new one
 * cannot hide among them.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadWorkflows } from '../workflows.ts';

const REPO = path.resolve(import.meta.dirname, '..', '..', '..', '..');

/**
 * Workflow file → why it may still trigger on `pull_request_target`, and the day
 * the exemption ends. Past that day this test fails on every pull request: the
 * date is a deadline for the fast-follow that removes the file, never a switch
 * to push back without a reason.
 */
const EXEMPT: Record<string, { reason: string; expires: string }> = {
  '.github/workflows/required-workflows-on-label.yml': {
    reason:
      'never starts; required-workflows-on-label-pr.yml does its work on pull_request (ledger 261206-020000); deleted in the fast-follow',
    expires: '2026-12-11',
  },
  '.github/workflows/dependabot-lockfile-repair.yml': {
    reason:
      'never starts; Dependabot lockfiles are repaired by hand until a fast-follow moves it off this event',
    expires: '2026-12-11',
  },
};

const workflows = loadWorkflows(REPO, '.github/workflows', (file, message) => {
  throw new Error(`${file}: ${message}`);
});

describe('no workflow starts on pull_request_target', () => {
  const using = workflows
    .filter((wf) => wf.triggers.has('pull_request_target'))
    .map((wf) => wf.path);

  it('reads the workflows (a silent no-op would pass everything)', () => {
    expect(workflows.length).toBeGreaterThan(20);
    expect(workflows.some((wf) => wf.triggers.has('workflow_run'))).toBe(true);
  });

  it('has no pull_request_target workflow outside EXEMPT', () => {
    expect(using.filter((file) => !(file in EXEMPT))).toEqual([]);
  });

  it('has no stale EXEMPT entry', () => {
    expect(Object.keys(EXEMPT).filter((file) => !using.includes(file))).toEqual([]);
  });

  it('has no expired EXEMPT entry', () => {
    const today = new Date().toISOString().slice(0, 10);
    const expired = Object.entries(EXEMPT)
      .filter(([, entry]) => !/^\d{4}-\d{2}-\d{2}$/.test(entry.expires) || entry.expires < today)
      .map(([file, entry]) => `${file} (expired ${entry.expires})`);
    expect(expired).toEqual([]);
  });
});

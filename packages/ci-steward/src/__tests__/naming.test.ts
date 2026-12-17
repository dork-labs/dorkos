/**
 * The workflow naming rules: each planted drift fails the census with its own
 * code, and the real tree passes.
 */
import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { runCensus } from '../census.ts';
import { checkWorkflowNaming } from '../naming.ts';
import { baseSpec, NOW, realWorkflows, REPO, writeRepo, type FixtureSpec } from './fixture.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function found(spec: FixtureSpec): string[] {
  const root = writeRepo(spec);
  dirs.push(root);
  return runCensus({ root, now: NOW }).findings.map((f) => `${f.code} ${f.where ?? f.file}`);
}

/** The base fixture plus one unpinned workflow, `<file>`, with one job. */
function withWorkflow(file: string, wf: Record<string, unknown>): FixtureSpec {
  const spec = baseSpec();
  const stem = file.replace(/\.ya?ml$/, '');
  spec.workflows[file] = {
    on: { workflow_dispatch: null },
    jobs: { run: { 'runs-on': 'ubuntu-latest', 'timeout-minutes': 5, steps: [{ run: 'true' }] } },
    ...wf,
  };
  spec.gates.gates.push({
    id: `wf.${stem}.run`,
    source: `.github/workflows/${file}`,
    purpose: 'A fixture job.',
  });
  return spec;
}

describe('workflow naming: rule 1, name: is the stem', () => {
  it('fails a name: that differs from the stem', () => {
    expect(found(withWorkflow('ci-sweep.yml', { name: 'CI Sweep' }))).toEqual([
      'naming/name .github/workflows/ci-sweep.yml',
    ]);
  });

  it('fails a workflow with no name:', () => {
    expect(found(withWorkflow('ci-sweep.yml', {}))).toEqual([
      'naming/name .github/workflows/ci-sweep.yml',
    ]);
  });
});

describe('workflow naming: rule 2, a group prefix', () => {
  it('fails a stem with no allowed prefix', () => {
    expect(found(withWorkflow('sweep.yml', { name: 'sweep' }))).toEqual([
      'naming/prefix .github/workflows/sweep.yml',
    ]);
  });

  it('exempts a workflow whose job reports a required context', () => {
    const spec = baseSpec();
    delete spec.workflowNames.pinned['lint.yml'];
    expect(found(spec)).toEqual([]);
  });

  it('exempts a pinned workflow, and fails a pin that names no workflow', () => {
    const spec = withWorkflow('sweep.yml', { name: 'sweep' });
    spec.workflowNames.pinned['sweep.yml'] = 'Something outside the repo reads this path.';
    spec.workflowNames.pinned['gone.yml'] = 'Something outside the repo reads this path.';
    expect(found(spec)).toEqual(['naming/pinned-missing gone.yml']);
  });
});

describe('workflow naming: rule 3, workflow_run names a workflow', () => {
  it('fails a listener whose name matches no workflow', () => {
    const on = { workflow_run: { workflows: ['test', 'Nightly'], types: ['completed'] } };
    expect(found(withWorkflow('ci-after.yml', { name: 'ci-after', on }))).toEqual([
      'naming/workflow-run Nightly',
    ]);
  });
});

describe('workflow naming: the pending list only shrinks', () => {
  it('exempts a pending file from rules 1 and 2', () => {
    const spec = withWorkflow('build-cache.yml', { name: 'Build Cache' });
    spec.workflowNames.pending = ['build-cache.yml'];
    expect(found(spec)).toEqual([]);
  });

  it('fails a pending row that conforms, is gone, was never pending, or repeats', () => {
    // red-budget.yml was pending when the rules landed; pinned here, it now conforms.
    const spec = withWorkflow('red-budget.yml', { name: 'red-budget' });
    spec.workflowNames.pinned['red-budget.yml'] = 'Pinned here so that it conforms.';
    spec.workflowNames.pending = [
      'ci-sweep.yml',
      'red-budget.yml',
      'site-build.yml',
      'site-build.yml',
    ];
    expect(found(spec)).toEqual([
      'naming/pending-grew ci-sweep.yml',
      'naming/pending-stale red-budget.yml',
      'naming/pending-missing site-build.yml',
      'naming/pending-duplicate site-build.yml',
    ]);
  });

  it('reads a blank pending list as empty', () => {
    const spec = baseSpec();
    (spec.workflowNames as { pending: unknown }).pending = null;
    expect(found(spec)).toEqual([]);
  });
});

describe('workflow naming on the real tree', () => {
  it('passes as committed', () => {
    const { files, workflows } = realWorkflows();
    expect(checkWorkflowNaming(REPO, files, workflows)).toEqual([]);
  });

  it('fails a real listener when the workflow it follows is renamed', () => {
    const { files, workflows } = realWorkflows({
      file: 'changelog-fragment-check.yml',
      change: (t) => t.replace('name: changelog-fragment-check', 'name: fragment-check'),
    });
    const codes = checkWorkflowNaming(REPO, files, workflows).map((f) => `${f.code} ${f.file}`);
    expect(codes).toContain('naming/workflow-run .github/workflows/queue-repeat-guard.yml');
    expect(codes).toContain('naming/name .github/workflows/changelog-fragment-check.yml');
  });
});

import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  planPreopen,
  reachesToolCensus,
  TOOL_CENSUS_TESTS,
  type PreopenStep,
} from '../verify-proof/preopen.ts';
import { SCRIPTS_BUILD_OUTPUTS } from '../verify-proof/scripts-build.ts';

/**
 * Which steps `pnpm check preopen` plans for a change (DOR-4728, ledger
 * 261224-000015). Moved out of verify-proof.test.ts, which holds the proof itself.
 */

let repo: string;
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], {
    cwd: repo,
    encoding: 'utf8',
  }).trim();

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'verify-preopen-plan-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test Founder');
  git('config', 'user.email', 'founder@example.test');
  writeFileSync(path.join(repo, 'example.txt'), 'original');
  git('add', '.');
  git('commit', '-qm', 'fixture');
  // A warm checkout: the scripts build outputs exist, so no plan starts with the build.
  appendFileSync(path.join(repo, '.git/info/exclude'), 'packages/*/dist/\n');
  for (const file of SCRIPTS_BUILD_OUTPUTS) {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), '');
  }
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe('what a preopen run checks (DOR-4728)', () => {
  const root = path.resolve(import.meta.dirname, '../..');
  const top = () => git('rev-parse', '--show-toplevel');
  /** Commit `files` on a topic branch off main, then plan. `null` deletes a file. */
  const planFor = (files: Record<string, string | null>): PreopenStep[] => {
    git('switch', '-qc', 'topic');
    for (const [file, contents] of Object.entries(files)) {
      const target = path.join(repo, file);
      if (contents === null) unlinkSync(target);
      else {
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, contents);
      }
    }
    git('add', '-A');
    git('commit', '-qm', 'change');
    return planPreopen(repo, root);
  };
  const names = (steps: PreopenStep[]) => steps.map((step) => step.name);
  const lintArgs = (steps: PreopenStep[]) =>
    steps.find((step) => step.name === 'lint:changed')?.args;
  /** The repo-wide gates every plan opens with, in the required typecheck job's order. */
  const GATES = ['nul-bytes', 'dead-doc-paths', 'vocab-gate'];

  it.each([
    ['scripts/', 'scripts/check-thing.sh'],
    ['.agents/', '.agents/skills/some-skill/SKILL.md'],
    ['.claude/', '.claude/rules/some-rule.md'],
    ['.github/', '.github/workflows/some-workflow.yml'],
    ['the root package.json', 'package.json'],
    ['packages/shared/src, through the scope script', 'packages/shared/src/thing.md'],
    ['turbo.json, through the scope script', 'turbo.json'],
  ])('runs test:scripts for a change under %s', (_kind, file) => {
    const steps = names(planFor({ [file]: 'changed' }));
    expect(steps.slice(0, 4)).toEqual([...GATES, 'test:scripts']);
    // The full suite already holds the repo-wide files and starts with the scripts
    // typecheck; running either twice buys nothing.
    expect(steps).not.toContain('scripts-repo');
    expect(steps).not.toContain('typecheck:scripts');
    expect(steps.filter((step) => step !== 'tool-census').at(-1)).toBe('typecheck-lint');
  });

  it('runs test:scripts when a file under scripts/ is deleted', () => {
    mkdirSync(path.join(repo, 'scripts'));
    writeFileSync(path.join(repo, 'scripts/old-check.sh'), 'echo');
    git('add', '-A');
    git('commit', '-qm', 'base script');
    expect(names(planFor({ 'scripts/old-check.sh': null }))).toEqual([
      ...GATES,
      'test:scripts',
      'typecheck-lint',
    ]);
  });

  it('runs test:scripts when the scope script cannot answer', () => {
    // A root with no scripts/scripts-test-scope.sh: bash fails, and a broken check runs more.
    const noScope = mkdtempSync(path.join(tmpdir(), 'verify-proof-noscope-'));
    try {
      git('switch', '-qc', 'topic');
      mkdirSync(path.join(repo, 'apps/client'), { recursive: true });
      writeFileSync(path.join(repo, 'apps/client/README.md'), 'words');
      git('add', '-A');
      git('commit', '-qm', 'change');
      expect(names(planPreopen(repo, noScope))).toEqual([
        ...GATES,
        'test:scripts',
        'typecheck-lint',
      ]);
    } finally {
      rmSync(noScope, { recursive: true, force: true });
    }
  });

  it('runs the repo-wide scripts suites in place of test:scripts for an apps/client/ change', () => {
    const steps = planFor({ 'apps/client/src/view.tsx': 'export {};' });
    expect(names(steps)).toEqual([
      ...GATES,
      'typecheck:scripts',
      'scripts-repo',
      'lint:changed',
      'typecheck-lint',
    ]);
    expect(steps.at(-1)?.args).toEqual(['run', 'check:preopen:turbo']);
  });

  it('still runs the repo-wide scripts suites for a change only under apps/server/src/services/', () => {
    // Those suites read across the whole tree (a change here can still move one of
    // them), and the required typecheck workflow runs them on every PR.
    const steps = planFor({ 'apps/server/src/services/new-domain/index.md': 'words' });
    expect(names(steps)).toEqual([...GATES, 'typecheck:scripts', 'scripts-repo', 'typecheck-lint']);
    expect(steps.find((step) => step.name === 'scripts-repo')?.args.join(' ')).toBe(
      'exec vitest run --config scripts/vitest.config.ts --project scripts-repo'
    );
  });

  it.each([
    'eslint.config.js',
    'packages/eslint-config/index.js',
    'package.json',
    'pnpm-lock.yaml',
  ])('lints the whole root with pnpm lint:root when %s changes', (file) => {
    const steps = planFor({ [file]: 'changed', 'apps/client/src/view.tsx': 'export {};' });
    expect(names(steps)).toContain('lint:root');
    expect(names(steps)).not.toContain('lint:changed');
    expect(steps.find((step) => step.name === 'lint:root')?.args).toEqual(['run', 'lint:root']);
  });

  it('lints only changed files when a workspace eslint.config.js changes', () => {
    // Only the root config decides what `eslint .` from the root sees.
    const steps = planFor({ 'apps/client/eslint.config.js': 'export default [];' });
    expect(names(steps)).toContain('lint:changed');
    expect(names(steps)).not.toContain('lint:root');
  });

  it.each([
    [200, 'lint:changed'],
    [201, 'lint:root'],
  ])('with %i changed lintable files, lints with %s', (count, step) => {
    const files = Object.fromEntries(
      Array.from({ length: count }, (_, i) => [`apps/client/src/many/f${i}.ts`, ''])
    );
    const steps = planFor(files);
    expect(names(steps)).toContain(step);
    if (step === 'lint:changed') expect(lintArgs(steps)).toHaveLength(3 + count);
  });

  it('lints only the changed files that still exist, are JS or TS, and live in the repo', () => {
    writeFileSync(path.join(repo, 'gone.ts'), 'export {};');
    git('add', '-A');
    git('commit', '-qm', 'base file');
    const outside = mkdtempSync(path.join(tmpdir(), 'verify-proof-outside-'));
    try {
      writeFileSync(path.join(outside, 'elsewhere.js'), '');
      git('switch', '-qc', 'topic');
      symlinkSync(path.join(outside, 'elsewhere.js'), path.join(repo, 'link-out.js'));
      const lintable = ['a.ts', 'b.tsx', 'c.mts', 'd.cts', 'e.js', 'f.jsx', 'g.mjs', 'h.cjs'];
      for (const file of [...lintable, 'notes.md', 'data.json', 'style.css']) {
        writeFileSync(path.join(repo, file), '');
      }
      unlinkSync(path.join(repo, 'gone.ts'));
      git('add', '-A');
      git('commit', '-qm', 'change');
      // An untracked file is part of the change too.
      writeFileSync(path.join(repo, 'untracked.ts'), '');
      expect(lintArgs(planPreopen(repo, root))).toEqual([
        'exec',
        'eslint',
        '--no-warn-ignored',
        ...[...lintable, 'untracked.ts'].sort().map((file) => path.join(top(), file)),
      ]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('skips the lint step when nothing lintable changed', () => {
    const steps = planFor({ 'apps/client/README.md': 'words', 'example.txt': null });
    expect(names(steps)).toEqual([...GATES, 'typecheck:scripts', 'scripts-repo', 'typecheck-lint']);
  });

  it('measures the change from origin/main when there is one, not from main', () => {
    // main is behind origin/main, whose extra commit touched scripts/.
    git('switch', '-qc', 'upstream');
    mkdirSync(path.join(repo, 'scripts'));
    writeFileSync(path.join(repo, 'scripts/upstream.sh'), 'echo');
    git('add', '-A');
    git('commit', '-qm', 'upstream');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    writeFileSync(path.join(repo, 'apps.txt'), 'mine');
    git('add', '-A');
    git('commit', '-qm', 'mine');
    expect(names(planPreopen(repo, root))).toEqual([
      ...GATES,
      'typecheck:scripts',
      'scripts-repo',
      'typecheck-lint',
    ]);
    git('update-ref', '-d', 'refs/remotes/origin/main');
    expect(names(planPreopen(repo, root))).toEqual([...GATES, 'test:scripts', 'typecheck-lint']);
  });

  it('runs the repo-wide gates with the commands the required typecheck job uses', () => {
    const steps = planFor({ 'apps/client/README.md': 'words' });
    const args = (name: string) => steps.find((step) => step.name === name)?.args;
    expect(args('nul-bytes')).toEqual(['exec', 'bash', 'scripts/check-nul-bytes.sh']);
    expect(args('dead-doc-paths')).toEqual(['exec', 'bash', 'scripts/check-dead-doc-paths.sh']);
    expect(args('vocab-gate')).toEqual(['run', 'check:vocab-gate']);
    expect(args('typecheck:scripts')).toEqual(['run', 'typecheck:scripts']);
  });

  it.each([
    ['a new tool', 'apps/server/src/services/core/config/backups/backup-capabilities.ts'],
    ['a server route', 'apps/server/src/routes/new-route.ts'],
    ['a startup step', 'apps/server/src/startup/steps/new-step.ts'],
    ['a census test itself', `apps/server/${TOOL_CENSUS_TESTS[0]}`],
    ['the shared schemas', 'packages/shared/src/config-schema.ts'],
    ['the db tables', 'packages/db/src/schema/connections.ts'],
    ['the test database', 'packages/test-utils/src/db.ts'],
  ])('runs the tool census tests last for %s', (_kind, file) => {
    const steps = planFor({ [file]: 'export {};' });
    expect(names(steps).slice(-2)).toEqual(['typecheck-lint', 'tool-census']);
    expect(steps.at(-1)?.args).toEqual([
      '--filter',
      '@dorkos/server',
      'exec',
      'vitest',
      'run',
      ...TOOL_CENSUS_TESTS,
    ]);
  });

  it.each([
    ['a client file', 'apps/client/src/view.tsx'],
    ['another server test', 'apps/server/src/services/rooms/__tests__/rooms.test.ts'],
    ['a server doc', 'apps/server/src/services/new-domain/index.md'],
    ['a server file outside src', 'apps/server/vitest.config.ts'],
    ['another package', 'packages/harness/src/index.ts'],
    ['a doc', 'contributing/ci.md'],
  ])('leaves the tool census tests to CI for %s', (_kind, file) => {
    expect(names(planFor({ [file]: 'export {};' }))).not.toContain('tool-census');
  });

  it('names census tests that exist, from apps/server', () => {
    for (const test of TOOL_CENSUS_TESTS) {
      expect(existsSync(path.join(root, 'apps/server', test)), test).toBe(true);
      expect(reachesToolCensus(`apps/server/${test}`)).toBe(true);
    }
  });
});

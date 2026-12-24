import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planPreopen, runPreopen, type PreopenStep } from '../verify-proof/preopen.ts';
import { SCRIPTS_BUILD_OUTPUTS } from '../verify-proof/scripts-build.ts';

const root = path.resolve(import.meta.dirname, '../..');
const build: PreopenStep = {
  name: 'scripts-build',
  args: ['heavy', 'pnpm', 'exec', 'turbo', 'build', '--filter=@dorkos/harness'],
};
let repo: string;
const write = (file: string, contents: string, mode = 0o644) => {
  const target = path.join(repo, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, contents, { mode });
};

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'verify-scripts-build-'));
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.test',
        ...args,
      ],
      { cwd: repo }
    );
  git('init', '-q', '-b', 'main');
  git('commit', '--allow-empty', '-qm', 'fixture');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe('the local scripts build prerequisite (DOR-4995)', () => {
  it('builds first on a cold checkout outside scripts scope too, for typecheck:scripts', () => {
    write('apps/client/README.md', 'words');
    expect(planPreopen(repo, root).map(({ name }) => name)).toEqual([
      'scripts-build',
      'nul-bytes',
      'dead-doc-paths',
      'vocab-gate',
      'typecheck:scripts',
      'scripts-repo',
      'typecheck-lint',
    ]);
    write('.git/info/exclude', 'packages/*/dist/\n');
    for (const file of SCRIPTS_BUILD_OUTPUTS) write(file, '');
    expect(planPreopen(repo, root)[0]?.name).toBe('nul-bytes');
  });

  it('prepares the full scripts suite on a cold checkout and when a dependency is missing', () => {
    write('scripts/check-thing.ts', 'export {};');
    const plan = () => planPreopen(repo, root);
    expect(plan()[0]).toEqual(build);
    expect(plan()[4]).toEqual({ name: 'test:scripts', args: ['run', 'test:scripts'] });

    write('.git/info/exclude', 'packages/*/dist/\n');
    for (const file of SCRIPTS_BUILD_OUTPUTS) write(file, '');
    expect(plan().map(({ name }) => name)).toEqual([
      'nul-bytes',
      'dead-doc-paths',
      'vocab-gate',
      'test:scripts',
      'lint:changed',
      'typecheck-lint',
    ]);

    for (const missing of [
      'packages/harness/dist/vendor-facts/coverage.js',
      'packages/harness/dist/vendor-facts/coverage.d.ts',
      'packages/shared/dist/bounded-read.js',
    ]) {
      rmSync(path.join(repo, missing));
      expect(plan()[0]).toEqual(build);
      write(missing, '');
    }
  });

  it('stops preopen at the failing step and preserves the exit code', async () => {
    write('scripts/check-thing.ts', 'export {};');
    const steps = planPreopen(repo, root);
    const ran: string[] = [];
    const exec = (fail?: PreopenStep['name']) => (step: PreopenStep) => {
      ran.push(step.name);
      return step.name === fail ? 3 : 0;
    };
    expect(await runPreopen(steps, exec('scripts-build'))).toBe(3);
    expect(ran.splice(0)).toEqual(['scripts-build']);
    const gates = ['nul-bytes', 'dead-doc-paths', 'vocab-gate'];
    expect(await runPreopen(steps, exec('lint:changed'))).toBe(3);
    expect(ran.splice(0)).toEqual(['scripts-build', ...gates, 'test:scripts', 'lint:changed']);
    expect(await runPreopen(steps, exec())).toBe(0);
    expect(ran).toEqual([
      'scripts-build',
      ...gates,
      'test:scripts',
      'lint:changed',
      'typecheck-lint',
    ]);
  });

  it.each([
    { buildStatus: 0, gateStatus: 8 },
    { buildStatus: 75, gateStatus: 75 },
  ])(
    'runs the full gate after build exit $buildStatus only on success',
    ({ buildStatus, gateStatus }) => {
      const bin = path.join(repo, '.git/bin');
      write(
        '.git/bin/pnpm',
        [
          '#!/bin/sh',
          'printf "%s\\n" "$*"',
          `[ "$1" = heavy ] && exit ${buildStatus}`,
          'exit 8',
          '',
        ].join('\n'),
        0o755
      );
      const result = spawnSync(
        process.execPath,
        [path.join(root, 'scripts/verify-proof/cli.ts'), 'run'],
        {
          cwd: repo,
          encoding: 'utf8',
          // eslint-disable-next-line no-restricted-syntax -- put only the fixture pnpm first on PATH
          env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
        }
      );
      expect(result.status, result.stderr).toBe(gateStatus);
      const steps = result.stdout.trimEnd().split('\n').slice(1);
      expect(steps[0]).toBe(build.args.join(' '));
      expect(steps.slice(1)).toEqual(
        buildStatus === 0 ? [expect.stringMatching(/^run check:verify:turbo --exclude=/)] : []
      );
    }
  );
});

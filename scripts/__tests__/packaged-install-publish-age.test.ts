/**
 * Every CI install of the packed CLI that resolves its dependencies from the
 * public registry takes only versions published at least 24 hours earlier
 * (DOR-5609). On Dec 1 a transitive range in community-packaged's
 * `npm install` picked openai 7.67.0 four minutes after it was published, while
 * its tarball still answered 404, and main went red for a reason no change of
 * ours caused. npm's `--before=<date>` applies to the tarball's whole dependency
 * tree; the tarball itself is a local file, which it never filters.
 *
 * This suite finds every `npm install` of a packed `dorkos` tarball or of
 * `dorkos@` in the workflows and Dockerfiles, and requires `--before` on each,
 * unless the install is listed in {@link LEFT_ALONE} with its reason. It also
 * pins how the cutoff is made: one step per job, computing now minus 24 hours,
 * before the job's first install, and passed into every Docker build whose
 * target installs the tarball. `apps/space/acceptance/run.sh`, which computes
 * the cutoff for the community-packaged image, is covered by
 * community-acceptance-readiness.test.ts.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repo = path.resolve(import.meta.dirname, '../..');
const DAY = 24 * 60 * 60 * 1000;

/** The one cutoff step every installing job runs, byte for byte. */
const CUTOFF_STEP_NAME = 'Set the npm publish-age cutoff';
const CUTOFF_STEP_RUN = `echo "NPM_BEFORE=$(node -e 'process.stdout.write(new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString())')" >> "$GITHUB_ENV"`;

/** Installs of the packed CLI that resolve from the registry without `--before`, each on purpose. */
const LEFT_ALONE: { file: string; line: string; why: string }[] = [
  {
    file: '.github/workflows/release-publish.yml',
    line: 'npm install -g --prefix "$prefix" "$RUNNER_TEMP/packed/dorkos.tgz"',
    why: 'The release smoke installs what `npm i -g dorkos` will resolve the moment it is published, newest dependencies included.',
  },
  {
    file: '.github/workflows/mac-browser-reading.yml',
    line: 'npm install -g --prefix "$home/cli" "$RUNNER_TEMP"/tarball/dorkos-*.tgz',
    why: 'It reads a Playwright bump within a day of its push, and the bumped exact pin is usually under a day old, which --before refuses.',
  },
  {
    file: 'Dockerfile',
    line: 'RUN npm install -g "dorkos@${DORKOS_VERSION}" && \\',
    why: 'npm mode installs the dorkos version publish-docker.yml just released; --before would refuse that version itself.',
  },
];

const read = (rel: string) => readFileSync(path.join(repo, rel), 'utf8');

const WORKFLOWS = readdirSync(path.join(repo, '.github/workflows'))
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => `.github/workflows/${name}`);
const DOCKERFILES = execFileSync(
  'git',
  ['ls-files', 'Dockerfile', '*/Dockerfile', '*.Dockerfile'],
  {
    cwd: repo,
    encoding: 'utf8',
  }
)
  .split('\n')
  .filter(Boolean);

/** An `npm install` (or `npm i`) of a packed dorkos tarball or of `dorkos@`. */
const PACKED_INSTALL = /\bnpm (?:install|i)\b.*(?:\bdorkos(?:-\*)?\.tgz|["\s]dorkos@)/;

function installSites(): { file: string; line: string }[] {
  return [...WORKFLOWS, ...DOCKERFILES].flatMap((file) =>
    read(file)
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => !line.startsWith('#') && PACKED_INSTALL.test(line))
      .map((line) => ({ file, line }))
  );
}

/** A workflow's jobs, by name, as raw text. */
function jobs(workflow: string): Map<string, string> {
  const body = read(workflow).split('\njobs:\n')[1] ?? '';
  const out = new Map<string, string>();
  for (const chunk of body.split(/\n(?= {2}[a-z][\w-]*:\n)/)) {
    const name = chunk.match(/^ {2}([a-z][\w-]*):\n/)?.[1];
    if (name) out.set(name, chunk);
  }
  return out;
}

/**
 * The Dockerfile stages built on `install`, the tarball install: by their FROM
 * chain, or by a `COPY --from=` of a stage that is (the runtime and hub images
 * copy the installed tree out of it).
 */
function stagesOnTheInstall(dockerfile: string): Set<string> {
  const sources = new Map<string, string[]>();
  for (const block of dockerfile.split(/^(?=FROM )/m)) {
    const head = block.match(/^FROM (\S+) AS (\S+)$/m);
    if (!head) continue;
    const copies = [...block.matchAll(/^COPY --from=(\S+) /gm)].map(([, from]) => from!);
    sources.set(head[2]!, [head[1]!, ...copies]);
  }
  const reaches = (stage: string, seen = new Set<string>()): boolean =>
    stage === 'install' ||
    (!seen.has(stage) && (sources.get(stage) ?? []).some((from) => reaches(from, seen.add(stage))));
  return new Set([...sources.keys()].filter((stage) => reaches(stage)));
}

describe('installs of the packed CLI take only versions a day old (DOR-5609)', () => {
  it('finds the installs, and each carries --before or is left alone on purpose', () => {
    const sites = installSites();
    const covered = sites.filter(({ line }) => /--before=/.test(line)).map(({ file }) => file);
    expect(new Set(covered)).toEqual(
      new Set([
        '.github/workflows/cli-smoke-test.yml',
        '.github/workflows/windows-custody-witness.yml',
        'Dockerfile',
        'apps/space/acceptance/Dockerfile',
      ])
    );
    const bare = sites.filter(
      (site) =>
        !/--before=/.test(site.line) &&
        !LEFT_ALONE.some(({ file, line }) => file === site.file && line === site.line)
    );
    expect(bare, 'add --before with the job cutoff, or list the install in LEFT_ALONE').toEqual([]);
  });

  it('lists only installs that still exist', () => {
    const sites = installSites();
    for (const kept of LEFT_ALONE)
      expect(sites, kept.why).toContainEqual({ file: kept.file, line: kept.line });
  });

  it('computes the cutoff once in every job that installs, before the first install', () => {
    let installing = 0;
    for (const workflow of WORKFLOWS) {
      for (const [name, job] of jobs(workflow)) {
        const steps = job.split(/\n(?= {6}- )/);
        const uses = steps.findIndex((step) =>
          /npm (?:install|i) .*--before=|docker build .*NPM_BEFORE/.test(step)
        );
        const cutoffs = steps
          .map((step, i) => ({ step, i }))
          .filter(({ step }) => step.includes(`- name: ${CUTOFF_STEP_NAME}\n`));
        if (uses === -1) {
          expect(cutoffs, `${workflow} ${name} computes a cutoff it never uses`).toEqual([]);
          continue;
        }
        installing += 1;
        expect(cutoffs, `${workflow} ${name}`).toHaveLength(1);
        expect(cutoffs[0]!.i, `${workflow} ${name}`).toBeLessThan(uses);
        expect(cutoffs[0]!.step, `${workflow} ${name}`).toContain(
          `\n        run: ${CUTOFF_STEP_RUN}`
        );
        expect(steps[uses], `${workflow} ${name}`).toContain('${NPM_BEFORE:?}"');
      }
    }
    // The five CLI smoke jobs and the Windows installed CLI matrix.
    expect(installing).toBe(6);
  });

  it('passes the cutoff into every docker build of a stage that installs the tarball', () => {
    const stages = stagesOnTheInstall(read('Dockerfile'));
    expect(stages).toContain('smoke');
    expect(stages).toContain('hub-smoke');
    expect(stages).not.toContain('space');
    const builds = WORKFLOWS.flatMap((workflow) =>
      read(workflow)
        .split('\n')
        .filter((line) => /\bdocker build\b/.test(line) && !/^\s*#/.test(line))
        .map((line) => ({ workflow, line: line.trim(), target: line.match(/--target (\S+)/)?.[1] }))
    ).filter(({ target }) => target && stages.has(target));
    expect(builds.map(({ target }) => target).sort()).toEqual([
      'hub-smoke',
      'integration',
      'runtime',
      'smoke',
    ]);
    for (const { workflow, line } of builds)
      expect(line, workflow).toContain('--build-arg "NPM_BEFORE=${NPM_BEFORE:?}"');
  });

  it('computes now minus 24 hours, in UTC', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'npm-before-'));
    try {
      const env = path.join(dir, 'env');
      const before = Date.now();
      const result = spawnSync('bash', ['-c', CUTOFF_STEP_RUN], {
        encoding: 'utf8',
        // eslint-disable-next-line no-restricted-syntax -- the step reads GITHUB_ENV and node from PATH.
        env: { PATH: process.env.PATH ?? '', GITHUB_ENV: env },
      });
      const after = Date.now();
      expect(result.status, result.stderr).toBe(0);
      const cutoff = readFileSync(env, 'utf8').match(/^NPM_BEFORE=(\S+)\n$/)?.[1];
      expect(cutoff).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      expect(Date.parse(cutoff!)).toBeGreaterThanOrEqual(before - DAY);
      expect(Date.parse(cutoff!)).toBeLessThanOrEqual(after - DAY);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('turns the build arg into --before in both Dockerfiles', () => {
    const root = read('Dockerfile');
    const stage = root.split('FROM builder AS install-tarball\n')[1]!.split(/\nFROM /)[0]!;
    expect(stage).toMatch(/^ARG NPM_BEFORE=$/m);
    const fragment = stage.match(/npm install -g (\$\{NPM_BEFORE:\+[^}]*\}) /)?.[1];
    expect(fragment).toBeDefined();
    // The same POSIX expansion the RUN line's /bin/sh does: set, it is the flag; empty, nothing.
    const expand = (value: string) =>
      execFileSync('sh', ['-c', `printf '<%s>' ${fragment}`], {
        encoding: 'utf8',
        env: { NPM_BEFORE: value },
      });
    expect(expand('2026-12-01T00:00:00.000Z')).toBe('<--before=2026-12-01T00:00:00.000Z>');
    expect(expand('')).toBe('<>');

    const acceptance = read('apps/space/acceptance/Dockerfile');
    const arg = acceptance.indexOf('\nARG NPM_BEFORE\n');
    const refuse = acceptance.indexOf('\nRUN test -n "$NPM_BEFORE" ||');
    const install = acceptance.indexOf('npm install --before="$NPM_BEFORE" ');
    expect(arg).toBeGreaterThan(-1);
    expect(refuse).toBeGreaterThan(arg);
    expect(install).toBeGreaterThan(refuse);
  });
});

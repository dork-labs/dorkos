/**
 * The `.gitignore` contract (AP-09) and the gitignored canonical layer (AP-15).
 *
 * Two halves. The first pins the tiny matcher itself — including the claim the
 * rest of the module rests on, that every pattern in
 * `EPHEMERAL_GITIGNORE_PATTERNS` is a shape the matcher understands, so a
 * pattern added in a shape it does not is a red here rather than a silent miss
 * in a person's repo. The second drives `missingGitignoreLines` against real
 * staged trees, because "is this covered" is a question about a file on disk.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  appendGitignoreLines,
  canonicalLayerIgnoredBy,
  gitCheckoutRoot,
  isPathIgnored,
  missingGitignoreLines,
} from '../gitignore.js';
import { project } from '../../engine.js';
import { writeFileAt, writeJsonAt } from '../../__tests__/journeys/stage.js';

let repo = '';
let checkout = '';
let dorkHome = '';

afterEach(() => {
  vi.unstubAllEnvs();
  for (const d of [checkout, dorkHome]) if (d) rmSync(d, { recursive: true, force: true });
  repo = '';
  checkout = '';
  dorkHome = '';
});

/** Options for {@link stageRepo}. */
interface StageOptions {
  /** Enabled harnesses in the scaffolded manifest. */
  harnesses?: string[];
  /** Root `.gitignore` body, or omitted for no file at all. */
  gitignore?: string;
  /** Whether to make the checkout root look like a git checkout. */
  git?: boolean;
  /**
   * What the `.git` entry is. A linked worktree and a submodule both store a
   * one-line FILE there rather than a directory.
   */
  gitAs?: 'dir' | 'file';
  /**
   * Where the project sits under the checkout root, slash-separated — omitted
   * for a project that IS the checkout root.
   */
  nest?: string;
  /** The CHECKOUT ROOT's `.gitignore` body, which only a nested stage can differ in. */
  rootGitignore?: string;
  /** A project-scoped installed plugin with one skill and one command. */
  plugin?: boolean;
  /** Authored hooks in `.claude/settings.json`, so the generated files are planned. */
  hooks?: boolean;
}

/** Stage a small repo and return the absolute path of the PROJECT. */
function stageRepo(opts: StageOptions = {}): string {
  checkout = mkdtempSync(join(tmpdir(), 'harness-gitignore-repo-'));
  dorkHome = mkdtempSync(join(tmpdir(), 'harness-gitignore-home-'));
  // The walk-up leaves this suite's staging at the mercy of where TMPDIR is: a
  // `.git` anywhere above it would make every "not a git checkout" case stage
  // something else than it says. Fail loudly on that rather than quietly mean
  // something new (DOR-1957 review).
  expect(gitCheckoutRoot(checkout)).toBeUndefined();
  repo = opts.nest === undefined ? checkout : join(checkout, ...opts.nest.split('/'));
  mkdirSync(repo, { recursive: true });
  writeJsonAt(join(repo, '.agents', 'harness.manifest.json'), {
    version: 1,
    harnesses: opts.harnesses ?? ['claude-code', 'codex'],
  });
  writeFileAt(join(repo, 'AGENTS.md'), '# Project\n');
  if (opts.git !== false) {
    if (opts.gitAs === 'file') {
      writeFileSync(join(checkout, '.git'), 'gitdir: /elsewhere/.git/worktrees/app\n');
    } else mkdirSync(join(checkout, '.git'), { recursive: true });
  }
  if (opts.rootGitignore !== undefined) {
    writeFileSync(join(checkout, '.gitignore'), opts.rootGitignore);
  }
  if (opts.gitignore !== undefined) writeFileSync(join(repo, '.gitignore'), opts.gitignore);
  if (opts.hooks) {
    writeJsonAt(join(repo, '.claude', 'settings.json'), {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo bye' }] }] },
    });
  }
  if (opts.plugin) {
    const dir = join(repo, '.dork', 'plugins', 'acme');
    writeJsonAt(join(dir, '.dork', 'manifest.json'), {
      schemaVersion: 1,
      name: 'acme',
      version: '1.0.0',
      type: 'plugin',
      description: 'acme plugin',
      layers: ['skills', 'commands'],
    });
    writeFileAt(
      join(dir, 'skills', 'greet', 'SKILL.md'),
      '---\nname: greet\ndescription: Say hello\n---\n\n# greet\n'
    );
    writeFileAt(join(dir, 'commands', 'ship.md'), '---\ndescription: Ship it\n---\n\nShip.\n');
  }
  return repo;
}

/** The plan for the staged repo as it stands. */
function plan(): ReturnType<typeof project> {
  return project(repo, { dorkHome });
}

/**
 * The environment every real `git` call here runs in.
 *
 * Git reads a global and a system config, and `core.excludesFile` in either one
 * points at a personal ignore file (`~/.config/git/ignore` by default) whose
 * lines apply to every repository on the machine. A contributor who ignores
 * `.claude/` there would watch these cases go red for a rule that is not in any
 * fixture — so both config files and the folder the default personal file lives
 * in are pointed at `/dev/null`, and the comparison is against the files the case
 * actually wrote (DOR-1957 review).
 */
const SEALED_GIT_ENV = {
  // The environment of a CHILD PROCESS, not this package's configuration: git
  // needs the real PATH to be found at all, and the two names below are the only
  // things being decided here.
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  XDG_CONFIG_HOME: '/dev/null',
};

/**
 * Whether git is on PATH, so the conformance block below can run for real.
 *
 * Skipped rather than faked when it is not: a matcher checked only against the
 * test author's own idea of git is the thing that produced the negation bug.
 */
function hasGit(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Every shape the conformance block puts to real git: a `.gitignore` body, the
 * path to ask about, and what is at the end of it — which decides what a `dir/`
 * rule says, and which `check-ignore` reads off the tree.
 */
const GIT_CASES: ReadonlyArray<{
  gitignore: string;
  path: string;
  kind?: 'dir' | 'file' | 'symlink';
}> = [
  // The two shapes that made this block necessary: a person's `dir/*` plus a
  // re-include. Git TRACKS the file; a negation-blind matcher called it covered.
  { gitignore: '.claude/*\n!.claude/skills/\n', path: '.claude/skills/pkg__skill' },
  { gitignore: '.dork/*\n!.dork/plugins\n', path: '.dork/plugins/acme/skills/x' },
  // ...and the same idiom where the re-include does NOT apply.
  { gitignore: '.claude/*\n!.claude/agents/\n', path: '.claude/skills/pkg__skill' },
  // A negation under an excluded DIRECTORY: git cannot re-include, and says so.
  { gitignore: '.claude/\n!.claude/skills/pkg__skill\n', path: '.claude/skills/pkg__skill' },
  // Order decides: the same two lines the other way round.
  { gitignore: '!.claude/skills/\n.claude/*\n', path: '.claude/skills/pkg__skill' },
  // The engine's own declared shapes.
  { gitignore: '.dork/plugins/\n', path: '.dork/plugins/acme/skills/x' },
  { gitignore: '.dork/plugins/\n', path: '.dork/plugins', kind: 'dir' },
  // A `dir/` rule against each of the three things a leaf can be. Git calls a
  // SYMLINK a file whatever it points at, and both `*__*` families the engine
  // writes ARE symlinks to directories — so a repo whose rule is a `*__*`
  // directory one has git tracking its projections, and a matcher that assumed
  // "a `dir/` line could only name a directory" said nothing (measured
  // 2026-09-08: `--fix` printed no gitignore block while `git status` showed
  // `?? .claude/skills/acme__greet`).
  { gitignore: '*__*/\n', path: '.claude/skills/acme__greet', kind: 'symlink' },
  { gitignore: '*__*/\n', path: '.claude/skills/acme__greet', kind: 'dir' },
  // The same rule in the other two spellings a person writes it in — anchored
  // to the folder, and as a bare name matching at any depth (DOR-1947). One
  // trailing-slash case cannot tell those apart, and the answer has to be the
  // same for all three: git tracks the link.
  { gitignore: '.claude/skills/*__*/\n', path: '.claude/skills/acme__greet', kind: 'symlink' },
  { gitignore: 'acme__greet/\n', path: '.claude/skills/acme__greet', kind: 'symlink' },
  { gitignore: 'hooks.json/\n', path: '.codex/hooks.json', kind: 'file' },
  { gitignore: 'plugins/\n', path: '.dork/plugins', kind: 'dir' },
  { gitignore: '.claude/skills/*__*\n', path: '.claude/skills/acme__greet' },
  { gitignore: '.claude/skills/*__*\n', path: '.claude/skills/greet' },
  { gitignore: '.codex/hooks.json\n', path: '.codex/hooks.json' },
  { gitignore: '.codex/hooks.json\n', path: '.codex/hooks.json.dorkos-generated' },
  { gitignore: '.claude/settings.local.json\n', path: '.claude/settings.local.json' },
  // Anchoring, depth, and the bare-name rule.
  { gitignore: 'node_modules\n', path: 'packages/x/node_modules/y' },
  { gitignore: '/.dork\n', path: '.dork/plugins/acme' },
  { gitignore: '/.dork\n', path: 'x/.dork/plugins' },
  { gitignore: '.claude/**\n', path: '.claude/settings.local.json' },
  { gitignore: '**/hooks.json\n', path: '.codex/hooks.json' },
  { gitignore: '# a comment\n\n.agents/\n', path: '.agents/harness.manifest.json' },
];

describe.skipIf(!hasGit())('the matcher against real git', () => {
  it('AP-09: agrees with `git check-ignore` on every shape these paths take', () => {
    // P7 asks the matcher whether the matcher's own patterns cover a path, which
    // is self-referential about globbing. This is the outside bar: a real repo, a
    // real `.gitignore`, and git's own answer.
    for (const testCase of GIT_CASES) {
      const root = mkdtempSync(join(tmpdir(), 'harness-gitignore-git-'));
      const kind = testCase.kind ?? 'file';
      try {
        execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore', env: SEALED_GIT_ENV });
        writeFileSync(join(root, '.gitignore'), testCase.gitignore);
        // `check-ignore` reads the tree, so each leaf is staged as what it is.
        mkdirSync(join(root, kind === 'dir' ? testCase.path : dirOf(testCase.path)), {
          recursive: true,
        });
        if (kind === 'file') writeFileSync(join(root, testCase.path), '');
        if (kind === 'symlink') {
          // A link to a real directory: the shape every installed projection has.
          mkdirSync(join(root, '.agents', 'skills', 'acme__greet'), { recursive: true });
          symlinkSync('../../.agents/skills/acme__greet', join(root, testCase.path));
        }

        const ours = isPathIgnored(
          readLines(testCase.gitignore),
          testCase.path,
          kind === 'dir' ? 'dir' : 'file'
        );
        expect({ ...testCase, ignored: ours }).toEqual({
          ...testCase,
          ignored: gitSaysIgnored(root, testCase.path),
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
    // One real `git init` and one real `git check-ignore` PER CASE, so this one
    // test spawns four dozen processes: 0.6s on an idle machine, 7.8s with the
    // rest of the monorepo's suites running beside it — which is the ordinary
    // condition in this repo, and is what timed it out against the 5s default.
    // 20s leaves room for a worse load without turning into a budget that would
    // let a genuine hang sit for a minute.
  }, 20_000);
});

/** The parent directory of a repo-relative path, or `.` when it has none. */
function dirOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '.' : path.slice(0, slash);
}

/** The usable lines of a `.gitignore` body, mirroring what the module reads. */
function readLines(body: string): string[] {
  return body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

/** git's own verdict: `check-ignore -q` exits 0 for ignored, 1 for tracked. */
function gitSaysIgnored(root: string, path: string): boolean {
  try {
    execFileSync('git', ['check-ignore', '-q', '--', path], {
      cwd: root,
      stdio: 'ignore',
      env: SEALED_GIT_ENV,
    });
    return true;
  } catch {
    return false;
  }
}

/** git's own verdict on whether a directory is in a checkout at all. */
function gitSaysNoRepo(dir: string): boolean {
  try {
    execFileSync('git', ['rev-parse', '--git-dir'], {
      cwd: dir,
      stdio: 'ignore',
      env: SEALED_GIT_ENV,
    });
    return false;
  } catch {
    return true;
  }
}

describe('missingGitignoreLines', () => {
  it('AP-09: says nothing at all when the root is not a git checkout', () => {
    stageRepo({ git: false, plugin: true });
    expect(missingGitignoreLines(repo, plan())).toEqual([]);
  });

  it('AP-09: names every line a fresh repo with an installed plugin is missing', () => {
    stageRepo({ plugin: true });
    // The seeded case: nothing is ignored, so every ephemeral path is one
    // `git add .` away from a teammate's clone.
    expect(missingGitignoreLines(repo, plan())).toEqual([
      '.dork/plugins/',
      '.agents/skills/*__*',
      '.claude/skills/*__*',
    ]);
  });

  it('AP-09: does not accept a directory rule for a projection that is a link', () => {
    // Measured 2026-09-08: with `.dork/plugins/` and a `*__*` directory rule in the file, `--fix`
    // printed nothing while `git status` showed `?? .claude/skills/acme__greet`.
    // Git calls a symlink a file, so a `dir/` rule never covers one — and both
    // of these projections are symlinks.
    stageRepo({ plugin: true, gitignore: '.dork/plugins/\n*__*/\n' });

    expect(missingGitignoreLines(repo, plan())).toEqual([
      '.agents/skills/*__*',
      '.claude/skills/*__*',
    ]);

    // The same rule WITHOUT the slash does cover them, which is what says this
    // case is about the trailing slash and not about the glob beside it
    // (DOR-1947).
    stageRepo({ plugin: true, gitignore: '.dork/plugins/\n*__*\n' });
    expect(missingGitignoreLines(repo, plan())).toEqual([]);
  });

  it('AP-09: accepts a broader rule the person already wrote', () => {
    // `.claude/` covers the skill links and the settings file; nobody should be
    // told to add a narrower line for a path git already ignores.
    stageRepo({ plugin: true, hooks: true, gitignore: '.claude/\n.dork/\n' });
    expect(missingGitignoreLines(repo, plan())).toEqual([
      '.agents/skills/*__*',
      '.codex/hooks.json',
      '.codex/hooks.json.dorkos-generated',
    ]);
  });

  it('AP-09: never names a command wrapper — the plan writes a `.gitignore` beside it', () => {
    stageRepo({ plugin: true, harnesses: ['claude-code', 'opencode'] });
    const missing = missingGitignoreLines(repo, plan());
    // Both wrapper dirs are covered by the self-ignoring files the plan itself
    // writes, so a static root rule would only endanger authored command
    // namespaces beside them.
    expect(missing.filter((line) => line.includes('commands'))).toEqual([]);
    expect(missing).toContain('.claude/skills/*__*');
  });

  it('AP-09: honours the checkout root\u2019s rules for a package inside a monorepo', () => {
    // Seeded defect (DOR-1957): the gate was `.git` in the PROJECT directory, so
    // a package below the root answered "not a git checkout" and said nothing at
    // all. The root here covers the install directory and nothing else, so the
    // answer has to be the two families it does NOT cover — which is both halves
    // at once: the rule above is read, and the lines left are still named.
    stageRepo({ nest: 'packages/app', plugin: true, rootGitignore: '**/.dork/plugins/\n' });
    expect(missingGitignoreLines(repo, plan())).toEqual([
      '.agents/skills/*__*',
      '.claude/skills/*__*',
    ]);
  });
});

describe('appendGitignoreLines', () => {
  it('AP-09: appends after a blank line, preserving every existing byte', () => {
    stageRepo({ gitignore: 'node_modules/\ndist/\n' });
    appendGitignoreLines(repo, ['.dork/plugins/', '.codex/hooks.json']);
    expect(readFileSync(join(repo, '.gitignore'), 'utf8')).toBe(
      'node_modules/\ndist/\n\n# DorkOS harness sync — ephemeral projections\n.dork/plugins/\n.codex/hooks.json\n'
    );
  });

  it('AP-09: extends its own block on a second call instead of writing a second heading', () => {
    // Two calls is the ordinary case: a `--harness codex` sync and then a full
    // one, or a package installed after the first `--write-gitignore`.
    stageRepo({ gitignore: 'node_modules/\n' });
    appendGitignoreLines(repo, ['.codex/hooks.json']);
    appendGitignoreLines(repo, ['.dork/plugins/']);

    expect(readFileSync(join(repo, '.gitignore'), 'utf8')).toBe(
      'node_modules/\n\n# DorkOS harness sync — ephemeral projections\n' +
        '.codex/hooks.json\n.dork/plugins/\n'
    );
  });

  it('AP-09: does not run a final line into the header when the file has no trailing newline', () => {
    stageRepo({ gitignore: 'node_modules/' });
    appendGitignoreLines(repo, ['.dork/plugins/']);
    expect(readFileSync(join(repo, '.gitignore'), 'utf8')).toBe(
      'node_modules/\n\n# DorkOS harness sync — ephemeral projections\n.dork/plugins/\n'
    );
  });

  it('keeps a person\u2019s own lines below the block below it', () => {
    // The block ends at the first blank line, so an unrelated section a person
    // keeps at the bottom of the file stays at the bottom of the file.
    stageRepo({
      gitignore:
        '# DorkOS harness sync — ephemeral projections\n.codex/hooks.json\n\n# mine\n*.log\n',
    });

    appendGitignoreLines(repo, ['.dork/plugins/']);

    expect(readFileSync(join(repo, '.gitignore'), 'utf8')).toBe(
      '# DorkOS harness sync — ephemeral projections\n.codex/hooks.json\n.dork/plugins/\n\n# mine\n*.log\n'
    );
  });
});

describe('canonicalLayerIgnoredBy', () => {
  it('AP-15: names the root file when it ignores `.agents/`', () => {
    stageRepo({ gitignore: 'node_modules/\n.agents/\n' });
    expect(canonicalLayerIgnoredBy(repo)).toBe('.gitignore');
  });

  it('AP-15: finds the checkout when the `.git` above is a FILE, as a worktree\u2019s is', () => {
    // A linked worktree and a submodule both store a one-line file there. At the
    // project root `existsSync` always answered yes for it; two directories up,
    // nothing looked at all.
    stageRepo({
      nest: 'packages/app',
      gitAs: 'file',
      rootGitignore: 'packages/app/.agents/\n',
    });
    expect(canonicalLayerIgnoredBy(repo)).toBe('../../.gitignore');
  });

  it.skipIf(process.platform === 'win32')(
    'AP-15: walks the PHYSICAL path, as git does, so a link out of a checkout is outside it',
    () => {
      // Seeded defect (DOR-1957 review, F3): the walk-up was lexical, so a
      // project REACHED through a link inside a checkout — `packages/app` ->
      // somewhere else entirely — was handed that checkout's rules, and named a
      // `.gitignore` git will never read for it. Git resolves the physical path;
      // this asserts against git's own refusal rather than against an opinion.
      const inside = mkdtempSync(join(tmpdir(), 'harness-gitignore-inside-'));
      const outside = mkdtempSync(join(tmpdir(), 'harness-gitignore-outside-'));
      try {
        execFileSync('git', ['init', '-q'], { cwd: inside, stdio: 'ignore', env: SEALED_GIT_ENV });
        writeFileSync(join(inside, '.gitignore'), '.agents/\n');
        mkdirSync(join(inside, 'packages'), { recursive: true });
        const real = join(outside, 'real-project');
        mkdirSync(join(real, '.agents'), { recursive: true });
        const link = join(inside, 'packages', 'app');
        symlinkSync(real, link);

        // Git's own verdict, asked from the link: the physical directory is not
        // in any checkout, so there is nothing to answer with.
        expect(gitSaysNoRepo(link)).toBe(true);
        expect(gitCheckoutRoot(link)).toBeUndefined();
        expect(canonicalLayerIgnoredBy(link)).toBeUndefined();
      } finally {
        for (const d of [inside, outside]) rmSync(d, { recursive: true, force: true });
      }
    }
  );
});

/**
 * Git reads two more files of rules than the `.gitignore`s, and the audit used
 * to read neither: it told people to add lines to a tracked file for paths git
 * already ignored (DOR-2063). Every case here is checked against git's own
 * answer, in the same settings the engine reads.
 */
describe.skipIf(!hasGit())('the ignore files outside the project', () => {
  /** Every line the plugin stage needs, so an empty answer means all were read. */
  const ALL = '.dork/plugins/\n.agents/skills/*__*\n.claude/skills/*__*\n';
  const LINK = '.claude/skills/acme__greet';

  /** Stage a project in a real repository, so git can be asked too. */
  function stageRealRepo(opts: StageOptions = {}): void {
    stageRepo({ ...opts, plugin: true, git: false });
    git(checkout, 'init', '-q');
  }

  function git(cwd: string, ...args: string[]): void {
    execFileSync('git', args, { cwd, stdio: 'ignore' });
  }

  /** git's verdict in this process's own settings, which the case has set. */
  function gitIgnores(path: string): boolean {
    try {
      git(repo, 'check-ignore', '-q', '--', path);
      return true;
    } catch {
      return false;
    }
  }

  /** Make `body` the personal ignore file, at git's default place for it. */
  function stagePersonalIgnore(body: string): void {
    const config = join(dorkHome, 'config');
    writeFileAt(join(config, 'git', 'ignore'), body);
    vi.stubEnv('XDG_CONFIG_HOME', config);
  }

  it('AP-09: honours `.git/info/exclude`', () => {
    stageRealRepo();
    expect(missingGitignoreLines(repo, plan())).not.toEqual([]);

    writeFileAt(join(checkout, '.git', 'info', 'exclude'), ALL);

    expect(gitIgnores(LINK)).toBe(true);
    expect(missingGitignoreLines(repo, plan())).toEqual([]);
  });

  it('AP-09: honours the shared `info/exclude` from inside a linked worktree', () => {
    stageRealRepo();
    const main = join(dorkHome, 'main');
    mkdirSync(main);
    git(main, 'init', '-q');
    git(
      main,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.com',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'x'
    );
    const linked = join(dorkHome, 'linked');
    git(main, 'worktree', 'add', '-q', linked);
    // The staged project, standing in the linked worktree.
    rmSync(join(checkout, '.git'), { recursive: true });
    writeFileSync(join(checkout, '.git'), readFileSync(join(linked, '.git'), 'utf8'));
    expect(missingGitignoreLines(repo, plan())).not.toEqual([]);

    writeFileAt(join(main, '.git', 'info', 'exclude'), ALL);

    expect(gitIgnores(LINK)).toBe(true);
    expect(missingGitignoreLines(repo, plan())).toEqual([]);
  });

  it('AP-09: honours the personal ignore file at its default place', () => {
    stageRealRepo();
    stagePersonalIgnore(ALL);

    expect(gitIgnores(LINK)).toBe(true);
    expect(missingGitignoreLines(repo, plan())).toEqual([]);
  });

  it('AP-09: honours a `core.excludesFile` set in the global settings', () => {
    stageRealRepo();
    // The default file is not read once the setting names another.
    stagePersonalIgnore('.agents/\n');
    const mine = join(dorkHome, 'my-ignores');
    writeFileSync(mine, ALL);
    const settings = join(dorkHome, 'gitconfig');
    execFileSync('git', ['config', '--file', settings, 'core.excludesFile', mine]);
    vi.stubEnv('GIT_CONFIG_GLOBAL', settings);

    expect(gitIgnores(LINK)).toBe(true);
    expect(missingGitignoreLines(repo, plan())).toEqual([]);
    expect(gitIgnores('.agents/harness.manifest.json')).toBe(false);
    expect(canonicalLayerIgnoredBy(repo)).toBeUndefined();
  });

  it('AP-09: honours a `core.excludesFile` the repository sets, relative to its root', () => {
    stageRealRepo({ nest: 'packages/app' });
    writeFileSync(join(checkout, 'team-ignores'), ALL.replace(/^/gm, '**/').replace(/\*\*\/$/, ''));
    git(checkout, 'config', 'core.excludesFile', 'team-ignores');

    expect(gitIgnores(LINK)).toBe(true);
    expect(missingGitignoreLines(repo, plan())).toEqual([]);
  });

  it('AP-09: reads no personal file when the setting is empty', () => {
    stageRealRepo();
    stagePersonalIgnore(ALL);
    git(checkout, 'config', 'core.excludesFile', '');

    expect(gitIgnores(LINK)).toBe(false);
    expect(missingGitignoreLines(repo, plan())).not.toEqual([]);
  });

  it('AP-09: honours a `core.excludesFile` set for one linked worktree', () => {
    stageRealRepo();
    git(checkout, 'config', 'extensions.worktreeConfig', 'true');
    writeFileSync(join(checkout, 'mine'), ALL);
    git(checkout, 'config', '--worktree', 'core.excludesFile', 'mine');

    expect(gitIgnores(LINK)).toBe(true);
    expect(missingGitignoreLines(repo, plan())).toEqual([]);
  });

  it('AP-09: ignores a leftover worktree setting once worktree settings are off', () => {
    stageRealRepo();
    stagePersonalIgnore('');
    git(checkout, 'config', 'extensions.worktreeConfig', 'true');
    writeFileSync(join(checkout, 'mine'), ALL);
    git(checkout, 'config', '--worktree', 'core.excludesFile', 'mine');
    git(checkout, 'config', 'extensions.worktreeConfig', 'false');

    expect(gitIgnores(LINK)).toBe(false);
    expect(missingGitignoreLines(repo, plan())).not.toEqual([]);
  });

  it('asks about the person\u2019s settings, not the repository a git hook names', () => {
    stageRealRepo();
    stagePersonalIgnore('');
    const other = join(dorkHome, 'other');
    mkdirSync(other);
    git(other, 'init', '-q');
    writeFileSync(join(other, 'all'), ALL);
    git(other, 'config', 'core.excludesFile', join(other, 'all'));
    const staged = plan();
    vi.stubEnv('GIT_DIR', join(other, '.git'));

    expect(missingGitignoreLines(repo, staged)).not.toEqual([]);
  });

  it('sees an include that shares its line with another section', () => {
    stageRealRepo();
    stagePersonalIgnore(ALL);
    writeFileSync(join(checkout, 'more'), '[core]\n\texcludesFile = none\n');
    appendFileSync(join(checkout, '.git', 'config'), '[core][include] path = ../more\n');

    expect(gitIgnores(LINK)).toBe(false);
    expect(missingGitignoreLines(repo, plan())).not.toEqual([]);
  });

  it('assumes no personal file when the repository includes other settings', () => {
    // The included file may name another ignore file, and guessing the default
    // would hide a path git tracks.
    stageRealRepo();
    stagePersonalIgnore(ALL);
    writeFileSync(join(checkout, 'more'), '[core]\n\texcludesFile = none\n');
    git(checkout, 'config', 'include.path', '../more');

    expect(gitIgnores(LINK)).toBe(false);
    expect(missingGitignoreLines(repo, plan())).not.toEqual([]);
  });

  // Red when: one of these is read without checking what it is. The read would
  // wait for good, and the server makes it at boot (DOR-2063 review).
  it
    .skipIf(process.platform === 'win32')
    .each(['.git/config', '.git/commondir', '.git/info/exclude', '.gitignore'])(
    'is not held up by a pipe at %s',
    (name) => {
      stageRepo({ plugin: true });
      const staged = plan();
      mkdirSync(dirname(join(checkout, name)), { recursive: true });
      execFileSync('mkfifo', [join(checkout, name)]);

      expect(missingGitignoreLines(repo, staged)).not.toEqual([]);
    }
  );

  // Windows allows no such file name.
  it.skipIf(process.platform === 'win32')(
    'AP-15: never prints a control character from a file name',
    () => {
      stageRealRepo();
      const odd = join(dorkHome, 'odd\u001b[31mname');
      writeFileSync(odd, '.agents/\n');
      git(checkout, 'config', 'core.excludesFile', odd);

      expect(canonicalLayerIgnoredBy(repo)).toMatch(/odd\?\[31mname$/);
    }
  );

  it('lets a `.gitignore` overrule both, and `info/exclude` overrule the personal file', () => {
    stageRealRepo({ gitignore: '!.claude/skills/*__*\n' });
    stagePersonalIgnore(ALL);
    writeFileAt(join(checkout, '.git', 'info', 'exclude'), '!.agents/skills/*__*\n');

    expect(gitIgnores(LINK)).toBe(false);
    expect(gitIgnores('.agents/skills/acme__greet')).toBe(false);
    expect(missingGitignoreLines(repo, plan())).toEqual([
      '.agents/skills/*__*',
      '.claude/skills/*__*',
    ]);
  });

  it('AP-15: does not call the layer ignored when only its manifest is', () => {
    // What an older room worktree's `info/exclude` holds. A skill moved into
    // `.agents/skills` there is tracked, so nothing may refuse the move.
    stageRealRepo();
    writeFileAt(join(checkout, '.git', 'info', 'exclude'), '/.agents/harness.manifest.json\n');

    expect(gitIgnores('.agents/harness.manifest.json')).toBe(true);
    expect(gitIgnores('.agents/skills/mine/SKILL.md')).toBe(false);
    expect(canonicalLayerIgnoredBy(repo)).toBeUndefined();
  });

  it('AP-15: names whichever of the two hides `.agents/`', () => {
    stageRealRepo({ nest: 'packages/app' });
    stagePersonalIgnore('.agents/\n');
    expect(canonicalLayerIgnoredBy(repo)).toMatch(/config\/git\/ignore$/);

    writeFileAt(join(checkout, '.git', 'info', 'exclude'), '.agents/\n');
    expect(canonicalLayerIgnoredBy(repo)).toBe('../../.git/info/exclude');
  });
});

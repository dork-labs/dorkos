/**
 * Census: every child process the server, the CLI and the packages they run
 * start gets its environment from `childEnvironment` (DOR-5481). A start
 * whose `env:` is not a `childEnvironment(...)` call (or a listed wrapper
 * built on one) must be a row in `child-env-census.json`, with a count and a
 * reason; a start with no `env:` inherits the whole `process.env` and fails
 * unless its row says why it is safe. No `env:` may spread `process.env`.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { scanChildStarts } from './child-env-scan.js';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const census = JSON.parse(
  readFileSync(new URL('./child-env-census.json', import.meta.url), 'utf8')
) as {
  wrappers: Record<string, string>;
  sites: Record<
    string,
    { kind: string; reason: string; starts: string[]; handsProcessEnvTo?: string[] }
  >;
};

/** Where DorkOS's running code lives: the server, the CLI, and the packages they start children from. */
const ROOTS = [
  'apps/server/src',
  'packages/cli/src',
  'packages/shared/src',
  'packages/doe/src',
  'packages/browser/src',
  'packages/keep-awake/src',
];

const HELPERS = ['childEnvironment', ...Object.keys(census.wrappers)];

const GIT_RUNNER = 'apps/server/src/services/marketplace/lib/git/git-runner.ts';
const GIT_TREE = 'apps/server/src/services/marketplace/lib/git/git-tree.ts';
const PACKAGE_FETCHER = 'apps/server/src/services/marketplace/package-fetcher.ts';
const MARKETPLACE_CACHE = 'apps/server/src/services/marketplace/cache/marketplace-cache.ts';

/** Each `runGit(...)` call in a file, as `file#enclosing function: the cwd argument's text`. */
function runGitCwds(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node, fn: string): void => {
    const name = ts.isFunctionDeclaration(node) && node.name ? node.name.text : fn;
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'runGit'
    )
      found.push(`${file}#${name}: ${node.arguments[1]?.getText(source) ?? '(none)'}`);
    ts.forEachChild(node, (child) => visit(child, name));
  };
  visit(source, '(top level)');
  return found;
}

/** The source of the one function or method named `name` in a file. */
function functionText(text: string, name: string): string {
  const source = ts.createSourceFile('fixture.ts', text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) &&
      node.name?.getText(source) === name
    )
      found.push(node.getText(source));
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(found, name).toHaveLength(1);
  return found[0]!;
}

let files: string[] | undefined;
/** The census's files, listed once per run. */
function sourceFiles(): string[] {
  // Untracked files count too: a new file is a new start before it is committed.
  return (files ??= execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', ...ROOTS],
    {
      cwd: repoRoot,
      encoding: 'utf8',
    }
  )
    .split('\n')
    .filter(
      (file) =>
        /\.(ts|tsx|mts)$/.test(file) && !/(__tests__|__fixtures__)\/|\.test\.|\.d\.ts$/.test(file)
    ));
}

const texts = new Map<string, string>();
/** Each file read once per run. */
function read(file: string): string {
  let text = texts.get(file);
  if (text === undefined) texts.set(file, (text = readFileSync(`${repoRoot}${file}`, 'utf8')));
  return text;
}

const scans = new Map<string, ReturnType<typeof scanChildStarts>>();
/** One scan per file for the whole census: the tree is large. */
function scanned(file: string): ReturnType<typeof scanChildStarts> {
  let scan = scans.get(file);
  if (!scan) scans.set(file, (scan = scanChildStarts(file, read(file), HELPERS)));
  return scan;
}

describe('the child environment census', { timeout: 30_000 }, () => {
  const sites = census.sites;

  it('finds every start that skips the helper, each exactly as its row names it', () => {
    const found: Record<string, string[]> = {};
    let helperBuilt = 0;
    for (const file of sourceFiles()) {
      const text = read(file);
      if (!/child_process|node-pty|StdioClientTransport/.test(text)) continue;
      const scan = scanned(file);
      helperBuilt += scan.helperBuilt;
      if (scan.unlisted.length > 0) found[file] = scan.unlisted.map((start) => start.site).sort();
    }
    // A start swapped to another env (process.env included) no longer matches its row.
    expect(found).toEqual(
      Object.fromEntries(Object.entries(sites).map(([file, row]) => [file, [...row.starts].sort()]))
    );
    // Starts that build their env at the call. A drop means one moved off the
    // helper; a rise is a new helper-built start: update the count.
    expect(helperBuilt).toBe(55);
  });

  it('lists no start that inherits the whole process.env', () => {
    for (const [file, row] of Object.entries(sites))
      for (const start of row.starts)
        expect(start.split(' | ')[0], file).not.toMatch(/env: \(none\)$|process\.env/);
  });

  it('keeps GITHUB_TOKEN only for git on a repository DorkOS just made', () => {
    const fetchers = sourceFiles().filter((file) =>
      /childEnvironment\('git-fetch'/.test(read(file))
    );
    expect(fetchers.sort()).toEqual([
      // hardenedGitEnv: template clones and marketplace fetches into new folders.
      'apps/server/src/lib/git-safety.ts',
      // `gh auth token`, before a template download.
      'apps/server/src/services/core/agent-templates/template-downloader.ts',
    ]);
  });

  it('runs every start that keeps GITHUB_TOKEN in a folder DorkOS just made', () => {
    const starts: string[] = [];
    for (const file of sourceFiles()) {
      const text = read(file);
      if (!/child_process/.test(text)) continue;
      for (const start of scanned(file).gitFetchStarts)
        starts.push(`${file}:${start.line} cwd: ${start.cwd}`);
    }
    expect(starts.length).toBeGreaterThanOrEqual(3);
    // `fresh.cwd` from freshGitFolder(), or git-runner's `freshCwd` parameter,
    // whose every caller the next case pins.
    const accepted = (start: string): boolean =>
      /cwd: fresh\.cwd$/.test(start) || start.startsWith(`${GIT_RUNNER}:`);
    expect(starts.filter((start) => !accepted(start))).toEqual([]);
    expect(starts.filter((start) => start.startsWith(`${GIT_RUNNER}:`))).toEqual([
      expect.stringMatching(/ cwd: freshCwd$/),
    ]);
  });

  it("pins the folder every caller of git-runner's runGit passes as freshCwd", () => {
    // The runner's own start reads its parameter, so the census follows the
    // parameter to each caller rather than trusting its name.
    const calls: string[] = [];
    for (const file of sourceFiles()) {
      const text = read(file);
      if (file === GIT_RUNNER || !/from '\.{1,2}\/[^']*git-runner\.js'/.test(text)) continue;
      calls.push(...runGitCwds(file, text));
    }
    expect(calls).toEqual([
      `${GIT_TREE}#lookupRemoteRef: fresh.cwd`,
      `${GIT_TREE}#fetchTree: req.destDir`,
      `${GIT_TREE}#gitVersion: fresh.cwd`,
    ]);
    const tree = read(GIT_TREE);
    // `fresh` is a folder freshGitFolder() just made, in each function that passes it.
    for (const name of ['lookupRemoteRef', 'gitVersion'])
      expect(functionText(tree, name), name).toMatch(/const fresh = freshGitFolder\(\);/);
    // `req.destDir`: fetchTree is reached only as gitTreeSource.fetch, which the
    // package fetcher calls with the folder the cache has just made by mkdtemp.
    expect(tree.match(/\bfetchTree\(/g), 'called nowhere but its definition').toHaveLength(1);
    expect(tree).toMatch(/fetch: fetchTree,/);
    expect(sourceFiles().filter((f) => f !== GIT_TREE && /\bfetchTree\b/.test(read(f)))).toEqual(
      []
    );
    expect(read(PACKAGE_FETCHER)).toMatch(
      /materializePackage\([^)]*\(tempDir\) =>\s*this\.git\.fetch\(\{[^}]*destDir: tempDir,/
    );
    expect(read(PACKAGE_FETCHER).match(/\.git\.fetch\(/g)).toHaveLength(1);
    // gitTreeSource itself is handed only to the PackageFetcher.
    expect(sourceFiles().filter((f) => /\bgitTreeSource\b/.test(read(f)))).toEqual([
      'apps/server/src/services/marketplace/lib/git/git-tree.ts',
      PACKAGE_FETCHER, // its doc only
      'apps/server/src/startup/marketplace.ts',
    ]);
    expect(read('apps/server/src/startup/marketplace.ts')).toMatch(
      /new PackageFetcher\(\w+, gitTreeSource,/
    );
    expect(functionText(read(MARKETPLACE_CACHE), 'fetchAndPromote')).toMatch(
      /const tempDir = await mkdtemp\([^;]*;[\s\S]*commitSha = await fetch\(tempDir\);/
    );
  });

  it('lets no file with a listed start hand process.env on whole, but where its row says', () => {
    for (const [file, row] of Object.entries(sites)) {
      const handed = scanned(file).wholeEnvArguments.map((site) =>
        site.slice(site.indexOf(': ') + 2)
      );
      expect(handed, file).toEqual(row.handsProcessEnvTo ?? []);
    }
  });

  it('lets no env spread process.env, and no runtime pass it whole', () => {
    const leaks: string[] = [];
    for (const file of sourceFiles()) {
      const text = read(file);
      for (const site of scanned(file).processEnvLeaks) {
        const whole = /env:\s*process\.env\s*$/.test(site.slice(site.indexOf(':') + 1).trim());
        const runtime = /services\/runtimes\/|packages\/doe\//.test(file);
        if (!whole || runtime) leaks.push(`${file}:${site}`);
      }
    }
    expect(leaks).toEqual([]);
  });

  it('builds runtime environments only through childEnvironment', () => {
    const callers = sourceFiles().filter((file) =>
      /\b(runtimeEnvironment|projectRuntimeEnvironment)\(/.test(read(file))
    );
    expect(callers.sort()).toEqual([
      'apps/server/src/services/runtimes/shared/runtime-environment-config.ts',
      'apps/server/src/services/runtimes/shared/runtime-environment.ts',
    ]);
  });

  it('accepts a wrapper only when it builds on childEnvironment', () => {
    for (const [name, file] of Object.entries(census.wrappers)) {
      const text = read(file);
      const start = text.search(new RegExp(`export function ${name}\\(`));
      expect(start, name).toBeGreaterThan(-1);
      const body = text.slice(start, text.indexOf('\n}\n', start));
      expect(body, name).toMatch(/childEnvironment\(/);
    }
  });

  it('gives every row a kind and a reason', () => {
    for (const [file, row] of Object.entries(sites)) {
      expect(['owned', 'forwarded'], file).toContain(row.kind);
      expect(row.reason.length, file).toBeGreaterThan(20);
      expect(row.starts.length, file).toBeGreaterThan(0);
    }
  });

  it('fails a start added without the helper', () => {
    const bare = "import { spawn } from 'node:child_process';\nspawn('x', []);\n";
    expect(scanChildStarts('fixture.ts', bare, HELPERS).unlisted).toEqual([
      { line: 2, site: 'spawn env: (none)' },
    ]);
    for (const source of [
      "import { execFile as run } from 'node:child_process';\nrun('x', [], { cwd: '/' });",
      "import * as cp from 'child_process';\ncp.execSync('x', { env: process.env });",
      "import { execFile } from 'node:child_process';\nconst go = promisify(execFile);\ngo('x', []);",
      "const { exec } = await import('node:child_process');\nexec('x');",
      "import { spawn } from 'node:child_process';\nconst s = spawn as unknown;",
      "import * as pty from 'node-pty';\npty.spawn('sh', [], { env: buildEnv() });",
    ])
      expect(scanChildStarts('fixture.ts', source, HELPERS).unlisted, source).toHaveLength(1);
    const built =
      "import { spawn } from 'node:child_process';\nspawn('x', [], { env: childEnvironment('os-helper') });";
    expect(scanChildStarts('fixture.ts', built, HELPERS)).toMatchObject({
      unlisted: [],
      helperBuilt: 1,
    });
    const spread =
      "import { spawn } from 'node:child_process';\nspawn('x', [], { env: { ...process.env } });";
    expect(scanChildStarts('fixture.ts', spread, HELPERS).processEnvLeaks).toHaveLength(1);
  });

  it('fails a listed start whose env variable is pointed at process.env', () => {
    const file = 'apps/server/src/services/runtimes/claude-code/sessions/tracked-spawn.ts';
    const source = read(file);
    const before = scanChildStarts(file, source, HELPERS).unlisted.map((start) => start.site);
    expect(before.sort()).toEqual([...sites[file]!.starts].sort());
    const repointed = scanChildStarts(
      file,
      `${source}\nfunction later(env: unknown) { env = process.env; }\n`,
      HELPERS
    ).unlisted.map((start) => start.site);
    expect(repointed.sort()).not.toEqual([...sites[file]!.starts].sort());
    const handedOn = scanChildStarts(
      'apps/server/src/services/runtimes/codex/app-server/protocol/snapshot.ts',
      "import { execFileSync } from 'node:child_process';\nrun(process.env);\n",
      HELPERS
    ).wholeEnvArguments;
    expect(handedOn).toHaveLength(1);
  });

  it('fails a listed start swapped to process.env', () => {
    const file = 'apps/server/src/services/runtimes/codex/app-server/protocol/snapshot.ts';
    const source = read(file);
    const listed = "{ encoding: 'utf8', env }";
    expect(source).toContain(listed);
    const swapped = scanChildStarts(
      file,
      source.replace(listed, "{ encoding: 'utf8', env: process.env }"),
      HELPERS
    ).unlisted.map((start) => start.site);
    expect(swapped.sort()).not.toEqual([...sites[file]!.starts].sort());
    expect(swapped).toContain('execFileSync env: process.env');
  });
});

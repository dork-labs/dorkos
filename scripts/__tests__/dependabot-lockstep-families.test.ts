/**
 * Drift guard: Dependabot may never see half of a lockstep family (DOR-1644).
 *
 * A "lockstep family" here is a set of npm packages this repo can only ever
 * hold at ONE version at a time: a parent, its `-sdk` companion, and the
 * per-platform sibling binaries (`-darwin-arm64`, `-win32-x64`, …) that are
 * published at the parent's version and bundled into the packaged desktop app.
 *
 * Dependabot understands none of that. It does not read pnpm `overrides` (where
 * `@anthropic-ai/claude-agent-sdk`'s real pin lives), it does not know that a
 * `-darwin-arm64` package tracks its parent, and it does not know that
 * `@openai/codex-darwin-arm64` is an npm ALIAS of `@openai/codex` rather than a
 * package of its own. PR #1407 (2026-08-31) demonstrated all of it at once: the
 * per-platform claude-agent-sdk siblings went to 0.3.250 against a parent
 * frozen at 0.3.224, and the `@openai/codex` CLI went to 0.150.1 against an
 * `@openai/codex-sdk` still at 0.147.0.
 *
 * Both halves of that were caused by the FIX for the previous problem: the
 * `ignore` list in `.github/dependabot.yml` named three SDKs one at a time, and
 * an ignore that covers a parent but not its siblings does not stop a bump, it
 * splits one. Naming half a family is worse than naming none of it.
 *
 * WHY THIS FILE EXISTS RATHER THAN A COMMENT IN THE CONFIG. Every failure in
 * this class is quiet from the config's own side. `.github/dependabot.yml` is
 * never executed by CI, nothing type-checks it, and a wildcard tidied off one
 * entry — or a new per-platform sibling added to `apps/desktop`'s
 * `optionalDependencies` that no ignore rule covers — produces no red anywhere
 * until Dependabot next opens a group PR, days later, on someone else's watch.
 * The repo's existing guards caught the RESULT (`provision.test.ts`'s DOR-1012
 * lockstep assertion, the `packaged-runtime` job in desktop-smoke.yml) but
 * nothing caught the CAUSE, and one of them caught it too narrowly: the
 * DOR-1012 guard reads only `apps/server/package.json`, so #1407's half-bump of
 * `@openai/codex` sat undetected in `packages/cli` at 0.150.1 for days. The
 * version-parity test below is that guard widened to the whole workspace.
 *
 * NOTE FOR WHOEVER EDITS `.github/dependabot.yml` NEXT: it is in the
 * scope list that starts the `scripts-test` workflow's `harness` job
 * (scripts/scripts-test-scope.sh) precisely so this file runs on a PR that
 * touches nothing else. If you move the config, move that entry too.
 *
 * STDLIB ONLY. Like its neighbours here, this file imports nothing outside
 * `node:*` — `scripts/` has no package.json of its own, and keeping the
 * dependency surface at zero is what lets these guards run in the cheapest
 * possible job.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const dependabotConfigPath = path.join(repoRoot, '.github', 'dependabot.yml');

/**
 * The lockstep families this repo actually has, each named for its parent.
 *
 * This table is the fixture; the tests below check it against reality from both
 * directions, so it cannot quietly rot. Members are written as they appear as
 * KEYS in a package.json (which is also what a Dependabot `dependency-name`
 * pattern is matched against below), not as the packages they may alias to.
 */
const FAMILIES: Record<string, readonly string[]> = {
  // Behind the claude-code adapter boundary. The parent's real pin is the root
  // package.json's `pnpm.overrides` entry, which Dependabot cannot see at all.
  '@anthropic-ai/claude-agent-sdk': [
    '@anthropic-ai/claude-agent-sdk',
    '@anthropic-ai/claude-agent-sdk-darwin-arm64',
    '@anthropic-ai/claude-agent-sdk-win32-x64',
  ],
  // The agent SDK's peer companion (DOR-1784). A family of one, and separate
  // from the family above even though it is held in lockstep with it: it rides
  // its own version line (0.120.0 vs the parent's 0.3.224), so the two cannot
  // share the version-parity assertion below. Its real pin is a root
  // `pnpm.overrides` entry, invisible to Dependabot in exactly the way the
  // parent's is — and the override does not reach apps/desktop, whose copy
  // arrives as a peer of the agent SDK. PR #1407 split it: the spec in
  // apps/server and packages/cli went to ^0.122.0 while the override held the
  // tree at 0.120.0, and the desktop's auto-installed peer — with no spec for
  // the override to mask — resolved to 0.122.0, putting two versions in the
  // lockfile. Every importer now declares it, so this parity check is what
  // keeps the next such bump from splitting it again.
  '@anthropic-ai/sdk': ['@anthropic-ai/sdk'],
  // The CLI, its SDK companion, and two npm-aliased platform builds of the CLI.
  '@openai/codex': [
    '@openai/codex',
    '@openai/codex-sdk',
    '@openai/codex-darwin-arm64',
    '@openai/codex-win32-x64',
  ],
  // The SDK, and the two platform builds of the CLI the server's real-binary
  // tests run (optional dependencies, hash-checked in
  // runtimes/opencode/__tests__/pinned-opencode.ts). The sidecar people get is
  // provisioned at runtime from OPENCODE_PACKAGE_VERSION in
  // apps/server/src/services/runtimes/opencode/providers/provision.ts, a
  // constant rather than a manifest entry, so the parity test below cannot see
  // it; the dedicated sidecar-pin test at the end of this file holds it here.
  '@opencode-ai/sdk': ['@opencode-ai/sdk', 'opencode-darwin-arm64', 'opencode-linux-x64'],
  // NOT ignored in dependabot.yml, deliberately — see the `groups` comment
  // there. Both of these publish every platform sibling at the parent's
  // version, so their shard's catch-all group carries the whole family in one PR.
  // They are still families, and the version-parity test below still applies.
  esbuild: ['esbuild', '@esbuild/darwin-arm64', '@esbuild/win32-x64'],
  '@ngrok/ngrok': ['@ngrok/ngrok', '@ngrok/ngrok-darwin-arm64', '@ngrok/ngrok-win32-x64-msvc'],
};

/**
 * A per-platform sibling package name: `<parent>-darwin-arm64`,
 * `@scope/win32-x64-msvc`, and the rest of the npm platform-binary convention.
 */
const PLATFORM_SIBLING =
  /(?:^|[-/])(darwin|linux|win32|freebsd|android)-(arm64|x64|ia32|arm|riscv64|loong64|ppc64|s390x)(?:-(?:msvc|gnu|gnueabihf|musl))?$/;

/** One dependency declaration, kept with enough context to name it in a failure. */
interface Declaration {
  /** Where it was declared, e.g. `apps/desktop/package.json optionalDependencies`. */
  label: string;
  /** The dependency key as written in the manifest. */
  name: string;
  /** The raw specifier, e.g. `^0.28.2` or `npm:@openai/codex@0.147.0-darwin-arm64`. */
  specifier: string;
}

/**
 * Every workspace manifest path, plus the repo root.
 *
 * `pnpm-workspace.yaml` is asserted to still be `apps/*` + `packages/*` by a
 * test below rather than parsed, so a third workspace glob added later fails
 * loudly here instead of silently escaping every check in this file.
 */
function manifestPaths(): string[] {
  const dirs = ['.'];
  for (const group of ['apps', 'packages']) {
    for (const entry of readdirSync(path.join(repoRoot, group), { withFileTypes: true })) {
      if (entry.isDirectory()) dirs.push(path.join(group, entry.name));
    }
  }
  return dirs
    .map((dir) => path.join(dir, 'package.json'))
    .filter((rel) => existsSync(path.join(repoRoot, rel)));
}

/** Every dependency declared anywhere in the workspace, in every dependency block. */
function allDeclarations(): Declaration[] {
  const out: Declaration[] = [];
  for (const rel of manifestPaths()) {
    const manifest = JSON.parse(readFileSync(path.join(repoRoot, rel), 'utf8')) as Record<
      string,
      unknown
    >;
    for (const block of [
      'dependencies',
      'devDependencies',
      'optionalDependencies',
      'peerDependencies',
    ]) {
      const deps = manifest[block];
      if (typeof deps !== 'object' || deps === null) continue;
      for (const [name, specifier] of Object.entries(deps as Record<string, string>)) {
        out.push({ label: `${rel} ${block}`, name, specifier });
      }
    }
    // The root's pnpm.overrides are declarations too — and they are the ones
    // Dependabot is blind to, so they are exactly the ones worth checking.
    // Skip the selector forms (`vite@7`, `a>b`), which pin a transitive
    // resolution rather than a direct dependency of this repo.
    if (rel === 'package.json') {
      const pnpmBlock = manifest.pnpm as { overrides?: Record<string, string> } | undefined;
      for (const [name, specifier] of Object.entries(pnpmBlock?.overrides ?? {})) {
        if (name.includes('>') || name.lastIndexOf('@') > 0) continue;
        out.push({ label: 'package.json pnpm.overrides', name, specifier });
      }
    }
  }
  return out;
}

/**
 * The version a specifier resolves to for parity purposes, or `null` when it
 * carries none to compare (`workspace:*`, `*`, a git or file URL).
 *
 * Strips range operators (`^0.28.2` -> `0.28.2`), unwraps npm aliases
 * (`npm:@openai/codex@0.147.0-darwin-arm64` -> `0.147.0-darwin-arm64`) and then
 * strips the platform suffix an aliased platform build carries in its version
 * (`0.147.0-darwin-arm64` -> `0.147.0`), which is what makes an aliased sibling
 * comparable with its parent at all.
 */
function comparableVersion(specifier: string): string | null {
  let value = specifier;
  if (value.startsWith('npm:')) {
    const at = value.lastIndexOf('@');
    if (at <= 'npm:'.length) return null;
    value = value.slice(at + 1);
  }
  if (/^(workspace:|file:|link:|git|https?:)/.test(value) || value === '*' || value === '') {
    return null;
  }
  value = value.replace(/^[~^><= ]+/, '');
  value = value.replace(PLATFORM_SIBLING, '');
  return /^\d+\.\d+\.\d+/.test(value) ? value : null;
}

/** One `- dependency-name:` entry from a dependabot `ignore:` list. */
interface IgnoreEntry {
  /** The pattern, e.g. `@openai/codex*`. */
  pattern: string;
  /** `version-update:semver-*` restrictions, empty when the entry ignores everything. */
  updateTypes: string[];
}

/**
 * The `dependency-name` entries of one `ignore:` block, with the
 * `update-types` that follow each.
 *
 * A deliberately small scanner rather than a YAML dependency (see the file
 * header on the stdlib-only rule). `parseNpmEntries` below hands it the lines
 * of one entry's `ignore:` block. Tests below assert it found the entries we
 * know are there, so "the parser silently returned nothing" is itself a
 * failure rather than a pass.
 */
function parseIgnoreEntries(lines: string[]): IgnoreEntry[] {
  const entries: IgnoreEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    const match = /^\s*-\s+dependency-name:\s*'?"?([^'"\s]+)'?"?\s*$/.exec(lines[i] ?? '');
    if (!match) continue;
    const entry: IgnoreEntry = { pattern: match[1] ?? '', updateTypes: [] };
    // update-types, if present, is the next non-comment line: either an inline
    // flow sequence or a block list of `- version-update:...` items.
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j] ?? '';
      if (line.trim() === '' || line.trim().startsWith('#')) continue;
      const inline = /^\s*update-types:\s*\[(.*)\]\s*$/.exec(line);
      if (inline) {
        entry.updateTypes = (inline[1] ?? '')
          .split(',')
          .map((t) => t.trim().replace(/^['"]|['"]$/g, ''))
          .filter(Boolean);
      } else if (/^\s*update-types:\s*$/.test(line)) {
        for (let k = j + 1; k < lines.length; k++) {
          const item = /^\s*-\s*['"]?(version-update:[^'"\s]+)['"]?\s*$/.exec(lines[k] ?? '');
          if (!item) break;
          entry.updateTypes.push(item[1] ?? '');
        }
      }
      break;
    }
    entries.push(entry);
  }
  return entries;
}

/** Does a dependabot `dependency-name` pattern (with `*` wildcards) match this package? */
function patternMatches(pattern: string, name: string): boolean {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`).test(name);
}

/** One `package-ecosystem: npm` entry of `.github/dependabot.yml`: one shard. */
interface NpmEntry {
  /** The `directory:` value as written, e.g. `/apps/..`. */
  directory: string;
  /** Its `ignore:` block. */
  ignore: IgnoreEntry[];
  /** Its `allow:` items, as written. */
  allow: { pattern: string; dependencyType: string | null }[];
  /** The names under its `groups:` key. */
  groups: string[];
  /**
   * Every setting line except `directory`, `allow` and `groups`, with comments
   * and blank lines dropped: what must be the same in every shard.
   */
  shared: string[];
}

/**
 * The npm entries of `.github/dependabot.yml`, in file order.
 *
 * The same stdlib-only scanning as above: an entry runs from its
 * `  - package-ecosystem:` line to the next item of `updates:`, and a section
 * from its four-space key to the next four-space key.
 */
function parseNpmEntries(yaml: string): NpmEntry[] {
  const lines = yaml.split('\n');
  const starts = lines.flatMap((line, i) => (/^ {2}- package-ecosystem:/.test(line) ? [i] : []));
  const entries: NpmEntry[] = [];
  starts.forEach((start, n) => {
    if (!/package-ecosystem:\s*npm\s*$/.test(lines[start] ?? '')) return;
    const body = lines.slice(start + 1, starts[n + 1] ?? lines.length);
    const sections = new Map<string, string[]>();
    let key = '';
    for (const line of body) {
      const head = /^ {4}([a-z-]+):/.exec(line);
      if (head) key = head[1] ?? '';
      sections.set(key, [...(sections.get(key) ?? []), line]);
    }
    const section = (name: string) => sections.get(name) ?? [];
    const shared = [...sections.entries()]
      .filter(([name]) => !['directory', 'allow', 'groups'].includes(name))
      .flatMap(([, block]) => block)
      .map((line) => line.replace(/\s+#.*$/, '').trimEnd())
      .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'));
    entries.push({
      directory: /^ {4}directory:\s*(\S+)\s*$/.exec(section('directory')[0] ?? '')?.[1] ?? '',
      ignore: parseIgnoreEntries(section('ignore')),
      allow: section('allow').flatMap((line) => {
        const name = /dependency-name:\s*'([^']+)'/.exec(line);
        if (!name) return [];
        const type = /dependency-type:\s*([a-z]+)/.exec(line);
        return [{ pattern: name[1] ?? '', dependencyType: type?.[1] ?? null }];
      }),
      groups: section('groups').flatMap((line) => {
        const group = /^ {6}([A-Za-z0-9_-]+):\s*$/.exec(line);
        return group ? [group[1] ?? ''] : [];
      }),
      shared,
    });
  });
  return entries;
}

const declarations = allDeclarations();
const npmEntries = parseNpmEntries(readFileSync(dependabotConfigPath, 'utf8'));
// Every shard's list is the same (a test below holds them to it), so the
// family rules are checked against the first.
const ignoreEntries = npmEntries[0]?.ignore ?? [];

/**
 * The registry dependencies Dependabot checks: every manifest declaration
 * except the root overrides (which install nothing) and `workspace:` links
 * (which dependabot-core's parser skips).
 */
const directDependencies = [
  ...new Set(
    declarations
      .filter((d) => d.label !== 'package.json pnpm.overrides')
      .filter((d) => !d.specifier.startsWith('workspace:'))
      .map((d) => d.name)
  ),
].sort();

/** The npm entries (shards) whose `allow` patterns match a package name. */
function shardsOf(name: string): string[] {
  return npmEntries
    .filter((entry) => entry.allow.some((item) => patternMatches(item.pattern, name)))
    .map((entry) => entry.directory);
}

/**
 * Ignore entries that suppress a package outright, as opposed to only its
 * majors. The blanket `- dependency-name: '*'` + `version-update:semver-major`
 * entry is NOT one of these: it stops majors for everything, which says nothing
 * about whether a family travels together on a minor or patch bump — the bump
 * size every one of these families has actually broken on.
 */
const blanketIgnores = ignoreEntries.filter((entry) => entry.updateTypes.length === 0);

describe('dependabot lockstep families', () => {
  it('parses the dependabot config it is asserting against', () => {
    // Anti-vacuity: every assertion below is over `ignoreEntries`, so a scanner
    // that quietly matched nothing would make this whole file pass while
    // checking nothing at all.
    expect(ignoreEntries.length).toBeGreaterThan(0);
    expect(ignoreEntries).toContainEqual({
      pattern: '*',
      updateTypes: ['version-update:semver-major'],
    });
    expect(blanketIgnores.length).toBeGreaterThan(0);
  });

  describe('npm shards (ledger 261207-170538)', () => {
    // One npm entry for the whole workspace was one job, cancelled at about 55
    // minutes every Monday before it opened its PR. The fix is three entries
    // on the root, each allowed a third of the names. These pin the shape.

    it('has three npm entries, each a different spelling of the root', () => {
      expect(npmEntries.map((e) => e.directory)).toEqual(['/', '/apps/..', '/packages/..']);
      for (const entry of npmEntries) {
        // dependabot-core cleans the path (Pathname#cleanpath), so each runs on
        // the root; pnpm workspaces can only be updated from there.
        expect(path.posix.normalize(entry.directory), entry.directory).toBe('/');
        // `/apps/..` names a real directory on the way to the root.
        expect(existsSync(path.join(repoRoot, entry.directory)), entry.directory).toBe(true);
      }
    });

    it('gives every shard the same ignore list, schedule, cooldown, labels and PR limit', () => {
      for (const entry of npmEntries) {
        expect(entry.ignore.length, entry.directory).toBeGreaterThan(0);
        expect(entry.ignore, `${entry.directory} ignore list`).toEqual(npmEntries[0]?.ignore);
        expect(entry.shared, `${entry.directory} settings`).toEqual(npmEntries[0]?.shared);
      }
      // Anti-vacuity: the compared lines really hold the settings.
      const shared = (npmEntries[0]?.shared ?? []).join('\n');
      for (const setting of ['day: monday', 'default-days: 1', 'open-pull-requests-limit: 5']) {
        expect(shared).toContain(setting);
      }
    });

    it('gives every shard its own catch-all minor+patch group', () => {
      const groups = npmEntries.map((e) => e.groups);
      for (const g of groups) expect(g).toHaveLength(1);
      expect(new Set(groups.flat()).size).toBe(npmEntries.length);
    });

    it('allows only direct dependencies in every shard', () => {
      // `dependency-type: direct` is the default only when there is no `allow`
      // at all. An item without it would let a shard check every package in
      // the lockfile, which is the timeout all over again.
      for (const entry of npmEntries) {
        expect(entry.allow.length, entry.directory).toBeGreaterThan(0);
        const loose = entry.allow.filter((item) => item.dependencyType !== 'direct');
        expect(loose, `${entry.directory}: allow items without dependency-type: direct`).toEqual(
          []
        );
      }
    });

    it('puts every direct dependency in exactly one shard', () => {
      expect(directDependencies.length).toBeGreaterThan(200);
      const wrong = directDependencies
        .map((name) => ({ name, shards: shardsOf(name) }))
        .filter(({ shards }) => shards.length !== 1)
        .map(({ name, shards }) => `${name} -> [${shards.join(', ')}]`);
      expect(
        wrong,
        'each direct dependency must match the allow patterns of exactly one npm entry in ' +
          '.github/dependabot.yml. Add its first character (after any @) to one shard.'
      ).toEqual([]);
    });

    it('keeps every shard small enough to finish', () => {
      // About 18 s a check on the last full run; 100 is well inside the job's
      // limit. Over it, move a letter to a smaller shard.
      for (const entry of npmEntries) {
        const count = directDependencies.filter(
          (name) => shardsOf(name)[0] === entry.directory
        ).length;
        expect(count, `${entry.directory} checks ${count} dependencies`).toBeLessThanOrEqual(100);
      }
    });

    it('keeps every lockstep family inside one shard', () => {
      // A family split across shards is split across PRs, which is DOR-1644's
      // failure by another route.
      for (const [family, members] of Object.entries(FAMILIES)) {
        const shards = new Set(members.flatMap((member) => shardsOf(member)));
        expect([...shards], `${family} spans shards`).toHaveLength(1);
      }
    });
  });

  it('assumes the workspace globs this scanner was written for', () => {
    // manifestPaths() hard-codes apps/* + packages/*. If a third glob is added,
    // fail here rather than silently checking a subset of the workspace.
    // Only the `packages:` block: the file holds other settings too (a
    // `publicHoistPattern` list, for one), whose items are not workspace globs.
    // The block runs from `packages:` to the next top-level key.
    const workspace = readFileSync(path.join(repoRoot, 'pnpm-workspace.yaml'), 'utf8');
    const block = workspace.match(/^packages:\s*\n((?:(?:[ \t].*|#.*)?\n)*)/m);
    const items = block?.[1];
    if (items === undefined) {
      throw new Error('pnpm-workspace.yaml has no top-level packages: key');
    }
    const globs = [...items.matchAll(/^\s*-\s*'([^']+)'\s*$/gm)].map((m) => m[1]);
    expect(globs).toEqual(['apps/*', 'packages/*']);
  });

  it('names only families that really exist in the workspace', () => {
    for (const [family, members] of Object.entries(FAMILIES)) {
      for (const member of members) {
        const found = declarations.some((d) => d.name === member);
        expect(found, `${family}: ${member} is in the table but declared nowhere`).toBe(true);
      }
    }
  });

  it('claims every per-platform sibling package in the workspace', () => {
    // The other direction: a sibling added to apps/desktop's
    // optionalDependencies for a NEW parent must join a family here, or it
    // inherits none of the protections below.
    const claimed = new Set(Object.values(FAMILIES).flat());
    const unclaimed = [
      ...new Set(declarations.filter((d) => PLATFORM_SIBLING.test(d.name)).map((d) => `${d.name}`)),
    ].filter((name) => !claimed.has(name));
    expect(unclaimed, 'per-platform sibling packages belonging to no family in FAMILIES').toEqual(
      []
    );
  });

  it('ignores each family whole, or not at all', () => {
    // THE RULE (DOR-1644). An `ignore` entry that covers a parent but not its
    // siblings does not stop a bump — it splits one, which is how #1407 shipped
    // per-platform binaries 26 patch versions ahead of the SDK they belong to.
    for (const [family, members] of Object.entries(FAMILIES)) {
      const ignored = members.filter((member) =>
        blanketIgnores.some((entry) => patternMatches(entry.pattern, member))
      );
      const partly = ignored.length > 0 && ignored.length < members.length;
      expect(
        partly,
        `${family} is only partly ignored in .github/dependabot.yml: ` +
          `covered [${ignored.join(', ')}], uncovered ` +
          `[${members.filter((m) => !ignored.includes(m)).join(', ')}]. ` +
          `Ignore the whole family (a trailing '*' usually does it) or none of it.`
      ).toBe(false);
    }
  });

  it('holds every family at one version across every manifest', () => {
    // The DOR-1012 lockstep guard, widened from apps/server to the whole
    // workspace and to all five families. #1407's `@openai/codex` half-bump
    // survived in packages/cli precisely because the original only read one
    // manifest.
    for (const [family, members] of Object.entries(FAMILIES)) {
      const seen = new Map<string, string[]>();
      for (const decl of declarations) {
        if (!members.includes(decl.name)) continue;
        const version = comparableVersion(decl.specifier);
        if (version === null) continue;
        seen.set(version, [...(seen.get(version) ?? []), `${decl.label}: ${decl.name}`]);
      }
      expect(
        [...seen.keys()].sort(),
        `${family} is declared at more than one version: ` +
          [...seen.entries()].map(([v, where]) => `${v} (${where.join(', ')})`).join(' vs ')
      ).toHaveLength(seen.size === 0 ? 0 : 1);
    }
  });

  it('holds the opencode sidecar pin at the version the manifests declare for its SDK', () => {
    // The opencode sidecar people get (`opencode-ai`) is not a manifest
    // dependency (only the tests' two platform builds are) — it is npm-installed on demand at the version of a CONSTANT in the server's
    // source. provision.ts states the coupling in its own TSDoc ("pinned to
    // match the `@opencode-ai/sdk` already depended on by the server ... so the
    // CLI and the SDK the sidecar talks to never drift"), and that pin is
    // load-bearing three ways: it drives re-provisioning, the drift warning, and
    // the `requiredVersion` the readiness check shows the user. Nothing else in
    // the repo fails when it and the SDK disagree — every other test derives its
    // expectations FROM the constant, so they pass at any value.
    const source = readFileSync(
      path.join(repoRoot, 'apps/server/src/services/runtimes/opencode/providers/provision.ts'),
      'utf8'
    );
    const pin = /OPENCODE_PACKAGE_VERSION\s*=\s*'([^']+)'/.exec(source)?.[1];
    // Anti-vacuity: a renamed constant or a moved file must fail here rather
    // than quietly make this test compare undefined with undefined.
    expect(pin, 'OPENCODE_PACKAGE_VERSION not found in providers/provision.ts').toBeDefined();

    const declared = [
      ...new Set(
        declarations
          .filter((d) => d.name === '@opencode-ai/sdk')
          .map((d) => comparableVersion(d.specifier))
          .filter((v): v is string => v !== null)
      ),
    ];
    expect(declared, 'no manifest declares @opencode-ai/sdk — the scanner is broken').not.toEqual(
      []
    );
    expect(
      declared,
      `the opencode sidecar pin (OPENCODE_PACKAGE_VERSION = '${pin}') does not match the ` +
        `@opencode-ai/sdk version the manifests declare (${declared.join(', ')}). Bump both ` +
        `together: the sidecar binary and the SDK client that talks to it ride one version line.`
    ).toEqual([pin]);
  });

  it('declares every exact-pinned override at the version the override installs', () => {
    // OVERRIDE MASKING. An exact root override (`"lucide-react": "1.44.0"`)
    // rewrites every workspace spec for that package, so a manifest that says
    // anything else is a claim about a version nobody runs. Dependabot cannot
    // see overrides, so its group bumps move the manifests and leave the
    // override behind: #1847 shipped `lucide-react 1.44.0` in three manifests
    // over a lockfile still on 1.39.0, and #1983 repeated it with 1.47.0 in
    // five manifests over a lockfile on 1.44.0. Only EXACT overrides are held
    // to this — a range override (`hono: ^4.13.5`) is a security floor, not a
    // dedupe, and a manifest range below it is the expected shape. Peer ranges
    // are skipped too: a peer is a compatibility window a consumer satisfies,
    // not a claim about what this workspace installs.
    const exactOverrides = declarations.filter(
      (d) => d.label === 'package.json pnpm.overrides' && /^\d+\.\d+\.\d+/.test(d.specifier)
    );
    // Anti-vacuity: the dedupe pins named in contributing/dependency-overrides.md.
    expect(exactOverrides.map((d) => d.name)).toEqual(
      expect.arrayContaining(['lucide-react', '@vitejs/plugin-react', 'drizzle-orm'])
    );
    const lies: string[] = [];
    for (const override of exactOverrides) {
      for (const decl of declarations) {
        if (decl.name !== override.name || decl.label === override.label) continue;
        if (decl.label.endsWith(' peerDependencies')) continue;
        const version = comparableVersion(decl.specifier);
        if (version !== null && version !== override.specifier) {
          lies.push(`${decl.label}: ${decl.name}@${decl.specifier}`);
        }
      }
    }
    expect(
      lies,
      `these manifests declare a version the root pnpm.overrides entry replaces, so the ` +
        `lockfile installs something else. Move the override and every spec together, in ` +
        `one commit, then run pnpm install (maintaining-dependencies skill, "Override masking").`
    ).toEqual([]);
  });

  it('declares the agent SDK peer in every manifest that depends on the agent SDK', () => {
    // WHY THIS IS SEPARATE FROM THE PARITY TEST ABOVE (DOR-1784). That one
    // compares versions ACROSS the manifests that declare a package, so it is
    // blind to a manifest that declares none — which is the precise shape of
    // the bug it is here to stop. `apps/desktop` depended on the agent SDK and
    // simply never declared its `@anthropic-ai/sdk` peer; pnpm auto-installed
    // it, and auto-installed peers resolve to LATEST and cannot be steered by
    // any root override. Deleting the desktop declaration again passes every
    // other assertion in this file.
    //
    // Both sides are enumerated from the manifests rather than a remembered
    // list, so a new package that takes on the agent SDK inherits the rule.
    const manifestOf = (label: string) => label.split(' ')[0] ?? '';
    // The overrides map is not an importer — it installs nothing — so it is
    // excluded from the left side and cannot be the thing that satisfies the
    // right side either.
    const importers = new Set(
      declarations
        .filter((d) => d.label !== 'package.json pnpm.overrides')
        .filter((d) => d.name === '@anthropic-ai/claude-agent-sdk')
        .map((d) => manifestOf(d.label))
    );
    const declaresPeer = new Set(
      declarations
        .filter((d) => d.label !== 'package.json pnpm.overrides')
        .filter((d) => d.name === '@anthropic-ai/sdk')
        .map((d) => manifestOf(d.label))
    );
    // Anti-vacuity: if the scanner stopped finding the agent SDK anywhere, the
    // filter below would be empty and this test would pass while checking
    // nothing.
    expect(
      [...importers].sort(),
      'no manifest declares @anthropic-ai/claude-agent-sdk — the scanner is broken'
    ).not.toEqual([]);
    const missing = [...importers].filter((m) => !declaresPeer.has(m)).sort();
    expect(
      missing,
      `these manifests depend on @anthropic-ai/claude-agent-sdk without declaring its ` +
        `@anthropic-ai/sdk peer: [${missing.join(', ')}]. pnpm will auto-install that peer ` +
        `and resolve it to LATEST, and no root pnpm.overrides entry can redirect an ` +
        `auto-installed peer — that is exactly how two @anthropic-ai/sdk versions ended up ` +
        `in the lockfile (DOR-1784). Declare it explicitly, at the same version as everywhere else.`
    ).toEqual([]);
  });
});

/**
 * Shared fixtures for the back-merge suites: a throwaway git repository with a
 * release point P, the release commit R on it, and main moved on to B; and a
 * fake Git Data port that records its calls and reads GitHub's "tree" from the
 * same repository, so nothing reaches the network.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';
import { AGENT_NOTES_FILE, type TreeBlob } from '../backmerge-checks.ts';
import type { CommitFiles, FilesCommit, GitDataPort } from '../backmerge.ts';

/** The version every fixture releases. */
export const V = '0.142.0';
/** The repository the fixtures commit to. */
export const REPO = 'dork-labs/dorkos';
/** The commit the fake Git Data library answers with. */
export const NEW_COMMIT = 'c'.repeat(40);

/** A notes file with one note per `[name, version]`. */
export function notes(...list: [string, string][]): string {
  const body = list
    .map(
      ([name, version]) => `  {
    version: '${version}',
    name: '${name}',
    can: 'do a thing.',
    covers: [],
    areas: [],
    gate: 'always on',
  },`
    )
    .join('\n');
  return `// header\nexport const AGENT_RELEASE_NOTES: readonly AgentReleaseNote[] = [\n${body}\n];\n`;
}

const pkg = (version: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ name: 'fixture-root', version, private: true, ...extra }, null, 2) + '\n';

/** CHANGELOG.md at P and at R. */
export const CHANGELOG_P = '# Changelog\n\n## [0.141.0] - 2026-11-23\n\n- Older\n';
export const CHANGELOG_R =
  '# Changelog\n\n## [0.142.0] - 2026-11-24\n\n- Rooms remember\n\n## [0.141.0] - 2026-11-23\n\n- Older\n';

/** How {@link BackmergeRepo.build} varies the fixture. */
export interface BuildOptions {
  releaseEdit?: () => void;
  releaseMessage?: string;
  mainEdit?: () => void;
  noteAtP?: string;
}

/** A throwaway repository: P, R on branch `release`, and B, checked out detached. */
export class BackmergeRepo {
  readonly root = mkdtempSync(path.join(tmpdir(), 'backmerge-'));
  readonly dir = path.join(this.root, 'repo');
  P = '';
  R = '';
  B = '';

  constructor() {
    mkdirSync(this.dir);
    execFileSync('git', ['-C', this.dir, 'init', '-q', '-b', 'main']);
  }

  /** Run git in the repository (hooks off, a fixed identity). */
  git(...args: string[]): string {
    const flags = ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false'];
    const who = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
    return execFileSync('git', [...flags, ...who, '-C', this.dir, ...args], {
      encoding: 'utf8',
    }).trim();
  }

  /** Write a file in the checkout. */
  write(file: string, text: string | Buffer): void {
    const full = path.join(this.dir, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  }

  private commit(message: string): string {
    this.git('add', '-A');
    this.git('commit', '-qm', message);
    return this.git('rev-parse', 'HEAD');
  }

  /** P on main; R = the release commit on P; B = main after P with a new note and fragment. */
  build(options: BuildOptions = {}): void {
    this.write('VERSION', '0.141.0\n');
    this.write('package.json', pkg('0.141.0', { engines: { node: '>=24' } }));
    this.write('packages/cli/package.json', pkg('0.141.0'));
    this.write('CHANGELOG.md', CHANGELOG_P);
    this.write('changelog/unreleased/a.md', '---\ncategory: added\n---\n\nRooms remember\n');
    this.write('changelog/unreleased/b.md', '---\ncategory: fixed\n---\n\nA fix\n');
    this.write('src/x.ts', 'export const x = 1;\n');
    this.write(AGENT_NOTES_FILE, notes(['Old', '0.133.0'], ['Shipped', options.noteAtP ?? 'next']));
    this.P = this.commit('feat(x): the release point');

    this.git('checkout', '-q', '-b', 'release');
    this.write('VERSION', `${V}\n`);
    this.write('package.json', pkg(V, { engines: { node: '>=24' } }));
    this.write('packages/cli/package.json', pkg(V));
    this.write('CHANGELOG.md', CHANGELOG_R);
    rmSync(path.join(this.dir, 'changelog/unreleased/a.md'));
    rmSync(path.join(this.dir, 'changelog/unreleased/b.md'));
    options.releaseEdit?.();
    this.R = this.commit(options.releaseMessage ?? `chore(release): v${V}`);

    this.git('checkout', '-q', 'main');
    this.write('src/x.ts', 'export const x = 2;\n');
    this.write('changelog/unreleased/c.md', '---\ncategory: added\n---\n\nAfter the cut\n');
    this.write(
      AGENT_NOTES_FILE,
      notes(['Old', '0.133.0'], ['Shipped', options.noteAtP ?? 'next'], ['After the cut', 'next'])
    );
    options.mainEdit?.();
    this.B = this.commit('feat(y): main moves on');
    this.git('checkout', '-q', '--detach', this.B);
  }

  /** GitHub's tree for a commit, as the library would hand it to checkTree. */
  treeOf(rev: string): Map<string, TreeBlob> {
    const map = new Map<string, TreeBlob>();
    for (const line of this.git('ls-tree', '-r', rev).split('\n')) {
      const match = /^(\d{6}) blob ([0-9a-f]{40})\t(.+)$/.exec(line);
      if (match) map.set(match[3]!, { mode: match[1]!, sha: match[2]! });
    }
    return map;
  }

  /** Delete the temp directory. */
  cleanup(): void {
    rmSync(this.root, { recursive: true, force: true });
  }
}

/** What {@link fakePort} can be told to answer. */
export interface FakePortOptions {
  existing?: { sha: string; parent: string; tree: string };
  resultTree?: string;
  blobs?: Map<string, TreeBlob>;
  branchPattern?: RegExp;
}

/** A fake port: refs listing, commit reads, and a commitFiles that records. */
export function fakePort(repo: BackmergeRepo, options: FakePortOptions = {}) {
  const calls: { method: string; path: string }[] = [];
  const commits: FilesCommit[] = [];
  const near = { ref: `refs/heads/release-backmerge/v${V}0`, object: { sha: 'd'.repeat(40) } };
  const gh: GitDataPort['gh'] = async (method, p) => {
    calls.push({ method, path: p });
    if (p.includes('/git/matching-refs/heads/'))
      return options.existing
        ? [
            near,
            { ref: `refs/heads/release-backmerge/v${V}`, object: { sha: options.existing.sha } },
          ]
        : [near];
    if (options.existing && p.endsWith(`/git/commits/${options.existing.sha}`))
      return {
        sha: options.existing.sha,
        parents: [{ sha: options.existing.parent }],
        tree: { sha: options.existing.tree },
      };
    throw new Error(`unexpected ${method} ${p}`);
  };
  const commitFiles: CommitFiles = vi.fn(async (_gh, c, checkTree) => {
    commits.push(c);
    checkTree?.(options.blobs ?? repo.treeOf(c.parent));
    return {
      commit: NEW_COMMIT,
      tree: options.resultTree ?? repo.git('write-tree'),
      ref: `refs/heads/${c.branch}`,
    };
  });
  const port: GitDataPort = {
    gh,
    commitFiles,
    ...(options.branchPattern ? { branchPattern: options.branchPattern } : {}),
  };
  return { port, calls, commits, commitFiles };
}

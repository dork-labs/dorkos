/**
 * The copy maker's folder half (DOR-5405, spec `publish-and-share` §5.2):
 * every kind of file §5.2 names is left out with its exact reason and the rest
 * is kept, through the real protected-files check wired as startup wires it,
 * on a real folder. Security's six notes each have a case here or in
 * `core/__tests__/config-publishing-limits-migration.test.ts` (note 6's schema).
 */
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { registerPublishCopyCheck } from '../../../startup/publishing/publishing-copy.js';
import { setProtectedAccountRoots } from '../../core/protected-paths/protected-path-roots.js';
import { holdsKeyLikeText } from '../content-scan.js';
import { sameFolder } from '../copy-state.js';
import { checkPathsForPublish, setPublishProtectedCheck, walkFolderForPublish } from '../index.js';
import { nameRefusal } from '../name-rules.js';
import { pathRefusal, readCheckedFile } from '../read-file.js';
import type { PublishCopyFailure, PublishCopyList } from '../index.js';

const LIMITS = { versionBytes: 1_000_000, versionFiles: 100 };
/** A protected-files test that protects nothing, for reading one file. */
const NONE_PROTECTED = (): boolean => false;
const IS_POSIX = process.platform !== 'win32';
/** Built in pieces so no scanner reads this file as holding a key. */
const PEM_BLOCK = `-----BEGIN ${'PRIVATE'} KEY-----\nAAAA\n-----END ${'PRIVATE'} KEY-----\n`;

let base: string;
let site: string;
let dorkHome: string;

/** Write a file under a folder, making its folders. */
async function put(root: string, rel: string, body: string | Buffer = 'x'): Promise<void> {
  const file = path.join(root, ...rel.split('/'));
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, body);
}

/** The list, or a failed test naming the refusal. */
function listOf(result: PublishCopyList | PublishCopyFailure): PublishCopyList {
  if (!result.ok) throw new Error(`expected a list, got ${JSON.stringify(result)}`);
  return result;
}

/** Each left-out path with its reason. */
function reasons(list: PublishCopyList): Record<string, string> {
  return Object.fromEntries(list.leftOut.map((entry) => [entry.path, entry.reason]));
}

beforeAll(async () => {
  setProtectedAccountRoots(() => []);
  registerPublishCopyCheck();
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'publish-copy-')));
  site = path.join(base, 'site');
  dorkHome = path.join(base, 'dork-home');
  await fs.mkdir(dorkHome);
  // Links and pipes need a POSIX system; the walk's suites skip on Windows.
  if (!IS_POSIX) return;
  await put(
    site,
    'index.html',
    '<script src="https://cdn.example.test/lib.js?key=made-up"></script>' +
      '<link rel="stylesheet" href="//fonts.example.test/a.css"><a href="https://example.test/">x</a>'
  );
  await put(site, 'style.css', 'body { color: black; }');
  for (const rel of ['.env', 'sub/.ENV', 'deploy.pem', 'keys/Deploy.PEM']) await put(site, rel);
  await put(site, 'config/credentials.json', '{}');
  await put(site, 'credentials');
  await put(site, 'app.js.map', '{}');
  await put(site, '.git/HEAD', 'ref: refs/heads/main');
  await put(site, 'node_modules/x.js');
  await put(site, '_dorkos/x.html');
  await put(site, 'notes.docx');
  await put(site, 'leak.js', `const made = 1;\n${PEM_BLOCK}`);
  await put(site, 'page.txt');
  await fs.link(path.join(site, 'page.txt'), path.join(site, 'page-copy.txt'));
  await fs.symlink(path.join(site, 'deploy.pem'), path.join(site, 'key-link.txt'));
  await put(base, 'outside/secret.txt', 'outside');
  await fs.symlink(path.join(base, 'outside'), path.join(site, 'linked-folder'));
  execFileSync('mkfifo', [path.join(site, 'pipe.txt')]);
});

afterAll(async () => {
  await fs.rm(base, { recursive: true, force: true });
});

describe.skipIf(!IS_POSIX)('walkFolderForPublish', () => {
  it('leaves out every kind of file §5.2 names, with its reason, and keeps the rest', async () => {
    const list = listOf(
      await walkFolderForPublish({ root: site, dorkHome, limits: LIMITS, kind: 'web_files' })
    );
    expect(list.files.map((file) => [file.path, file.contentType])).toEqual([
      ['index.html', 'text/html; charset=utf-8'],
      ['style.css', 'text/css; charset=utf-8'],
    ]);
    expect(reasons(list)).toEqual({
      // The protected list is asked before the name rules, case-blind, at any depth.
      '.env': 'protected',
      'sub/.ENV': 'protected',
      'deploy.pem': 'protected',
      'keys/Deploy.PEM': 'protected',
      'config/credentials.json': 'protected',
      // Only the contract's secret-name rules know a bare `credentials`.
      credentials: 'secret_name',
      'leak.js': 'secret_content',
      'key-link.txt': 'symlink',
      'linked-folder': 'symlink',
      'page.txt': 'hard_link',
      'page-copy.txt': 'hard_link',
      // A pipe is refused from lstat, never opened: opening one can hang.
      'pipe.txt': 'not_regular_file',
      '.git': 'hidden_or_tool',
      node_modules: 'hidden_or_tool',
      '_dorkos/x.html': 'reserved_name',
      'app.js.map': 'source_map',
      'notes.docx': 'not_web_file',
    });
    expect(list.leftOut.find((entry) => entry.path === 'leak.js')?.words).toBe(
      'holds what looks like a key'
    );
    // The key's text, and an outside address's query, appear nowhere in the answer.
    const text = JSON.stringify({ ...list, files: list.files.map((file) => file.path) });
    expect(text).not.toContain('PRIVATE KEY');
    expect(text).not.toContain('made-up');
    expect(list.warnings).toEqual([
      'index.html loads from https://cdn.example.test, outside the page.',
      'index.html loads from //fonts.example.test, outside the page.',
    ]);
    expect(list.fileCount).toBe(2);
    expect(list.totalBytes).toBe(list.files.reduce((sum, file) => sum + file.size, 0));
  });

  it('keeps one digest across two walks, and a new one after an edit', async () => {
    const mini = path.join(base, 'mini');
    await put(mini, 'index.html', '<p>made up</p>');
    await put(mini, 'a.css', 'p {}');
    const walk = async () =>
      listOf(
        await walkFolderForPublish({ root: mini, dorkHome, limits: LIMITS, kind: 'web_files' })
      ).digest;
    const first = await walk();
    expect(await walk()).toBe(first);
    await put(mini, 'a.css', 'p { margin: 0; }');
    expect(await walk()).not.toBe(first);
  });

  it('needs index.html at the top for web files, and not for a doc', async () => {
    const folder = path.join(base, 'no-index');
    await put(folder, 'readme.md', '# Made up');
    await put(folder, 'picture.png', 'png');
    const opts = { root: folder, dorkHome, limits: LIMITS };
    expect(await walkFolderForPublish({ ...opts, kind: 'web_files' })).toEqual({
      ok: false,
      code: 'not_publishable',
      reason: 'no_index_file',
    });
    const doc = listOf(await walkFolderForPublish({ ...opts, kind: 'doc' }));
    expect(doc.files.map((file) => file.path)).toEqual(['picture.png', 'readme.md']);
  });

  it('answers not_found alike for a missing root, a linked root and a root written with ..', async () => {
    const roots = [
      path.join(base, 'missing'),
      path.join(site, 'linked-folder'),
      `${site}/../outside`,
    ];
    for (const root of roots) {
      expect(await walkFolderForPublish({ root, dorkHome, limits: LIMITS, kind: 'doc' })).toEqual({
        ok: false,
        code: 'not_found',
      });
    }
  });

  it('counts bytes while reading and never goes above the service maximum', async () => {
    const big = path.join(base, 'big');
    await put(big, 'index.html', '<p>big</p>');
    await put(big, 'blob.txt', Buffer.alloc(1_000_001, 0x61));
    // A config past the service maximum is clamped to it, not obeyed.
    const limits = { versionBytes: 50_000_000, versionFiles: 100_000 };
    expect(await walkFolderForPublish({ root: big, dorkHome, limits, kind: 'web_files' })).toEqual({
      ok: false,
      code: 'publish_limit',
      limit: 'version_bytes',
      max: 1_000_000,
    });
    const oneFile = { versionBytes: 1_000_000, versionFiles: 1 };
    expect(
      await walkFolderForPublish({ root: site, dorkHome, limits: oneFile, kind: 'web_files' })
    ).toEqual({ ok: false, code: 'publish_limit', limit: 'version_files', max: 1 });
  });

  it('keeps the real data folder protected when the caller names another one', async () => {
    const realData = path.join(base, 'real-data');
    await put(realData, 'index.html', '<p>made up</p>');
    await put(realData, 'config.json', '{}');
    vi.stubEnv('DORK_HOME', realData);
    try {
      const list = listOf(
        await walkFolderForPublish({ root: realData, dorkHome, limits: LIMITS, kind: 'web_files' })
      );
      expect(reasons(list)).toEqual({ 'config.json': 'protected' });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("leaves out alone a name a link can't reach, instead of refusing the folder", async () => {
    const folder = path.join(base, 'bad-names');
    await put(folder, 'index.html', '<p>made up</p>');
    // Over the contract's 512 characters, each name well under a disk's 255.
    const long = `${'d'.repeat(200)}/${'e'.repeat(200)}/${'f'.repeat(120)}.css`;
    const bad = ['a#b.css', 'why?.css', 'tab\there.css', long];
    for (const rel of bad) await put(folder, rel);
    const list = listOf(
      await walkFolderForPublish({ root: folder, dorkHome, limits: LIMITS, kind: 'web_files' })
    );
    expect(list.files.map((file) => file.path)).toEqual(['index.html']);
    expect(reasons(list)).toEqual(Object.fromEntries(bad.map((rel) => [rel, 'bad_name'])));
  });

  it('fails closed: with no protected check handed in, every file is protected', async () => {
    const closed = path.join(base, 'closed');
    await put(closed, 'index.html', '<p>made up</p>');
    await put(closed, 'a.css', 'p {}');
    setPublishProtectedCheck(undefined);
    try {
      const list = listOf(
        await walkFolderForPublish({ root: closed, dorkHome, limits: LIMITS, kind: 'doc' })
      );
      expect(list.files).toEqual([]);
      expect(new Set(list.leftOut.map((entry) => entry.reason))).toEqual(new Set(['protected']));
    } finally {
      registerPublishCopyCheck();
    }
  });
});

describe.skipIf(!IS_POSIX)('checkPathsForPublish', () => {
  it('rejects an absolute path or a .. before any other check, even under a missing root', async () => {
    for (const bad of ['../x', '/etc/hosts', 'a/../b', 'a//b']) {
      expect(
        await checkPathsForPublish({
          root: path.join(base, 'missing'),
          paths: ['style.css', bad],
          dorkHome,
          limits: LIMITS,
        })
      ).toEqual({ ok: false, code: 'not_publishable', reason: 'path_invalid', path: bad });
    }
  });

  it('runs every listed file through the same rules, and never follows a link out', async () => {
    const list = listOf(
      await checkPathsForPublish({
        root: site,
        paths: [
          'style.css',
          'app.js.map',
          'linked-folder/secret.txt',
          'node_modules/x.js',
          'leak.js',
        ],
        dorkHome,
        limits: LIMITS,
      })
    );
    expect(list.files.map((file) => file.path)).toEqual(['style.css']);
    expect(reasons(list)).toEqual({
      'app.js.map': 'source_map',
      'linked-folder/secret.txt': 'symlink',
      'node_modules/x.js': 'hidden_or_tool',
      'leak.js': 'secret_content',
    });
    const missing = { root: site, paths: ['gone.css'], dorkHome, limits: LIMITS };
    expect(await checkPathsForPublish(missing)).toEqual({ ok: false, code: 'not_found' });
  });
});

describe('the rules under the walk', () => {
  it.each([
    ['.ENV', 'secret_name'],
    ['keys/Deploy.PEM', 'secret_name'],
    // KELVIN SIGN, which lower-cases to a plain k. Every rule is ASCII today, so
    // NFC changes no answer here; it is defence for a rule that is not.
    ['deploy.Key', 'secret_name'],
    ['Résumé.KEY'.normalize('NFD'), 'secret_name'],
    ['APP.JS.MAP', 'source_map'],
    ['NODE_MODULES/x.js', 'hidden_or_tool'],
    ['_DORKOS/x.html', 'reserved_name'],
    ['notes.DOCX', 'not_web_file'],
    ['INDEX.HTML', null],
  ])('%s by name: %s', (rel, reason) => {
    expect(nameRefusal(rel, false)).toBe(reason);
  });

  it.each([
    ['a PEM private key', PEM_BLOCK],
    ['an AWS access key id', `id=${'AKIA'}${'ABCDEFGHIJKLMNOP'}`],
    ['a GitHub token', `${'gh'}p_${'a'.repeat(36)}`],
    ['a GitHub fine-grained token', `${'github'}_pat_${'a'.repeat(30)}`],
    ['an Anthropic key', `${'sk-'}ant-${'a'.repeat(30)}`],
    ['a Slack token', `${'xo'}xb-${'1'.repeat(12)}`],
  ])('finds %s in a file', (_kind, text) => {
    expect(holdsKeyLikeText(Buffer.from(`made up\n${text}\n`))).toBe(true);
  });

  it('finds nothing in ordinary text', () => {
    expect(holdsKeyLikeText(Buffer.from('BEGIN the akia ghp sk-ant page'))).toBe(false);
  });

  it('leaves out a file swapped between the check and the read', async () => {
    const folder = path.join(base, 'swap');
    await put(folder, 'a.txt', 'first');
    const checked = await fs.lstat(path.join(folder, 'a.txt'), { bigint: true });
    await put(folder, 'b.txt', 'second');
    await fs.rename(path.join(folder, 'b.txt'), path.join(folder, 'a.txt'));
    expect(await readCheckedFile(path.join(folder, 'a.txt'), checked, 100, NONE_PROTECTED)).toEqual(
      {
        kind: 'left_out',
        reason: 'not_regular_file',
      }
    );
  });
});

describe.skipIf(!IS_POSIX)('reading one file the walk checked', () => {
  /** A folder holding `sub/a.txt`, and what `lstat` said of the file. */
  async function oneFile(name: string, body = 'first') {
    const folder = path.join(base, name);
    await put(folder, 'sub/a.txt', body);
    const file = path.join(folder, 'sub', 'a.txt');
    return { folder, file, checked: await fs.lstat(file, { bigint: true }) };
  }

  it('leaves out a file whose folder became a link out of the root after the walk', async () => {
    const { folder, file, checked } = await oneFile('race-folder');
    const away = path.join(base, 'race-away');
    await fs.rename(path.join(folder, 'sub'), away);
    await fs.symlink(away, path.join(folder, 'sub'));
    // The same inode, one link, a regular file: only its real path tells.
    expect(await readCheckedFile(file, checked, 100, NONE_PROTECTED)).toEqual({
      kind: 'left_out',
      reason: 'symlink',
    });
  });

  it('leaves out a path that no longer names the opened file', async () => {
    const one = await oneFile('named-one');
    const two = await oneFile('named-two');
    expect(await pathRefusal(two.file, one.checked)).toBe('not_regular_file');
    expect(await pathRefusal(one.file, one.checked)).toBeNull();
  });

  it('asks the protected list again of the verified path', async () => {
    const { file, checked } = await oneFile('late-protected');
    expect(await readCheckedFile(file, checked, 100, () => true)).toEqual({
      kind: 'left_out',
      reason: 'protected',
    });
  });

  it('refuses a root swapped between its lstat and its real path', async () => {
    const [a, b] = [path.join(base, 'root-a'), path.join(base, 'root-b')];
    await fs.mkdir(a);
    await fs.mkdir(b);
    const first = await fs.lstat(a, { bigint: true });
    expect(await sameFolder(first, b)).toBeNull();
    expect(await sameFolder(first, a)).toBe(a);
  });

  it('opens a pipe renamed into place without hanging, and leaves it out', async () => {
    const { folder, file, checked } = await oneFile('late-pipe');
    execFileSync('mkfifo', [path.join(folder, 'pipe')]);
    await fs.rename(path.join(folder, 'pipe'), file);
    expect(await readCheckedFile(file, checked, 100, NONE_PROTECTED)).toEqual({
      kind: 'left_out',
      reason: 'not_regular_file',
    });
  });

  it('leaves out a file that gained a second name after the check', async () => {
    const { folder, file, checked } = await oneFile('late-link');
    await fs.link(file, path.join(folder, 'second.txt'));
    expect(await readCheckedFile(file, checked, 100, NONE_PROTECTED)).toEqual({
      kind: 'left_out',
      reason: 'hard_link',
    });
  });

  it('counts bytes while reading a file that grew on the same inode', async () => {
    const { file, checked } = await oneFile('late-growth', 'x');
    await fs.appendFile(file, 'y'.repeat(200));
    expect(await readCheckedFile(file, checked, 100, NONE_PROTECTED)).toEqual({
      kind: 'over_budget',
    });
  });
});

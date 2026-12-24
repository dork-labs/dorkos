/**
 * Project-slug parity with the Claude Agent SDK (DOR-782).
 *
 * A session's transcript lives at `{claudeRoot}/projects/{slug}/`, where the
 * SDK computes `slug` from the working directory. DorkOS has to compute the
 * SAME string or it reads an empty directory and silently cold-starts a session
 * that already exists. These pin each clause of the SDK's algorithm, read from
 * the shipped bundle at 0.3.177 (`sdk.mjs`: `So`/`My`/`a6`, `Di = 200`):
 *
 *   slug(cwd) = replaceNonAlnum(NFC(realpath(resolve(cwd))))
 *   ...truncated to 200 chars + '-' + base36(|hash|) past that,
 *   where hash is `h = (h << 5) - h + charCodeAt(i) | 0` seeded at 0 over the
 *   CANONICAL PATH, not over the replaced string.
 *
 * Since 0.3.339 a second cut applies on Linux when the account folder's
 * filesystem refuses a 144-character name (an encrypted home): past 143 the
 * slug keeps 126 characters plus `-` and 16 hex of sha256(canonical path).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { lstatSync } from 'fs';
import { mkdtemp, mkdir, symlink, rm } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';

// The filesystem is the edge: only an encrypted Linux home refuses a 144-character
// name, which no developer Mac can stage, so `lstatSync` is the one thing faked.
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, lstatSync: vi.fn(actual.lstatSync) };
});

import {
  projectSlug,
  slugForCanonicalPath,
  canonicalizeCwd,
  subtreeSlugScope,
  claudeTranscriptPath,
} from '../project-slug.js';

describe('slugForCanonicalPath', () => {
  it('replaces every non-alphanumeric character with a dash', () => {
    expect(slugForCanonicalPath('/Users/foo/my-vault')).toBe('-Users-foo-my-vault');
    expect(slugForCanonicalPath('/Users/foo/Obsidian Repo')).toBe('-Users-foo-Obsidian-Repo');
    expect(slugForCanonicalPath('/Users/foo/.Trash/project')).toBe('-Users-foo--Trash-project');
    expect(slugForCanonicalPath('/Users/foo/my project (v2)')).toBe('-Users-foo-my-project--v2-');
  });

  it('leaves a 200-character slug untruncated (the boundary is inclusive)', () => {
    const exactly200 = `/${'a'.repeat(199)}`;
    const slug = slugForCanonicalPath(exactly200);
    expect(slug).toHaveLength(200);
    expect(slug).not.toContain('--');
  });

  it('truncates past 200 and appends the base36 hash of the ORIGINAL path', () => {
    // The hash was matched byte for byte against a real directory the CLI
    // named under ~/Library/Caches/claude-cli-nodejs (it names them with this
    // same function). This path is a made-up stand-in of the same shape, and
    // its expected slug was worked out by a separate implementation of the
    // hash, not by this code. It pins WHICH string is hashed, not merely that
    // a hash is appended — hashing the REPLACED string gives `vphygf` and the
    // TRUNCATED replaced string gives `f0l8ml`, both of which would point
    // nowhere.
    const original =
      '/private/tmp/claude-501/-Users-kai-example-Keep-dork-os-dorkos/8f471865-b48d-40bd-ae62-4c177a6ff269/scratchpad/rv669/apps/e2e/.temp/fixtures/run-3e0bd670/room-agent-9f272b2e-4a04-4ea4-9e21-6a3df6eb6f5b';

    const slug = slugForCanonicalPath(original);
    expect(slug).toHaveLength(206);
    expect(slug).toBe(
      '-private-tmp-claude-501--Users-kai-example-Keep-dork-os-dorkos-8f471865-b48d-40bd-ae62-4c177a6ff269-scratchpad-rv669-apps-e2e--temp-fixtures-run-3e0bd670-room-agent-9f272b2e-4a04-4ea4-9e21-6a3df6eb6f5-z22cy'
    );
  });

  it('replaces a precomposed accent whole, leaving no base letter behind', () => {
    // Why the normalization form changes the ANSWER, not just the bytes: NFC's
    // single `é` is one non-alphanumeric character, so the slug keeps `caf`.
    // NFD is `e` + a combining accent, so the base letter survives the character
    // class and the slug keeps `cafe`. Two different directories.
    expect(slugForCanonicalPath('/Users/f/café'.normalize('NFC'))).toBe('-Users-f-caf-');
    expect(slugForCanonicalPath('/Users/f/café'.normalize('NFD'))).toBe('-Users-f-cafe-');
  });
});

describe('slugForCanonicalPath on a filesystem that refuses long names', () => {
  // Every expected slug below was computed by the SDK's OWN function text, lifted
  // out of the shipped 0.3.357 `sdk.mjs` and run with its gate forced on — not by
  // this module. The made-up path has a non-ASCII letter, so it also pins that
  // the hash is taken over the UTF-8 bytes of the canonical path.
  const longPath =
    '/home/kai/work/example-company/monorepo/packages/a-rather-long-package-name/src/features/some-deeply-nested-feature/components/also-nested/café/x';
  const platform = process.platform;
  let root: string;

  /** Make the account folder's filesystem behave like an encrypted Linux home. */
  const refuseLongNames = () =>
    vi.mocked(lstatSync).mockImplementation(() => {
      throw Object.assign(new Error('name too long'), { code: 'ENAMETOOLONG' });
    });

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'slug-short-'));
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform });
    vi.mocked(lstatSync).mockRestore();
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /** A fresh account folder per case, because the probe is remembered per folder. */
  const account = async (name: string) => {
    const dir = path.join(root, name);
    await mkdir(path.join(dir, 'projects'), { recursive: true });
    return dir;
  };

  it('cuts a long slug to 143 characters on Linux when the account folder refuses long names', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    refuseLongNames();
    const dir = await account('linux-cut');

    const slug = slugForCanonicalPath(longPath, dir);
    expect(slug).toBe(
      '-home-kai-work-example-company-monorepo-packages-a-rather-long-package-name-src-features-some-deeply-nested-feature-components-ca179f72b16c1180'
    );
    expect(slug).toHaveLength(143);
    // The probe asks the account's own projects folder, as the SDK does.
    expect(lstatSync).toHaveBeenCalledWith(path.join(dir, 'projects', 'x'.repeat(144)));
  });

  it('keeps 143 characters whole and cuts 144, after the 200 cut when both apply', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    refuseLongNames();
    const dir = await account('linux-boundary');

    expect(slugForCanonicalPath(`/${'a'.repeat(142)}`, dir)).toBe(`-${'a'.repeat(142)}`);
    expect(slugForCanonicalPath(`/${'a'.repeat(143)}`, dir)).toBe(
      `-${'a'.repeat(125)}-48dad6ef4faae6b9`
    );
    expect(slugForCanonicalPath(`/${'a'.repeat(250)}`, dir)).toBe(
      `-${'a'.repeat(125)}-46d5fa800bd560df`
    );
  });

  it('leaves the slug alone on Linux when the filesystem takes long names', async () => {
    // The real probe on a normal filesystem: the 144-character name is simply
    // missing, which is not ENAMETOOLONG, so nothing changes.
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const dir = await account('linux-roomy');

    expect(slugForCanonicalPath(longPath, dir)).toBe(longPath.replace(/[^a-zA-Z0-9]/g, '-'));
  });

  it('leaves the slug alone off Linux, and when no account folder is named', async () => {
    refuseLongNames();
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    const dir = await account('darwin');
    const unchanged = longPath.replace(/[^a-zA-Z0-9]/g, '-');

    expect(slugForCanonicalPath(longPath, dir)).toBe(unchanged);
    Object.defineProperty(process, 'platform', { value: 'linux' });
    expect(slugForCanonicalPath(longPath)).toBe(unchanged);
  });

  it('puts the transcript path for the account under the cut slug', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    refuseLongNames();
    const dir = await account('linux-transcript');

    expect(claudeTranscriptPath(dir, `/${'a'.repeat(143)}`, 's-1')).toBe(
      path.join(dir, 'projects', `-${'a'.repeat(125)}-48dad6ef4faae6b9`, 's-1.jsonl')
    );
  });
});

describe('canonicalizeCwd', () => {
  let root: string;
  let realDir: string;
  let linkDir: string;

  beforeAll(async () => {
    // realpath() the tmp root itself: macOS /tmp is a symlink to /private/tmp,
    // which is precisely the divergence under test — the fixture must not
    // accidentally encode it.
    root = await mkdtemp(path.join(tmpdir(), 'slug-'));
    realDir = path.join(root, 'real-project');
    linkDir = path.join(root, 'linked-project');
    await mkdir(realDir, { recursive: true });
    await symlink(realDir, linkDir, 'dir');
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('resolves a symlinked working directory to its real path', () => {
    // The failure this closes: an agent run from a symlinked checkout wrote its
    // transcript under the REAL path's slug, while DorkOS looked under the
    // link's — an empty directory, so the session silently cold-started.
    expect(canonicalizeCwd(linkDir)).toBe(canonicalizeCwd(realDir));
    expect(projectSlug(linkDir)).toBe(projectSlug(realDir));
    expect(canonicalizeCwd(linkDir)).not.toBe(linkDir);
  });

  it('falls back to the resolved path when the directory is gone', () => {
    // A deleted (or not-yet-created) cwd must still produce the slug the SDK
    // would produce, not throw: the SDK swallows the realpath failure the same way.
    const missing = path.join(root, 'never-existed');
    expect(canonicalizeCwd(missing)).toBe(path.resolve(missing));
    expect(projectSlug(missing)).toBe(slugForCanonicalPath(path.resolve(missing)));
  });

  it('resolves a relative path against the process cwd', () => {
    expect(canonicalizeCwd('.')).toBe(canonicalizeCwd(process.cwd()));
  });

  it('folds decomposed Unicode to NFC on macOS ONLY, matching the SDK gate', () => {
    // The SDK gates this on `process.platform === "darwin"` because HFS+/APFS
    // hand back decomposed names. Normalizing everywhere would rewrite a path
    // the SDK leaves alone, so parity means mirroring the gate, not the intent.
    const decomposed = path.join(root, 'cafe\u0301');
    const canonical = canonicalizeCwd(decomposed);
    if (process.platform === 'darwin') {
      expect(canonical).toBe(path.resolve(decomposed).normalize('NFC'));
      expect(canonical.normalize('NFD')).not.toBe(canonical);
    } else {
      expect(canonical).toBe(path.resolve(decomposed));
    }
  });
});

describe('subtreeSlugScope', () => {
  /**
   * A directory that does not exist slugs lexically (the SDK's own fallback),
   * so these cases can name paths without staging them — the scope is a
   * question about NAMES, and the realpath clause has its own coverage above.
   */
  const scope = subtreeSlugScope('/work/project');

  it('accepts the project’s own transcript directory', () => {
    expect(scope(projectSlug('/work/project'))).toBe(true);
  });

  it('accepts the directory of every folder inside the project', () => {
    expect(scope(projectSlug('/work/project/packages'))).toBe(true);
    expect(scope(projectSlug('/work/project/packages/api/src'))).toBe(true);
  });

  it('rejects directories that cannot hold one of this project’s sessions', () => {
    expect(scope(projectSlug('/work'))).toBe(false);
    expect(scope(projectSlug('/elsewhere/other'))).toBe(false);
    expect(scope(projectSlug('/work/projectile'))).toBe(false);
  });

  it('over-selects a lookalike sibling rather than risk missing a subfolder', () => {
    // `/work/project-2` slugs to the project's slug plus `-2`, and no rule over
    // NAMES can tell that apart from a `2` folder inside the project. Being
    // WRONG here costs one directory read; being wrong the other way loses
    // sessions, which is why the membership predicate — not this scope — has
    // the final say (DOR-1550).
    expect(scope(projectSlug('/work/project-2'))).toBe(true);
  });

  it('accepts every directory when the project’s own slug is truncated', () => {
    // Past 200 characters the SDK appends a hash of the whole path, and a
    // subfolder's hash is not its project's — so the two names diverge at the
    // cut and prefix reasoning stops holding. Reading everything is slower;
    // trusting the prefix would silently lose the subtree.
    const long = `/${'a'.repeat(250)}`;
    const wide = subtreeSlugScope(long);
    expect(projectSlug(`${long}/api`).startsWith(`${projectSlug(long)}-`)).toBe(false);
    expect(wide(projectSlug(`${long}/api`))).toBe(true);
    expect(wide('-something-else-entirely')).toBe(true);
  });

  it('accepts every directory on Linux once a subfolder’s slug could take the 143 cut', () => {
    // The 143 cut keeps 126 characters, so a project slug past 126 no longer
    // survives whole inside its subfolders' cut names.
    const platform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    try {
      expect(subtreeSlugScope(`/${'a'.repeat(125)}`)('-elsewhere')).toBe(false);
      expect(subtreeSlugScope(`/${'a'.repeat(126)}`)('-elsewhere')).toBe(true);
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
    }
  });
});

describe('claudeTranscriptPath', () => {
  it('is the account’s projects folder, the folder’s slug and the session id', () => {
    expect(claudeTranscriptPath('/accounts/work', '/p', 's-1')).toBe(
      '/accounts/work/projects/-p/s-1.jsonl'
    );
    expect(claudeTranscriptPath(null, '/p', 's-1')).toBeNull();
  });
});

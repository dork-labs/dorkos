/**
 * @vitest-environment node
 *
 * On Linux, Codex holds the folders above each exact deny key in place for a
 * command. Each match of a deny glob gets its own exact key beside the glob,
 * and a start whose matches can't all be named refuses. Made-up files only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codexVendoredRg, ripgrepScanner, type DeepGlobScanner } from '../policy/deep-glob-rg.js';
import { resetBackgroundScans, settleBackgroundScans } from '../policy/deep-glob-scan.js';
import { codexGlobLiteral } from '../policy/codex-path-keys.js';
import { CodexHiddenPathsUnheldError } from '../policy/full-start-hidden-paths.js';
import {
  MAX_LINUX_GLOB_MATCHES,
  withLinuxGlobMatches,
  type LinuxGlobMatchOptions,
} from '../policy/linux-glob-matches.js';

let root: string;
let base: string;

beforeEach(() => {
  resetBackgroundScans();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-linux-globs-')));
  base = path.join(root, 'desk');
  fs.mkdirSync(base);
});
afterEach(async () => {
  await settleBackgroundScans();
  resetBackgroundScans();
  fs.rmSync(root, { recursive: true, force: true });
});

/** A scanner answering from fixed results, recording each base it was asked to scan. */
function fakeScanner(
  files: string[] | null,
  later: () => Promise<string[] | null> = () => Promise.resolve(files)
) {
  const asked: string[] = [];
  const scanner: DeepGlobScanner = {
    files: (scanBase) => {
      asked.push(scanBase);
      return files;
    },
    filesLater: (scanBase) => {
      asked.push(scanBase);
      return later();
    },
    trackedNpmrc: () => new Set(),
    watch: () => ({ close: () => undefined }),
  };
  return { scanner, asked };
}

const run = (
  entries: Record<string, 'read' | 'deny'>,
  scanner: DeepGlobScanner,
  options: Partial<LinuxGlobMatchOptions> = {}
) => withLinuxGlobMatches(entries, { writable: 'working', working: [base], scanner, ...options });

describe('withLinuxGlobMatches', () => {
  it('adds an exact key for a deep match two folders below the base and keeps the glob', async () => {
    const glob = `${base}/**/*.pem`;
    const { scanner } = fakeScanner([`${base}/a/b/site.pem`]);
    expect(await run({ [glob]: 'deny' }, scanner)).toEqual({
      [glob]: 'deny',
      [`${base}/a/b/site.pem`]: 'deny',
    });
  });

  it('names the matching folder of a folder pattern', async () => {
    const entries = { [`${base}/**/.ssh`]: 'deny', [`${base}/**/.ssh/**`]: 'deny' } as const;
    const { scanner } = fakeScanner([`${base}/a/.ssh/id_test`]);
    expect(await run(entries, scanner)).toEqual({ ...entries, [`${base}/a/.ssh`]: 'deny' });
  });

  it('lists a shallow glob’s folder, read as written when its name holds glob characters', async () => {
    const odd = path.join(base, 'site [old]');
    fs.mkdirSync(odd);
    for (const name of ['.claude.json', '.claude.json.old', 'notes.txt'])
      fs.writeFileSync(path.join(odd, name), 'made-up');
    const glob = `${codexGlobLiteral(odd)}/.claude.json*`;
    const out = await run({ [glob]: 'deny' }, fakeScanner([]).scanner);
    expect(out).toEqual({
      [glob]: 'deny',
      [`${odd}/.claude.json`]: 'deny',
      [`${odd}/.claude.json.old`]: 'deny',
    });
  });

  it('names a link that matches by its real path, and skips one that leads nowhere', async () => {
    const shared = path.join(root, 'shared');
    fs.mkdirSync(shared);
    fs.writeFileSync(path.join(shared, 'site.txt'), 'made-up');
    fs.mkdirSync(path.join(base, 'a'));
    fs.symlinkSync(path.join(shared, 'site.txt'), path.join(base, 'a', 'site.pem'));
    fs.symlinkSync(path.join(root, 'gone'), path.join(base, 'a', 'gone.pem'));
    fs.symlinkSync(path.join(shared, 'site.txt'), path.join(base, '.claude.json'));
    const deep = `${base}/**/*.pem`;
    const shallow = `${base}/.claude.json*`;
    const { scanner } = fakeScanner([`${base}/a/site.pem`, `${base}/a/gone.pem`]);
    expect(await run({ [deep]: 'deny', [shallow]: 'deny' }, scanner)).toEqual({
      [deep]: 'deny',
      [shallow]: 'deny',
      [path.join(shared, 'site.txt')]: 'deny',
    });
  });

  it.skipIf(process.platform !== 'linux' || !codexVendoredRg())(
    'the Linux scan lists a link that matches, and skips what the scan skips',
    () => {
      fs.mkdirSync(path.join(base, 'a', 'node_modules'), { recursive: true });
      fs.writeFileSync(path.join(base, 'a', 'real.pem'), 'made-up');
      fs.symlinkSync(path.join(base, 'a', 'real.pem'), path.join(base, 'a', 'link.pem'));
      fs.symlinkSync(
        path.join(base, 'a', 'real.pem'),
        path.join(base, 'a', 'node_modules', 'x.pem')
      );
      const found = ripgrepScanner.files(base, ['**/*.pem', '!**/node_modules/**']);
      expect(found?.sort()).toEqual([`${base}/a/link.pem`, `${base}/a/real.pem`]);
    }
  );

  it.skipIf(process.platform !== 'linux' || !codexVendoredRg())(
    'DOR-3781: protects an empty settings folder before its first file, including nested projects',
    async () => {
      const folder = path.join(base, '..nested', '.opencode');
      fs.mkdirSync(folder, { recursive: true });
      fs.mkdirSync(path.join(base, 'other'));
      fs.mkdirSync(path.join(base, 'node_modules', '.opencode'), { recursive: true });
      const entries = {
        [`${base}/**/.opencode`]: 'deny',
        [`${base}/**/.opencode/**`]: 'deny',
      } as const;
      expect(await run(entries, ripgrepScanner)).toEqual({ ...entries, [folder]: 'deny' });
    }
  );

  it.skipIf(process.platform !== 'linux')(
    'protects empty settings in a folder moved into a watched home',
    async () => {
      const other = path.join(root, 'home');
      fs.mkdirSync(other);
      const { scanner } = fakeScanner([]);
      let changed!: (name: string) => void;
      scanner.watch = (_base, listener) => {
        changed = listener.change;
        return { close: () => undefined };
      };
      const entries = {
        [`${other}/**/.opencode`]: 'deny',
        [`${other}/**/.opencode/**`]: 'deny',
      } as const;
      const profile = () => run(entries, scanner, { writable: 'everywhere' });
      expect(await profile()).toEqual(entries);
      const folder = path.join(other, 'new', '.opencode');
      fs.mkdirSync(folder, { recursive: true });
      const direct = path.join(root, 'direct');
      const nested = path.join(root, 'nested');
      fs.mkdirSync(direct);
      fs.mkdirSync(nested);
      fs.mkdirSync(path.join(other, 'new', 'child'));
      fs.symlinkSync(direct, path.join(other, '.opencode'));
      fs.symlinkSync(nested, path.join(other, 'new', 'child', '.opencode'));
      changed('.opencode');
      changed('new');
      expect(await profile()).toEqual({
        ...entries,
        [folder]: 'deny',
        [direct]: 'deny',
        [nested]: 'deny',
      });
    }
  );

  it('leaves a node_modules match to its glob alone', async () => {
    const glob = `${base}/**/*.pem`;
    const { scanner } = fakeScanner([`${base}/node_modules/pkg/test.pem`]);
    expect(await run({ [glob]: 'deny' }, scanner)).toEqual({ [glob]: 'deny' });
  });

  it('scans nothing at none, and only working bases at working', async () => {
    const other = path.join(root, 'home');
    fs.mkdirSync(other);
    const entries = { [`${other}/**/*.pem`]: 'deny' } as const;
    const { scanner, asked } = fakeScanner([`${other}/a/site.pem`]);
    expect(await run({ [`${base}/**/*.pem`]: 'deny' }, scanner, { writable: 'none' })).toEqual({
      [`${base}/**/*.pem`]: 'deny',
    });
    expect(await run(entries, scanner)).toEqual(entries);
    expect(asked).toEqual([]);
  });

  it('waits for a background base at everywhere, then names its matches', async () => {
    const other = path.join(root, 'home');
    fs.mkdirSync(other);
    const glob = `${other}/**/*.pem`;
    let land!: (files: string[]) => void;
    const { scanner } = fakeScanner(null, () => new Promise((resolve) => (land = resolve)));
    const out = run({ [glob]: 'deny' }, scanner, { writable: 'everywhere' });
    await Promise.resolve();
    land([`${other}/a/site.pem`]);
    expect(await out).toEqual({ [glob]: 'deny', [`${other}/a/site.pem`]: 'deny' });
  });

  it('refuses at everywhere when a background base is still not ready', async () => {
    const other = path.join(root, 'home');
    fs.mkdirSync(other);
    let land!: (files: null) => void;
    const { scanner } = fakeScanner(null, () => new Promise((resolve) => (land = resolve)));
    const out = run({ [`${other}/**/*.pem`]: 'deny' }, scanner, {
      writable: 'everywhere',
      waitMs: 5,
    });
    await expect(out).rejects.toMatchObject({ paths: [other], atFull: true });
    await expect(out).rejects.toBeInstanceOf(CodexHiddenPathsUnheldError);
    land(null);
  });

  it('names nothing for a base that went away while it was scanned', async () => {
    const other = path.join(root, 'home');
    fs.mkdirSync(other);
    const { scanner } = fakeScanner(null, async () => {
      fs.rmSync(other, { recursive: true });
      return null;
    });
    const glob = `${other}/**/*.pem`;
    expect(await run({ [glob]: 'deny' }, scanner, { writable: 'everywhere' })).toEqual({
      [glob]: 'deny',
    });
  });

  it('refuses when a working base’s scan fails', async () => {
    const out = run({ [`${base}/**/*.pem`]: 'deny' }, fakeScanner(null).scanner);
    await expect(out).rejects.toMatchObject({ paths: [base], atFull: false });
  });

  it('refuses past the cap of exact keys', async () => {
    const files = Array.from(
      { length: MAX_LINUX_GLOB_MATCHES + 1 },
      (_, i) => `${base}/f${i}/site.pem`
    );
    const out = run({ [`${base}/**/*.pem`]: 'deny' }, fakeScanner(files).scanner);
    await expect(out).rejects.toBeInstanceOf(CodexHiddenPathsUnheldError);
  });
});

/**
 * @vitest-environment node
 *
 * On Linux at Full, every way a base can be left with no result to vouch for
 * refuses the start, one row each; and what a result names: a match spelled
 * with a backslash, a link inside a matching folder, and a folder made since
 * the last scan. Made-up files only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  codexVendoredRg,
  ripgrepScanner,
  type DeepGlobScanner,
  type DeepGlobWatchListener,
} from '../policy/deep-glob-rg.js';
import {
  BACKGROUND_RESULT_MAX_AGE_MS,
  MAX_FOLDER_WALK,
  YOUNG_FOLDER_MS,
  resetBackgroundScans,
  settleBackgroundScans,
} from '../policy/deep-glob-scan.js';
import { CodexHiddenPathsUnheldError } from '../policy/full-start-hidden-paths.js';
import { withLinuxGlobMatches } from '../policy/linux-glob-matches.js';

let root: string;
let home: string;
/** Folders a row shut by their mode bits, opened again before clean-up. */
const shut: string[] = [];

beforeEach(() => {
  resetBackgroundScans();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-linux-vouch-')));
  home = path.join(root, 'home');
  fs.mkdirSync(home);
});
afterEach(async () => {
  await settleBackgroundScans();
  resetBackgroundScans();
  for (const dir of shut.splice(0)) fs.chmodSync(dir, 0o700);
  fs.rmSync(root, { recursive: true, force: true });
});

/** Shut a folder by its mode bits, as its owner may. */
function shutFolder(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.chmodSync(dir, 0o000);
  shut.push(dir);
}

/** Mode bits don't shut anything out of a process running as root. */
const asRoot = process.getuid?.() === 0;

/**
 * A scanner whose background scans answer from `later` in turn (the last one
 * repeats), and whose watch hands its listener to the row.
 */
function fake(
  options: { later?: Array<string[] | null>; noWatch?: boolean; missesNewFolders?: boolean } = {}
) {
  const later = [...(options.later ?? [[]])];
  const watched: { listener?: DeepGlobWatchListener } = {};
  const scanner: DeepGlobScanner = {
    files: () => null,
    filesLater: async () => (later.length > 1 ? later.shift()! : later[0]!),
    trackedNpmrc: () => new Set(),
    watch: (_base, listener) => {
      if (options.noWatch) return null;
      watched.listener = listener;
      return { close: () => undefined };
    },
    missesNewFolders: options.missesNewFolders,
  };
  return { scanner, watched };
}

/** A render at Full, at the time `now` says. */
const atFull = (
  entries: Record<string, 'read' | 'deny'>,
  scanner: DeepGlobScanner,
  now: () => number = Date.now
) =>
  withLinuxGlobMatches(entries, { writable: 'everywhere', working: [], scanner, now, waitMs: 50 });

/** The start refuses at Full, naming `base`. */
async function refuses(out: Promise<unknown>, base: string): Promise<void> {
  await expect(out).rejects.toBeInstanceOf(CodexHiddenPathsUnheldError);
  await expect(out).rejects.toMatchObject({ paths: [base], atFull: true });
}

const pem = () => ({ [`${home}/**/*.pem`]: 'deny' }) as Record<string, 'read' | 'deny'>;

describe('a base with no result to vouch for refuses at Full', () => {
  it.skipIf(asRoot)('a base this process can’t look at', async () => {
    const base = path.join(root, 'locked', 'inner');
    fs.mkdirSync(base, { recursive: true });
    shutFolder(path.dirname(base));
    await refuses(atFull({ [`${base}/**/*.pem`]: 'deny' }, fake().scanner), base);
  });

  it.skipIf(asRoot)('a base it can’t list for a name in it', async () => {
    shutFolder(home);
    await refuses(atFull({ [`${home}/.claude.json*`]: 'deny' }, fake().scanner), home);
  });

  it('a scan that failed, timed out or met a folder the person shut', async () => {
    await refuses(atFull(pem(), fake({ later: [null] }).scanner), home);
  });

  it('a watch that could not start', async () => {
    await refuses(atFull(pem(), fake({ noWatch: true }).scanner), home);
  });

  it.each([
    { how: 'stopped working', lose: (l: DeepGlobWatchListener) => l.fail() },
    { how: 'could not say what changed', lose: (l: DeepGlobWatchListener) => l.change(null) },
    {
      how: 'saw more changes than it may hold',
      lose: (l: DeepGlobWatchListener) => {
        for (let at = 0; at <= 20_000; at += 1) l.change(`f${at}`);
      },
    },
  ])('a watch that $how', async ({ lose }) => {
    const { scanner, watched } = fake({ later: [[], null] });
    expect(await atFull(pem(), scanner)).toEqual(pem());
    lose(watched.listener!);
    await refuses(atFull(pem(), scanner), home);
  });

  it('a changed folder too big to look through', async () => {
    const { scanner, watched } = fake({ later: [[], null] });
    expect(await atFull(pem(), scanner)).toEqual(pem());
    const big = path.join(home, 'big');
    fs.mkdirSync(big);
    for (let at = 0; at <= MAX_FOLDER_WALK; at += 1) fs.writeFileSync(path.join(big, `f${at}`), '');
    watched.listener!.change('big');
    await refuses(atFull(pem(), scanner), home);
  });

  it.skipIf(asRoot)('a changed folder the person shut', async () => {
    const { scanner, watched } = fake({ later: [[], null] });
    expect(await atFull(pem(), scanner)).toEqual(pem());
    shutFolder(path.join(home, 'mine'));
    watched.listener!.change('mine');
    await refuses(atFull(pem(), scanner), home);
  });

  it('a result past its age', async () => {
    let clock = 0;
    const { scanner } = fake({ later: [[], null] });
    expect(await atFull(pem(), scanner, () => clock)).toEqual(pem());
    clock = BACKGROUND_RESULT_MAX_AGE_MS + 1;
    await refuses(
      atFull(pem(), scanner, () => clock),
      home
    );
  });

  it('a result that skipped a folder this render no longer hides whole', async () => {
    const { scanner } = fake({ later: [[], null] });
    const withVault = { ...pem(), [`${home}/vault`]: 'deny' } as const;
    expect(await atFull(withVault, scanner)).toEqual(withVault);
    await refuses(atFull(pem(), scanner), home);
  });
});

describe('what a result names on Linux', () => {
  it('a match with a backslash in its path, exactly', async () => {
    const odd = `${home}/a\\b/site.pem`;
    expect(await atFull(pem(), fake({ later: [[odd]] }).scanner)).toEqual({
      ...pem(),
      [odd]: 'deny',
    });
  });

  it('a link inside a matching folder, by its real path', async () => {
    const elsewhere = path.join(root, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.writeFileSync(path.join(elsewhere, 'id_test'), 'made-up');
    const ssh = path.join(home, 'a', '.ssh');
    fs.mkdirSync(ssh, { recursive: true });
    fs.symlinkSync(path.join(elsewhere, 'id_test'), path.join(ssh, 'id_test'));
    const entries = { [`${home}/**/.ssh`]: 'deny', [`${home}/**/.ssh/**`]: 'deny' } as const;
    const { scanner } = fake({ later: [[path.join(ssh, 'id_test')]] });
    expect(await atFull(entries, scanner)).toEqual({
      ...entries,
      [ssh]: 'deny',
      [path.join(elsewhere, 'id_test')]: 'deny',
    });
  });

  it.skipIf(process.platform !== 'linux' || !codexVendoredRg())(
    'the Linux scan lists a link inside a matching folder',
    () => {
      const ssh = path.join(home, 'a', '.ssh');
      fs.mkdirSync(ssh, { recursive: true });
      fs.writeFileSync(path.join(root, 'id_test'), 'made-up');
      fs.symlinkSync(path.join(root, 'id_test'), path.join(ssh, 'id_test'));
      expect(ripgrepScanner.files(home, ['**/.ssh/**'])).toContain(path.join(ssh, 'id_test'));
    }
  );

  it.each([
    { misses: true, found: true },
    { misses: false, found: false },
  ])(
    'a file made in a new folder with no change of its own (watch may miss it: $misses)',
    async ({ misses, found }) => {
      let clock = 0;
      const now = () => clock;
      const { scanner, watched } = fake({ missesNewFolders: misses });
      expect(await atFull(pem(), scanner, now)).toEqual(pem());
      const made = path.join(home, 'new');
      fs.mkdirSync(made);
      watched.listener!.change('new');
      clock = 1_000;
      expect(await atFull(pem(), scanner, now)).toEqual(pem());
      fs.writeFileSync(path.join(made, 'site.pem'), 'made-up');
      clock = 2_000;
      const named = { ...pem(), [path.join(made, 'site.pem')]: 'deny' };
      expect(await atFull(pem(), scanner, now)).toEqual(found ? named : pem());
      // Old enough: looked through one last time, then no more.
      clock = 1_000 + YOUNG_FOLDER_MS;
      await atFull(pem(), scanner, now);
      fs.writeFileSync(path.join(made, 'late.pem'), 'made-up');
      clock = 2_000 + YOUNG_FOLDER_MS;
      expect(await atFull(pem(), scanner, now)).toEqual(found ? named : pem());
    }
  );
});

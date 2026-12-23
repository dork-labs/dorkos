/**
 * @vitest-environment node
 *
 * The skip against the glob matcher Codex 0.180 uses on Linux. Codex walks
 * each scan root in process with `ignore::overrides::OverrideBuilder`, each
 * glob anchored to the root as `/{glob}` (codex-rs `linux-sandbox/src/bwrap.rs`,
 * `glob_files`). Codex's vendored `rg` builds its `--glob` list with the same
 * builder, so running it from the scan root with the same anchored globs
 * matches the same files. Made-up files only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { codexVendoredRg } from '../policy/deep-glob-rg.js';
import { codexScanRoot, keepScansOutOfHiddenFolders } from '../policy/hidden-folder-scans.js';

const rg = codexVendoredRg();
const GLOB = /[*?[\]{}]/;

let root: string;
let home: string;
let backups: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-hidden-rg-')));
  home = path.join(root, 'home');
  backups = path.join(home, '.claude', 'backups');
  for (const file of [
    '.claude.json',
    '.claude/backups/.claude.json.backup.1',
    '.claude/backups/deep/.env',
    '.claude/projects/x/backups/.claude.json.backup.2',
    'backups/.claude.json.backup.3',
    'code/some-repo/.claude/backups/.claude.json.backup.4',
  ]) {
    fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
    fs.writeFileSync(path.join(home, file), '{}');
  }
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** Every file Codex 0.180 would match for these keys' globs. */
function matched(keys: Record<string, string>): string[] {
  const byRoot = new Map<string, string[]>();
  for (const key of Object.keys(keys).sort()) {
    if (!GLOB.test(key)) continue;
    const scanRoot = codexScanRoot(key)!;
    byRoot.set(scanRoot, [...(byRoot.get(scanRoot) ?? []), key.slice(scanRoot.length + 1)]);
  }
  const files: string[] = [];
  for (const [scanRoot, globs] of byRoot) {
    if (!fs.existsSync(scanRoot)) continue;
    let out = '';
    try {
      out = execFileSync(
        rg!,
        [
          '--no-config',
          '--files',
          '--hidden',
          '--no-ignore',
          ...globs.flatMap((glob) => ['--glob', `/${glob}`]),
          '--',
          '.',
        ],
        { cwd: scanRoot, encoding: 'utf8' }
      );
    } catch (error) {
      const failure = error as { status?: number; stderr?: string };
      if (failure.status !== 1 || failure.stderr) throw error;
    }
    for (const line of out.split('\n').filter(Boolean)) files.push(path.join(scanRoot, line));
  }
  return [...new Set(files)].sort();
}

/** Whether a literal `deny` key in `keys` covers this file. */
function deniedWhole(keys: Record<string, string>, file: string): boolean {
  return Object.entries(keys).some(
    ([key, access]) => access === 'deny' && !GLOB.test(key) && file.startsWith(`${key}/`)
  );
}

describe.skipIf(rg === null)('the skip with Codex 0.180’s glob matcher', () => {
  const profile = () => ({
    [`${home}/**/.claude.json*`]: 'deny' as const,
    [`${home}/.claude.json*`]: 'deny' as const,
    [`${home}/.claude/.credentials*`]: 'deny' as const,
    [`${backups}/**/.env`]: 'deny' as const,
    [backups]: 'deny' as const,
  });

  it('leaves every match outside the hidden folder masked', () => {
    const before = matched(profile());
    const result = keepScansOutOfHiddenFolders(profile(), [], 'linux');
    const after = matched(result);
    expect(before).toContain(path.join(backups, 'deep', '.env'));
    for (const file of before) {
      if (after.includes(file)) continue;
      // Only a file the hidden folder's own deny still covers may lose its glob.
      expect(deniedWhole(result, file)).toBe(true);
    }
    for (const other of [
      path.join(home, '.claude.json'),
      path.join(home, '.claude', 'projects', 'x', 'backups', '.claude.json.backup.2'),
      path.join(home, 'backups', '.claude.json.backup.3'),
      path.join(home, 'code', 'some-repo', '.claude', 'backups', '.claude.json.backup.4'),
    ])
      expect(after).toContain(other);
  });

  // Why the 0.163 `!` keys are gone (#59711): anchored, a leading `!` is a
  // literal name, so such a key keeps nothing out of the walk.
  it('excludes nothing with a `!`-led key', () => {
    const hidden = path.join(backups, '.claude.json.backup.1');
    const withKey = { ...profile(), [`${home}/![/]${backups.slice(1)}`]: 'deny' as const };
    expect(matched(withKey)).toContain(hidden);
  });

  it('keeps a copy of the home path under home masked', () => {
    const copy = path.join(home, 'chain', home.slice(1), '.claude', 'backups', '.claude.json.b5');
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.writeFileSync(copy, '{}');
    expect(matched(keepScansOutOfHiddenFolders(profile(), [], 'linux'))).toContain(copy);
  });
});

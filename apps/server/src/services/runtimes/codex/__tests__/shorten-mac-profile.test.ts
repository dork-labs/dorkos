import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_PATTERN_BYTES, patternBytes } from '../policy/codex-path-keys.js';
import { explicitDenyKeys } from '../policy/expand-deep-globs.js';
import { foldGlobs, shortenMacProfile } from '../policy/shorten-mac-profile.js';
import {
  CodexProfileTooLongError,
  MAX_PROFILE_BYTES,
  macProfileBytes,
  refuseLongMacProfile,
} from '../policy/mac-profile-size.js';
import { coveredBy, seatbeltPattern } from './fixtures/codex-seatbelt-glob.js';

/** The kinds of glob DorkOS renders for one folder: deep names, nested ones, folders, odd characters. */
const globsOf = (base: string) => [
  ...['.env', '*.pem', 'id_made_up', 'a,b.txt', '*made-up*.json', 'x[[]y].txt'].map(
    (name) => `${base}/**/${name}`
  ),
  ...['.tool/config.toml', '.kit/add-ons', '.kit/add-ons/**', '.open', '.open/**'].map(
    (name) => `${base}/**/${name}`
  ),
  `${base}/desk [[]old]/**/.env`,
  `${base}/state*.db*`,
  `${base}/.state.*.tmp`,
  `${base}/plain.txt`,
  `${base}/plain.txt/**`,
  `${base}/w{1,2}.txt`,
];

/** Paths on, in, above and beside every match. */
const pathsOf = (base: string) =>
  [
    '.env',
    '.env.example',
    'key.pem',
    'key.pem.pub',
    'id_made_up',
    'a,b.txt',
    'a',
    'b.txt',
    'my-made-up-1.json',
    'x[y].txt',
    'xy.txt',
    '.tool',
    '.tool/config.toml',
    '.tool/config.toml/in',
    '.tool/other.toml',
    '.kit',
    '.kit/add-ons',
    '.kit/add-ons/p/run.js',
    '.open',
    '.open/in/side',
    'desk [old]/.env',
    'state1.db-wal',
    '.state.9.tmp',
    'plain.txt',
    'plain.txt/in',
    'w1.txt',
    'w3.txt',
  ].flatMap((name) => [`${base}/${name}`, `${base}/deep/er/${name}`, `${base}/${name}/under`]);

describe('a folded list covers the same paths', () => {
  it('for many agents, with fewer keys, each under the limit', () => {
    const bases = Array.from({ length: 40 }, (_, i) => `/probe/agents/agent-${i}.x`);
    const plain = bases.flatMap(globsOf);
    const folded = foldGlobs(plain);
    const before = coveredBy(plain);
    const after = coveredBy(folded);
    const probes = [...bases.flatMap(pathsOf), ...pathsOf('/probe/agents'), ...bases, '/probe'];
    expect(probes.filter((file) => before(file) !== after(file))).toEqual([]);
    expect(probes.filter(before).length).toBeGreaterThan(1_000);
    expect(folded.length).toBeLessThan(plain.length / 2);
    for (const key of folded) expect(patternBytes(key)).toBeLessThanOrEqual(MAX_PATTERN_BYTES);
  });

  it('splits a choice that would pass the limit, and never counts a pattern short', () => {
    const keys = Array.from({ length: 200 }, (_, i) => `/probe/it's+~"é"/**/made-up-${i}.txt`);
    const folded = foldGlobs(keys);
    expect(folded.length).toBeGreaterThan(1);
    for (const key of folded) {
      const written = Buffer.byteLength(seatbeltPattern(key).replaceAll('"', '\\"'));
      expect(written).toBeLessThanOrEqual(patternBytes(key));
      expect(written).toBeLessThanOrEqual(MAX_PATTERN_BYTES);
    }
    const covered = coveredBy(folded);
    expect(keys.every((key) => covered(key.replace('**/', '')))).toBe(true);
  });
});

describe('exact paths on macOS', () => {
  let root = '';
  const at = (name: string) => path.join(root, name);
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-short-')));
    for (const dir of ['keys', 'box', 'own', 'other']) fs.mkdirSync(at(dir));
    fs.writeFileSync(at('keys/hosts'), 'made-up');
    fs.writeFileSync(at('other/there.json'), '{}');
    fs.symlinkSync('box', at('link'));
    fs.symlinkSync('nowhere', at('other/dangling'));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const shorten = (entries: Record<string, 'read' | 'deny'>) =>
    shortenMacProfile(entries, () => false, [at('own')]);

  it('hides a path by a pattern instead, and covers what is inside it', () => {
    const { entries, globs } = shorten({ [at('box')]: 'deny' });
    expect(entries).not.toHaveProperty([at('box')]);
    const covered = coveredBy([...globs]);
    expect([at('box'), at('box/in/side'), at('boxes')].map(covered)).toEqual([true, true, false]);
  });

  it('keeps a hidden folder exact when something inside it stays readable', () => {
    const entries = { [at('keys')]: 'deny', [at('keys/hosts')]: 'read' } as const;
    expect(shorten(entries)).toEqual({ entries, globs: new Set() });
  });

  it('keeps a link’s own entry beside its pattern', () => {
    const { entries, globs } = shorten({ [at('link')]: 'deny' });
    expect(entries[at('link')]).toBe('deny');
    expect(coveredBy([...globs])(at('link'))).toBe(true);
  });

  it('closes a missing path by a pattern, except in the chat’s own folder or a hidden one', () => {
    const { entries, globs } = shorten({
      [at('other/made.json')]: 'read',
      [at('other/there.json')]: 'read',
      [at('other/dangling')]: 'read',
      [at('own/made.json')]: 'read',
      [at('box')]: 'deny',
      [at('box/made.json')]: 'read',
    });
    expect(coveredBy([...globs])(at('other/made.json'))).toBe(true);
    expect(entries).not.toHaveProperty([at('other/made.json')]);
    for (const kept of ['other/there.json', 'other/dangling', 'own/made.json', 'box/made.json'])
      expect(entries[at(kept)], kept).toBe('read');
  });

  it('keeps a very long path exact, counted by each way it can be written', () => {
    // Past the limit even under Linux's short temp folder, and still a path macOS can make.
    const long = `box/${Array(4).fill('d'.repeat(225)).join('/')}`;
    fs.mkdirSync(at(long), { recursive: true });
    fs.symlinkSync(at(long), at('short'));
    for (const name of [long, 'short/in', `box/${'"'.repeat(230)}`])
      expect(shorten({ [at(name)]: 'deny' }), name).toEqual({
        entries: { [at(name)]: 'deny' },
        globs: new Set(),
      });
    expect(explicitDenyKeys(at(`${long}/key.pem`), false)).toBeUndefined();
    expect(explicitDenyKeys(at(`box/${'d'.repeat(190)}/key.pem`), false)).toHaveLength(1);
  });
});

describe('a list too long for macOS', () => {
  const filesystem = (count: number) =>
    Object.fromEntries(
      Array.from({ length: count }, (_, i) => [`/probe/agents/agent-${i}/**/.env`, 'deny' as const])
    );
  const load = (count: number) => ({ permissions: { made: { filesystem: filesystem(count) } } });

  it('is refused at once, in words a person can read', () => {
    expect(() => refuseLongMacProfile(load(5_000), {}, 'darwin')).toThrow(
      new CodexProfileTooLongError(macProfileBytes(filesystem(5_000)))
    );
    expect(() => refuseLongMacProfile(load(100), {}, 'darwin')).not.toThrow();
    expect(() => refuseLongMacProfile(load(5_000), {}, 'linux')).not.toThrow();
  });

  it('is refused when one folder’s path is too long for a pattern', () => {
    const deep = (length: number) => {
      const key = `/probe/${'d'.repeat(length)}/**/.env`;
      return { permissions: { made: { filesystem: { [key]: 'deny' } } } };
    };
    expect(() => refuseLongMacProfile(deep(950), {}, 'darwin')).toThrow(
      'Codex can’t start here. A folder’s path is too long.'
    );
    expect(() => refuseLongMacProfile(deep(700), {}, 'darwin')).not.toThrow();
  });

  it('counts the environment, which shares the same room', () => {
    const env = { MADE_UP: 'x'.repeat(MAX_PROFILE_BYTES) };
    expect(() => refuseLongMacProfile(load(1), env, 'darwin')).toThrow(CodexProfileTooLongError);
  });
});

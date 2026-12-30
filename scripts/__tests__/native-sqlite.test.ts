/**
 * The check that stops a `better-sqlite3` built for another Node from failing
 * thousands of tests, and the two places it has to stay wired in.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  describeMismatch,
  findMismatch,
  isRepoNode,
  openDatabase,
  readMismatch,
  repair,
} from '../lib/native-sqlite.mjs';

const WRONG_NODE = new Error(
  "The module '/repo/better_sqlite3.node'\nwas compiled against a different Node.js version using\n" +
    'NODE_MODULE_VERSION 127. This version of Node.js requires\n' +
    'NODE_MODULE_VERSION 137. Please try re-compiling or re-installing\nthe module.'
);

const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');

describe('native sqlite check', () => {
  it('reads both versions from the error Node throws', () => {
    expect(readMismatch(WRONG_NODE)).toEqual({ built: '127', running: '137' });
  });

  it('reports a mismatch, and names the versions and the fix', () => {
    const mismatch = findMismatch(() => {
      throw WRONG_NODE;
    });
    expect(mismatch).not.toBeNull();
    const message = describeMismatch(mismatch!, 'v24.19.0', true);
    expect(message).toContain('module version 127');
    expect(message).toContain('Node v24.19.0 needs 137');
    expect(message).toContain('pnpm rebuild better-sqlite3');
  });

  it('says to switch Node, not to rebuild, under a Node the repo does not use', () => {
    const message = describeMismatch({ built: '137', running: '127' }, 'v22.23.3', false);
    expect(message).toContain('.nvmrc');
    expect(message).not.toContain('pnpm rebuild');
  });

  it.each([
    ['v24.19.0', '24\n', true],
    ['v24.19.0', 'v24.14.1', true],
    ['v22.23.3', '24\n', false],
  ])('Node %s against .nvmrc %j: %s', (running, wanted, expected) => {
    expect(isRepoNode(running, wanted)).toBe(expected);
  });

  it('stays quiet when the database opens', () => {
    expect(findMismatch(() => {})).toBeNull();
  });

  it('leaves any other load error to the code that needs the database', () => {
    expect(
      findMismatch(() => {
        throw new Error("Cannot find module 'better-sqlite3'");
      })
    ).toBeNull();
  });

  it('never loads a copy from a folder above the checkout', () => {
    const above = mkdtempSync(path.join(tmpdir(), 'native-sqlite-'));
    try {
      const stray = path.join(above, 'node_modules/better-sqlite3');
      const checkout = path.join(above, 'checkout');
      mkdirSync(stray, { recursive: true });
      mkdirSync(path.join(checkout, 'packages/db'), { recursive: true });
      writeFileSync(path.join(stray, 'index.js'), "throw new Error('the stray copy was loaded');");
      expect(() => openDatabase(checkout)).toThrow('not installed in this checkout');
    } finally {
      rmSync(above, { recursive: true, force: true });
    }
  });

  it('runs after every install', () => {
    const { scripts } = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    expect(scripts.prepare).toContain('node scripts/native-sqlite-repair.mjs');
  });

  it.each(['apps/server/vitest.config.ts', 'packages/db/vitest.config.ts'])(
    'runs before the tests in %s',
    (config) => {
      expect(read(config)).toContain('../../scripts/lib/native-sqlite-setup.mjs');
    }
  );
});

describe('repair', () => {
  let pkg: string;
  let file: string;
  const lines: string[] = [];
  const WRONG = { opens: false, mismatch: { built: '127', running: '137' } };

  beforeEach(() => {
    pkg = mkdtempSync(path.join(tmpdir(), 'native-sqlite-repair-'));
    file = path.join(pkg, 'build/Release/better_sqlite3.node');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, 'old');
    lines.length = 0;
  });
  afterEach(() => rmSync(pkg, { recursive: true, force: true }));

  /** Run the repair with a stand-in rebuild; the probe reads the file's text. */
  const run = (rebuild: () => void, repoNode = true) =>
    repair({
      probe: () => {
        const text = existsSync(file) ? readFileSync(file, 'utf8') : 'missing';
        if (text === 'new') return { opens: true, mismatch: null };
        return text === 'old' ? WRONG : { opens: false, mismatch: null };
      },
      rebuild,
      file: () => file,
      repoNode: () => repoNode,
      log: (line) => lines.push(line),
    });

  it('replaces the wrong build and leaves nothing behind', () => {
    expect(run(() => writeFileSync(file, 'new'))).toBe('repaired');
    expect(readFileSync(file, 'utf8')).toBe('new');
    expect(readdirSync(pkg)).toEqual(['build']);
    expect(lines.at(-1)).toContain('now matches');
  });

  it.each([
    ['deletes the build folder', () => rmSync(path.join(pkg, 'build'), { recursive: true })],
    ['leaves half a file', () => writeFileSync(file, 'half')],
    ['does nothing', () => {}],
  ])('puts the old file back and says so when the rebuild %s', (_what, rebuild) => {
    expect(run(rebuild)).toBe('failed');
    expect(readFileSync(file, 'utf8')).toBe('old');
    expect(readdirSync(pkg)).toEqual(['build']);
    expect(lines.at(-1)).toContain('pnpm rebuild better-sqlite3');
  });

  it('leaves the file alone under a Node this repo does not use', () => {
    const rebuild = () => writeFileSync(file, 'new');
    expect(run(rebuild, false)).toBe('wrong-node');
    expect(readFileSync(file, 'utf8')).toBe('old');
  });

  it('does nothing when the database opens', () => {
    writeFileSync(file, 'new');
    expect(run(() => rmSync(file))).toBe('fine');
    expect(existsSync(file)).toBe(true);
    expect(lines).toEqual([]);
  });
});

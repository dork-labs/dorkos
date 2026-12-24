/**
 * The computer entry's allow-list ratchet
 * (`scripts/computer-entry-imports/check-computer-entry-imports.ts`, Security
 * condition C11): the list may only lose entries against its base, and a base
 * it cannot read fails rather than passes.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ALLOW_LIST_PATH,
  allowListAt,
  grownFrom,
  readAllowList,
} from '../computer-entry-imports/check-computer-entry-imports.js';

const git = (root: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd: root,
    stdio: 'ignore',
  });

describe('the computer entry allow-list ratchet', () => {
  let root = '';
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  /** A repository whose first commit holds `list`. */
  function repoWith(list: object): string {
    root = mkdtempSync(join(tmpdir(), 'entry-imports-'));
    git(root, 'init', '-q');
    mkdirSync(dirname(join(root, ALLOW_LIST_PATH)), { recursive: true });
    writeFileSync(join(root, ALLOW_LIST_PATH), JSON.stringify(list));
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'base');
    return root;
  }

  it('names an entry the list adds to its base, and passes a list that only shrank', () => {
    const base = readAllowList(JSON.stringify({ space: ['a.ts', 'b.ts'], frontDoor: [] }), 'base');
    expect(grownFrom({ space: ['a.ts', 'c.ts'], frontDoor: ['d.ts'] }, base)).toEqual([
      'added to space: c.ts',
      'added to frontDoor: d.ts',
    ]);
    expect(grownFrom({ space: ['a.ts'], frontDoor: [] }, base)).toEqual([]);
  });

  it('reads the list at a base commit, and answers null where the base has none', () => {
    const repo = repoWith({ space: ['a.ts'], frontDoor: [] });
    expect(allowListAt(repo, 'HEAD')).toEqual({ space: ['a.ts'], frontDoor: [] });
    rmSync(join(repo, ALLOW_LIST_PATH));
    git(repo, 'commit', '-q', '-am', 'drop');
    expect(allowListAt(repo, 'HEAD')).toBeNull();
  });

  it('fails when the base commit is missing, rather than passing', () => {
    const repo = repoWith({ space: [], frontDoor: [] });
    expect(() => allowListAt(repo, 'HEAD^1')).toThrow(/not a commit this checkout has/u);
  });

  it('refuses a list that is not two lists of paths', () => {
    expect(() => readAllowList('{"space": []}', 'x')).toThrow(/space and frontDoor/u);
    expect(() => readAllowList('not json', 'x')).toThrow(/not valid JSON/u);
  });
});

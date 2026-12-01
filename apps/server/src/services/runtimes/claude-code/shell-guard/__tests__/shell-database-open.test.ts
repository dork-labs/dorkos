/**
 * A script that opens a protected database counts as writing it (DOR-5469): a database open can
 * change the file whatever the script does next. Python's read-only open, a `file:` URI with
 * `mode=ro` opened with `uri=True`, is the one exception.
 *
 * @vitest-environment node
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkShellCall, refusalWords } from '../refusal-words.js';
import { shellWriteVerdict, type ShellGuardRoots } from '../shell-check.js';

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'shell-database-open-')));
const data = path.join(root, 'data');
const work = path.join(root, 'work');
mkdirSync(data, { recursive: true });
mkdirSync(work, { recursive: true });
const db = path.join(data, 'dork.db');
const roots: ShellGuardRoots = {
  cwd: work,
  dorkHome: data,
  home: path.join(root, 'home'),
  accounts: [],
  env: {},
  agentHomes: () => [],
  protectedWrites: true,
};

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('a script that opens a protected database', () => {
  it.each([
    ['Python’s connect', `python3 -c "import sqlite3; sqlite3.connect('${db}')"`],
    [
      'a read-only URI without uri=True',
      `python3 -c "import sqlite3; sqlite3.connect('file:${db}?mode=ro')"`,
    ],
    [
      'uri=True without mode=ro',
      `python3 -c "import sqlite3; sqlite3.connect('file:${db}', uri=True)"`,
    ],
    [
      'better-sqlite3 under any name',
      `node -e "const D = require('better-sqlite3'); new D('${db}')"`,
    ],
    [
      'Node’s own sqlite',
      `node -e "const { DatabaseSync } = require('node:sqlite'); new DatabaseSync('${db}')"`,
    ],
    [
      'a heredoc script',
      `python3 - <<'EOF'\nimport sqlite3\nsqlite3.connect('${db}').execute('select 1')\nEOF`,
    ],
  ])('counts as writing it: %s', (_form, command) => {
    expect(shellWriteVerdict(command, roots)).toBe('writes');
  });

  it('lets Python’s read-only open go on', () => {
    const command = `python3 -c "import sqlite3; sqlite3.connect('file:${db}?mode=ro', uri=True)"`;
    expect(shellWriteVerdict(command, roots)).toBe('none');
  });

  it('leaves a script that only names the database alone', () => {
    expect(shellWriteVerdict(`python3 -c "print('${db}')"`, roots)).toBe('none');
  });
});

describe('the sqlite3 program on a protected database (Security)', () => {
  it.each([
    ['a plain open', `sqlite3 ${db} 'select 1'`],
    ['-readonly without -safe', `sqlite3 -readonly ${db} 'select 1'`],
    ['-safe without a read-only open', `sqlite3 -safe ${db} 'select 1'`],
    ['a file: URI without mode=ro', `sqlite3 -safe 'file:${db}' 'select 1'`],
    ['a file: URI with mode=rw', `sqlite3 -safe 'file:${db}?mode=rw' 'select 1'`],
    ['a write, read-only or not', `sqlite3 ${db} 'delete from sessions'`],
    ['options before the database', `sqlite3 -cmd '.mode csv' ${db} 'select 1'`],
  ])('refuses %s', (_form, command) => {
    expect(shellWriteVerdict(command, roots)).toBe('writes');
  });

  it.each([
    ['-readonly -safe', `sqlite3 -readonly -safe ${db} 'select 1'`],
    ['-safe -readonly, in either order', `sqlite3 -safe -readonly ${db} 'select 1'`],
    ['a file: URI with mode=ro and -safe', `sqlite3 -safe 'file:${db}?mode=ro' 'select 1'`],
  ])('lets %s read', (_form, command) => {
    expect(shellWriteVerdict(command, roots)).toBe('none');
  });

  it('tells the agent the read form first, then DorkOS’s tools, then a person', async () => {
    const answer = await checkShellCall(`sqlite3 ${db} 'select 1'`, roots, false);
    const said = refusalWords(answer)!;
    expect(said).toContain('sqlite3 -readonly -safe');
    expect(said.indexOf('-readonly -safe')).toBeLessThan(said.indexOf('DorkOS’s own tools'));
    expect(said.indexOf('DorkOS’s own tools')).toBeLessThan(said.indexOf('ask a person'));
  });
});

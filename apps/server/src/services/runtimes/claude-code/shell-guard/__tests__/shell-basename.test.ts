/**
 * `$(basename …)` read without running it, with the protected-files list on: exact only when its
 * one argument is, and the name it prints is the one the write lands on. A value the shell would
 * split, open or print differently by platform is never guessed at. Every path here is made up.
 *
 * @vitest-environment node
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { unclearWrite } from '../exact-targets.js';
import { shellWriteVerdict, type ShellGuardRoots } from '../shell-check.js';

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'shell-basename-')));
const work = path.join(root, 'work');
const data = path.join(root, 'data');
const home = path.join(root, 'home');
for (const folder of [work, data, home]) mkdirSync(folder, { recursive: true });
const roots: ShellGuardRoots = {
  cwd: work,
  dorkHome: data,
  home,
  accounts: [],
  env: {},
  agentHomes: () => [],
  protectedWrites: true,
};

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('a basename the shell guard reads', () => {
  it.each([
    [`echo x > '${data}'/"$(basename /made/up/config.json)"`, 'writes'],
    [`D='${data}'; echo x > "$D/$(basename /made/up/config.json/)"`, 'writes'],
    [`F=/made/up/config.json; echo x > '${data}'/"$(basename "$F")"`, 'writes'],
    [`for f in /made/up/config.json; do echo x > '${data}'/"$(basename "$f")"; done`, 'writes'],
    ['echo x > "$(basename /made/up/config.json)"', 'none'],
    ['F=/made/up/notes.txt; echo x > "out-$(basename "$F")"', 'none'],
  ])('reads %j as %s', (command, verdict) => {
    expect(shellWriteVerdict(command, roots)).toBe(verdict);
  });

  it.each([
    // An unquoted name with a space is two arguments: the second is a suffix to strip.
    'F="/made/up/con fig.json"; echo x > out-"$(basename $F)"',
    'F="/made/up/*.json"; echo x > out-"$(basename "$F")"',
    'F=-s; echo x > out-"$(basename "$F")"',
  ])('leaves the name in %j unread', (command) => {
    expect(unclearWrite(command, roots)).toBe('substitution');
  });

  it('never guesses the name of an empty argument', () => {
    expect(shellWriteVerdict('F=; echo x > out-"$(basename "$F")"', roots)).toBe('unreadable');
  });
});

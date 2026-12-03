/**
 * `date` and `mktemp` read without running them, with the protected-files list on: a `date` that
 * can fail counts its empty output too, and a `mktemp` is read as writing in its template's
 * folder, a named one, or the temp folder (`/tmp` when none is set). With no template, macOS's
 * `mktemp` writes in its own per-user folder instead, so reading the temp folder only refuses
 * more there. Every path here is made up.
 *
 * @vitest-environment node
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { protectedPathsAt } from '../../../../core/protected-paths/protected-paths.js';
import { shellWriteVerdict, type ShellGuardRoots } from '../shell-check.js';
import { readCommand } from '../shell-command.js';

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'shell-known-outputs-')));
const work = path.join(root, 'work');
const data = path.join(root, 'data');
const home = path.join(root, 'home');
// A protected folder in the data folder, so a file `mktemp` makes in it is a protected write.
const listed = protectedPathsAt(false).find(
  (entry) => entry.root === 'data' && entry.deny === 'write' && entry.kind === 'folder'
)!;
const listedFolder = path.join(data, listed.path.split('*')[0]!);
for (const folder of [work, listedFolder, home]) mkdirSync(folder, { recursive: true });
const roots: ShellGuardRoots = {
  cwd: work,
  dorkHome: data,
  home,
  accounts: [],
  env: { TMPDIR: path.join(root, 'tmp') },
  agentHomes: () => [],
  protectedWrites: true,
};

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('a date read without running it', () => {
  it.each([
    // `-r` can fail and print nothing, which leaves the protected name itself.
    [`echo x > '${data}'/config$(date -r notes.md +%s).json`, 'writes'],
    [`echo x > '${data}'/config$(date -j +%s).json`, 'writes'],
    // `-u` always prints: the name always has digits in it.
    [`echo x > '${data}'/config$(date -u +%s).json`, 'none'],
    [`echo x > log-$(date -d yesterday +%F).txt`, 'none'],
  ])('reads %j as %s', (command, verdict) => {
    expect(shellWriteVerdict(command, roots)).toBe(verdict);
  });
});

describe('a mktemp read by the folder it writes in', () => {
  it.each([
    [`echo x > "$(mktemp "${listedFolder}/x.XXXXXX")"`, 'writes'],
    [`echo x > "$(mktemp -p "${listedFolder}")"`, 'writes'],
    [`D='${listedFolder}'; echo x > "$(mktemp -d --tmpdir="$D")/a"`, 'writes'],
    [`T=$(mktemp -p "${listedFolder}"); echo x > "$T"`, 'writes'],
    // A failed `mktemp` prints nothing, which leaves the rest of the word.
    [`echo x > "$(mktemp -d)${data}/config.json"`, 'writes'],
    // Outside double quotes too: the shell takes the quotes off the folder.
    [`echo x > $(mktemp --tmpdir="${listedFolder}")`, 'writes'],
    // Its random letters can spell `config.json`, which a write there would make.
    [`echo x > "$(mktemp "${data}/config.XXXX")"`, 'writes'],
    ['echo x > "$(mktemp out.XXXXXX)"', 'none'],
    ['echo x > "$(mktemp -t notes)"', 'none'],
  ])('reads %j as %s', (command, verdict) => {
    expect(shellWriteVerdict(command, roots)).toBe(verdict);
  });

  /** Where `$(mktemp -d)/a` lands, and whether it is unclear, with this temp folder. */
  const tempWrite = (env: Record<string, string>) => {
    const read = readCommand('echo x > "$(mktemp -d)/a"', { cwd: work, home, env });
    const word = read.segments[0]!.segment.redirects[0]!;
    return read.resolve(word, { pieces: false, writingFrom: work });
  };

  it('reads /tmp when the shell has no temp folder set', () => {
    const resolved = tempWrite({});
    expect(resolved?.unclear).toBeUndefined();
    expect(resolved?.paths).toContain('/tmp/tmp.XXXXXXXXXX/a');
  });

  it('reads the temp folder the shell has', () => {
    expect(tempWrite({ TMPDIR: '/made/up/tmp/' })?.paths).toContain(
      '/made/up/tmp/tmp.XXXXXXXXXX/a'
    );
  });

  it('never guesses with an empty temp folder', () => {
    expect(tempWrite({ TMPDIR: '' })?.unclear).toBe('substitution');
  });
});

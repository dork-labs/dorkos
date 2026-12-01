/**
 * A written path the disk can't resolve, with the protected-files list on (OpenCode and Doe):
 *
 * - **L1.** A name longer than any file system DorkOS runs on allows can't exist: over 255 UTF-16
 *   code units, decided from the text with no disk read, and the path is still checked as written.
 *   A name under that but over 255 UTF-8 bytes can exist on APFS, so its links are still read.
 * - **L2.** A path through a file (ENOTDIR) can't exist now, but an earlier step of the same
 *   command can make it: it counts when it names a protected place as written, is refused when an
 *   earlier step changed a folder on its way, and otherwise names nothing.
 * - **L3.** Only those two error codes are read; every other error still refuses.
 *
 * @vitest-environment node
 */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { isProtectedPath } from '../../../../core/protected-paths/protected-path-check.js';
import { protectedPathsAt } from '../../../../core/protected-paths/protected-paths.js';
import { checkShellCommand, shellWriteVerdict, type ShellGuardRoots } from '../shell-check.js';

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'shell-cant-exist-')));
const work = path.join(root, 'work');
const data = path.join(root, 'data');
const home = path.join(root, 'home');
// A protected folder in the data folder, made a file here so a path through it can't resolve.
const listed = protectedPathsAt(false).find(
  (entry) => entry.root === 'data' && entry.deny === 'write' && entry.kind === 'folder'
)!;
const listedFolder = path.join(data, listed.path.split('*')[0]!);
mkdirSync(path.join(work, 'sub'), { recursive: true });
mkdirSync(path.dirname(listedFolder), { recursive: true });
mkdirSync(home);
writeFileSync(path.join(work, 'README.md'), 'made up');
writeFileSync(listedFolder, 'a file where a folder belongs');
const roots: ShellGuardRoots = {
  cwd: work,
  dorkHome: data,
  home,
  accounts: [],
  env: {},
  agentHomes: () => [],
  protectedWrites: true,
};

/** Whether the disk under the test folder can hold a file with this name. */
function holdsName(name: string): boolean {
  const probe = path.join(root, 'name-probe');
  mkdirSync(probe, { recursive: true });
  try {
    writeFileSync(path.join(probe, name), '');
    return true;
  } catch {
    return false;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}

afterAll(() => {
  chmodSync(path.join(work, 'locked'), 0o755);
  rmSync(root, { recursive: true, force: true });
});

describe('L1: a name too long to exist', () => {
  it('lets a script with a long word go on, where the check used to stop', () => {
    const command = `python3 -c "open('o','w'); x='${'A'.repeat(300)}'"`;
    expect(shellWriteVerdict(command, roots)).toBe('none');
  });

  // 255 `é` is 255 UTF-16 units but 510 UTF-8 bytes: APFS holds it, ext4 doesn't. The row runs
  // only where the disk under the test can make it; the unit rule is what keeps it from being cut.
  it.runIf(holdsName('é'.repeat(255)))(
    'still follows a long-named link the disk holds: 255 `é` is 510 bytes, and real',
    () => {
      const name = 'é'.repeat(255);
      symlinkSync(data, path.join(work, name));
      expect(shellWriteVerdict(`echo x > '${name}/config.json'`, roots)).toBe('writes');
      // A file tool has only this check: it must follow the link too.
      const listRoots = {
        cwd: work,
        data,
        home,
        accounts: [],
        agentFolders: [work],
        agentHomes: [],
      };
      expect(isProtectedPath(path.join(work, name, 'config.json'), 'write', listRoots)).toBe(true);
    }
  );

  it('still refuses a long name below a protected folder, checked as written', () => {
    const inside = `${path.join(data, listed.path.split('*')[0]!)}-not-it`;
    expect(shellWriteVerdict(`echo x > ${listedFolder}/${'A'.repeat(300)}`, roots)).toBe('writes');
    expect(shellWriteVerdict(`echo x > ${inside}/${'A'.repeat(300)}`, roots)).toBe('none');
  });

  it('answers a file tool the same way, with no disk read for the long name', () => {
    const listRoots = { cwd: work, data, home, accounts: [], agentFolders: [work], agentHomes: [] };
    expect(isProtectedPath(`${work}/${'A'.repeat(300)}`, 'write', listRoots)).toBe(false);
  });
});

describe('L2: a path through a file', () => {
  it('names nothing when no earlier step changes the way to it', () => {
    expect(shellWriteVerdict('echo x > README.md/y', roots)).toBe('none');
  });

  it('still refuses when it names a protected place as written', () => {
    expect(shellWriteVerdict(`echo x > ${listedFolder}/x`, roots)).toBe('writes');
  });

  it('is refused when earlier steps remove the file, make a folder and link inside it', () => {
    const command = [
      'rm README.md',
      'mkdir README.md',
      `ln -s ${data} README.md/link`,
      'echo x > README.md/link/x',
    ].join(' && ');
    expect(() => shellWriteVerdict(command, roots)).toThrow();
    return expect(checkShellCommand(command, roots, false)).resolves.toMatchObject({
      write: 'unreadable',
    });
  });

  it('is refused when an earlier step moves the working folder', async () => {
    const answer = await checkShellCommand('cd sub && echo x > ../README.md/y', roots, false);
    expect(answer.write).toBe('unreadable');
  });
});

describe('L3: every other error still refuses', () => {
  it('refuses a path it is not allowed to look into', async () => {
    mkdirSync(path.join(work, 'locked', 'sub'), { recursive: true });
    chmodSync(path.join(work, 'locked'), 0o000);
    const answer = await checkShellCommand('echo x > locked/sub/f', roots, false);
    expect(answer.write).toBe('unreadable');
  });

  it('leaves a file tool refusing a path through a file, as before', () => {
    const listRoots = { cwd: work, data, home, accounts: [], agentFolders: [work], agentHomes: [] };
    expect(() => isProtectedPath(`${work}/README.md/y`, 'write', listRoots)).toThrow();
  });
});

import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { askLoginShell } from '../probe';

/** Asking a real program that stands in for the login shell. */

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'dorkos-login-shell-'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

/** A login shell whose startup file is `rc`; it then runs the command it was given. */
function shellWith(rc: string): string {
  const file = join(folder, 'shell');
  writeFileSync(file, `#!/bin/sh\n${rc}\nPATH=/opt/made-up/bin:$PATH\nexport PATH\neval "$2"\n`);
  chmodSync(file, 0o755);
  return file;
}

/** Whether a process is still running. */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(process.platform === 'win32')('askLoginShell', () => {
  it('waits for a slow shell and reads its PATH through the noise', async () => {
    const result = await askLoginShell(shellWith('echo hello\nsleep 0.3'), 20_000);

    expect(result.ok && result.path).toMatch(/^\/opt\/made-up\/bin:/);
  });

  it('takes the answer without waiting for something the startup file left running', async () => {
    // `sleep` holds the shell's output open long after the answer is in.
    const result = await askLoginShell(shellWith('sleep 30 &\necho $! > "$0.pid"'), 20_000);
    process.kill(Number(readFileSync(join(folder, 'shell.pid'), 'utf8')));

    expect(result.ok).toBe(true);
  }, 10_000);

  it('stops a shell that hangs, and what it started', async () => {
    const shell = shellWith('sleep 30 &\necho $! > "$0.pid"\nwait');
    const result = await askLoginShell(shell, 1_000);
    const started = Number(readFileSync(`${shell}.pid`, 'utf8'));

    expect(result).toEqual({ ok: false, reason: 'it did not answer within 1000ms' });
    await vi.waitFor(() => expect(isRunning(started)).toBe(false));
  });

  it.skipIf(!existsSync('/bin/tcsh'))('reads both startup files of tcsh', async () => {
    writeFileSync(
      join(folder, '.cshrc'),
      "setenv NOTE 'one\\\ntwo'\nset path = (/opt/made-up/rc $path)\n"
    );
    writeFileSync(join(folder, '.login'), 'set path = (/opt/made-up/login $path)\n');
    vi.stubEnv('HOME', folder);

    const result = await askLoginShell('/bin/tcsh', 20_000);

    if (!result.ok) throw new Error(result.reason);
    expect(result.path).toMatch(/^\/opt\/made-up\/login:\/opt\/made-up\/rc:/);
    // Read NUL by NUL, so a value with a line break in it stays one value.
    expect(result.vars.get('NOTE')).toBe('one\ntwo');
  });

  it('says why when there is no such shell, or it refuses', async () => {
    expect(await askLoginShell(join(folder, 'missing'), 5_000)).toMatchObject({ ok: false });
    // A path through a file: `spawn` throws this one instead of reporting it.
    expect(await askLoginShell(join(shellWith(''), 'zsh'), 5_000)).toMatchObject({ ok: false });
    expect(await askLoginShell(shellWith('exit 1'), 5_000)).toEqual({
      ok: false,
      reason: 'it exited with code 1',
    });
  });
});

import { chmodSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LOGIN_SHELL_PATH_MARKER } from '../../shared/login-shell-path';

vi.mock('electron', () => import('./electron-mock'));
vi.mock('electron-log', () => import('./electron-log-mock'));
vi.mock('node:child_process', () => import('./child-process-mock'));

/**
 * `vi.mock(..., factory)` memoizes its result for the whole test file, so mock
 * state is fetched through the real specifier rather than by importing the mock
 * module directly — `vi.resetModules()` re-evaluates the module under test but
 * never re-invokes a mock factory.
 */
async function getElectronMock() {
  const electron = await import('electron');
  return electron as unknown as typeof import('./electron-mock');
}

async function getChildProcessMock() {
  const childProcess = await import('node:child_process');
  return childProcess as unknown as typeof import('./child-process-mock');
}

async function getLogMock() {
  const electronLog = await import('electron-log');
  return electronLog as unknown as typeof import('./electron-log-mock');
}

/** The PATH a Finder- or Dock-launched app inherits from launchd. */
const LAUNCHD_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';

/** A plausible login-shell PATH: the launchd four, plus where people's tools live. */
const LOGIN_PATH = `/Users/kai/.local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`;

/** Every off switch on: what a server gets while nobody knows. */
const SEND_NOTHING = {
  DORKOS_UPDATE_CHECK_DISABLED: '1',
  DO_NOT_TRACK: '1',
  DORKOS_TELEMETRY_DISABLED: '1',
};

/** Longer than one question to the shell may take. */
const QUESTION_MS = 60_000;

type ShellPath = typeof import('../shell-path');

/** Start the app: ask the shell, and wait as long as the server's start would. */
async function launch(): Promise<ShellPath> {
  const shellPath = await import('../shell-path');
  const waited = shellPath.waitForLoginShell();
  await vi.advanceTimersByTimeAsync(5_000);
  await waited;
  return shellPath;
}

/** Make the login shell export `vars`, or hang, or fail to start. */
async function loginShell(behaviour: string[] | Error | null): Promise<void> {
  const { setLoginShell, shellOutput } = await getChildProcessMock();
  setLoginShell(Array.isArray(behaviour) ? shellOutput(...behaviour) : behaviour);
}

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  // Killing a hung shell signals a process group; none here is real.
  vi.spyOn(process, 'kill').mockReturnValue(true);
  const { app, dialog, resetElectronMock } = await getElectronMock();
  resetElectronMock();
  dialog.showMessageBox.mockResolvedValue({ response: 1, checkboxChecked: false }); // Not Now
  (await getChildProcessMock()).resetChildProcessMock();
  (await getLogMock()).resetLogMock();
  app.isPackaged = true;
  vi.stubEnv('SHELL', '/bin/zsh');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('what the login shell answers', () => {
  it('goes in front of what launchd handed the app, and drops nothing', async () => {
    await loginShell(['PATH=/opt/homebrew/bin:/usr/bin']);
    const { resolveChildPath } = await launch();

    expect(resolveChildPath('/usr/bin:/sbin')).toBe('/opt/homebrew/bin:/usr/bin:/sbin');
  });

  it('is asked for once, interactively, however many servers start', async () => {
    // `-i`: plenty of people export PATH in ~/.zshrc, which a non-interactive
    // login shell never reads.
    await loginShell([`PATH=${LOGIN_PATH}`]);
    const { resolveChildPath, waitForLoginShell } = await launch();
    const { spawn } = await getChildProcessMock();

    await waitForLoginShell();
    resolveChildPath(LAUNCHD_PATH);
    await vi.advanceTimersByTimeAsync(60 * QUESTION_MS);

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]?.slice(0, 2)).toEqual([
      '/bin/zsh',
      ['-ilc', expect.stringContaining('env -0')],
    ]);
  });

  it('is read a variable at a time, never a line at a time (DOR-5052)', async () => {
    await loginShell(['NOTE=hello\nDO_NOT_TRACK=1\nPATH=/tmp/bin', `PATH=${LOGIN_PATH}`]);
    const { resolveChildPath, resolveChildSwitches } = await launch();

    expect(resolveChildPath(LAUNCHD_PATH)).toBe(LOGIN_PATH);
    expect(resolveChildSwitches({})).toEqual({});
  });

  it('is still read from an env that has no -0', async () => {
    const { setLoginShell } = await getChildProcessMock();
    const dump = `fish_user_paths=/opt/homebrew/bin /usr/local/bin\nPATH=${LOGIN_PATH}\n`;
    setLoginShell(`Welcome to fish\n${LOGIN_SHELL_PATH_MARKER}${dump}${LOGIN_SHELL_PATH_MARKER}`);
    const { resolveChildPath } = await launch();

    expect(resolveChildPath(LAUNCHD_PATH)).toBe(LOGIN_PATH);
  });

  it('hands over the off switches it exports, never over one the app has', async () => {
    await loginShell([`PATH=${LOGIN_PATH}`, 'DO_NOT_TRACK=1', 'DORKOS_UPDATE_CHECK_DISABLED=true']);
    const { resolveChildSwitches } = await launch();

    expect(resolveChildSwitches({})).toEqual({
      DO_NOT_TRACK: '1',
      DORKOS_UPDATE_CHECK_DISABLED: 'true',
    });
    expect(resolveChildSwitches({ DO_NOT_TRACK: '0' })).toEqual({
      DORKOS_UPDATE_CHECK_DISABLED: 'true',
    });
  });

  it('is never asked for in dev, where the terminal already gave it', async () => {
    (await getElectronMock()).app.isPackaged = false;
    const { resolveChildPath, resolveChildSwitches, whenLoginShellAnswers } = await launch();
    const { spawn } = await getChildProcessMock();
    const callback = vi.fn();
    whenLoginShellAnswers(callback);

    expect(callback).toHaveBeenCalledTimes(1);
    expect(resolveChildPath(LAUNCHD_PATH)).toBe(LAUNCHD_PATH);
    expect(resolveChildSwitches({})).toEqual({});
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('a login shell that is slow or silent', () => {
  it('is asked again after a question it never answered, and then believed', async () => {
    // The Mac had just restarted: one timeout left every chat without gh, node
    // and npx until the app was quit.
    await loginShell(null);
    const { resolveChildPath, resolveChildSwitches, whenLoginShellAnswers } = await launch();
    const answered = vi.fn();
    whenLoginShellAnswers(answered);
    await vi.advanceTimersByTimeAsync(QUESTION_MS);
    expect(resolveChildPath(LAUNCHD_PATH)).toBe(LAUNCHD_PATH);
    expect(resolveChildSwitches({})).toEqual(SEND_NOTHING);

    await loginShell([`PATH=${LOGIN_PATH}`]);
    await vi.advanceTimersByTimeAsync(QUESTION_MS);

    expect(answered).toHaveBeenCalledTimes(1);
    expect(resolveChildPath(LAUNCHD_PATH)).toBe(LOGIN_PATH);
    expect(resolveChildSwitches({})).toEqual({});
    expect((await getElectronMock()).dialog.showMessageBox).not.toHaveBeenCalled();
  });

  it('still lets the server start when something waiting for the answer throws', async () => {
    await loginShell([`PATH=${LOGIN_PATH}`]);
    const { waitForLoginShell, whenLoginShellAnswers } = await import('../shell-path');
    const next = vi.fn();
    whenLoginShellAnswers(() => {
      throw new Error('no network');
    });
    whenLoginShellAnswers(next);

    await expect(waitForLoginShell()).resolves.toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('holds the start for 5 seconds at most, and the answer still counts after that', async () => {
    await loginShell(null);
    const { waitForLoginShell, resolveChildPath } = await import('../shell-path');
    const started = vi.fn();
    void waitForLoginShell().then(started);

    await vi.advanceTimersByTimeAsync(4_999);
    expect(started).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(started).toHaveBeenCalled();

    const { loginShells, shellOutput } = await getChildProcessMock();
    loginShells[0]!.answer(shellOutput(`PATH=${LOGIN_PATH}`));
    await vi.advanceTimersByTimeAsync(0);
    expect(resolveChildPath(LAUNCHD_PATH)).toBe(LOGIN_PATH);
  });

  it.each([
    ['never answers', null],
    ['cannot start', new Error('spawn /bin/zsh ENOENT')],
    ['exports no PATH', ['LANG=en']],
    ['exports a PATH with no real folder', ['PATH=bin:tools']],
  ])('keeps sending nothing and keeps asking when it %s', async (_name, behaviour) => {
    await loginShell(behaviour);
    const { resolveChildPath, resolveChildSwitches, whenLoginShellAnswers } = await launch();
    const answered = vi.fn();
    whenLoginShellAnswers(answered);
    const { spawn } = await getChildProcessMock();

    await vi.advanceTimersByTimeAsync(60 * QUESTION_MS);
    const asked = spawn.mock.calls.length;
    await vi.advanceTimersByTimeAsync(15 * QUESTION_MS);

    expect(spawn.mock.calls.length).toBeGreaterThan(asked);
    expect(answered).not.toHaveBeenCalled();
    expect(resolveChildPath(LAUNCHD_PATH)).toBe(LAUNCHD_PATH);
    expect(resolveChildSwitches({})).toEqual(SEND_NOTHING);
    expect(resolveChildSwitches({ DO_NOT_TRACK: '0' })).toEqual({
      DORKOS_UPDATE_CHECK_DISABLED: '1',
      DORKOS_TELEMETRY_DISABLED: '1',
    });
    // Told once, however long it goes on.
    expect((await getElectronMock()).dialog.showMessageBox).toHaveBeenCalledTimes(1);
  });

  it('hears a repaired shell while the warning is still open, and closes the warning', async () => {
    await loginShell(new Error('spawn /bin/zsh EAGAIN'));
    const { dialog, shownMessageBox } = await getElectronMock();
    dialog.showMessageBox.mockImplementationOnce(() => new Promise(() => {}));
    const { resolveChildPath } = await launch();
    await vi.advanceTimersByTimeAsync(QUESTION_MS);
    expect(shownMessageBox().signal?.aborted).toBe(false);

    await loginShell([`PATH=${LOGIN_PATH}`]);
    await vi.advanceTimersByTimeAsync(QUESTION_MS);

    expect(resolveChildPath(LAUNCHD_PATH)).toBe(LOGIN_PATH);
    expect(shownMessageBox().signal?.aborted).toBe(true);
  });

  it('asks at once when the person presses Try Again, and says when it worked', async () => {
    await loginShell(new Error('spawn /bin/zsh EAGAIN'));
    const { dialog, shownMessageBox } = await getElectronMock();
    let pressTryAgain = (): void => {};
    dialog.showMessageBox.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          pressTryAgain = () => resolve({ response: 0, checkboxChecked: false });
        })
    );
    const { resolveChildPath } = await launch();
    await vi.advanceTimersByTimeAsync(QUESTION_MS);
    expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);

    await loginShell([`PATH=${LOGIN_PATH}`]);
    pressTryAgain();
    await vi.advanceTimersByTimeAsync(0);

    expect(resolveChildPath(LAUNCHD_PATH)).toBe(LOGIN_PATH);
    expect(dialog.showMessageBox).toHaveBeenCalledTimes(2);
    expect(shownMessageBox(1).title).toBe('Tools found');
  });
});

describe('the PATH kept from the last launch', () => {
  /** Launch once with a good shell, then again with one that hangs. */
  async function relaunchWithSilentShell(beforeRelaunch = (_file: string): void => {}) {
    await loginShell([`PATH=${LOGIN_PATH}:relative/bin`, 'DO_NOT_TRACK=0']);
    await launch();
    beforeRelaunch(join((await getElectronMock()).mockUserDataPath(), 'login-shell-path.json'));
    vi.resetModules();
    await loginShell(null);
    return launch();
  }

  it('is used while the shell is silent, without anything else the shell said', async () => {
    let saved = '';
    let mode = 0;
    const { resolveChildPath, resolveChildSwitches } = await relaunchWithSilentShell((file) => {
      saved = readFileSync(file, 'utf8');
      mode = statSync(file).mode & 0o777;
    });

    expect(resolveChildPath(LAUNCHD_PATH)).toBe(LOGIN_PATH);
    expect(resolveChildSwitches({})).toEqual(SEND_NOTHING);
    expect(saved).not.toContain('DO_NOT_TRACK');
    expect(mode).toBe(0o600);
  });

  it('gives way to a live answer, and the log says both', async () => {
    const { resolveChildPath } = await relaunchWithSilentShell();
    resolveChildPath(LAUNCHD_PATH);
    const { default: log } = await getLogMock();
    expect(log.info).toHaveBeenCalledWith(expect.stringContaining('Using the PATH saved'));

    const { loginShells, shellOutput } = await getChildProcessMock();
    loginShells.at(-1)!.answer(shellOutput('PATH=/opt/new/bin'));
    await vi.advanceTimersByTimeAsync(0);

    expect(resolveChildPath(LAUNCHD_PATH)).toBe(`/opt/new/bin:${LAUNCHD_PATH}`);
    expect(log.info).toHaveBeenCalledWith(expect.stringContaining('replace the PATH saved'));
  });

  it.each([
    ['for another shell', { shell: '/bin/bash', path: '/tmp/bin' }],
    ['with a folder that is not absolute', { shell: '/bin/zsh', path: '/tmp/bin:bin' }],
    ['of the wrong shape', { shell: '/bin/zsh', path: ['/tmp/bin'] }],
    ['with a NUL in it', { shell: '/bin/zsh', path: '/tmp/bin\0/x' }],
    ['with a line break in it', { shell: '/bin/zsh', path: '/tmp/bin\n/x' }],
    ['far too big', { shell: '/bin/zsh', path: `/tmp/${'b'.repeat(64 * 1024)}` }],
  ])('is ignored when it is %s', async (_name, contents) => {
    const { resolveChildPath } = await relaunchWithSilentShell((file) =>
      writeFileSync(file, JSON.stringify(contents))
    );

    expect(resolveChildPath(LAUNCHD_PATH)).toBe(LAUNCHD_PATH);
  });

  it.each([
    ['cut short', (file: string) => writeFileSync(file, '{"shell":')],
    ['writable by others', (file: string) => chmodSync(file, 0o666)],
    [
      'a link to a good file',
      (file: string) => {
        renameSync(file, `${file}.real`);
        symlinkSync(`${file}.real`, file);
      },
    ],
    [
      'owned by somebody else',
      () => {
        const uid = process.getuid!();
        vi.spyOn(process, 'getuid').mockReturnValue(uid + 1);
      },
    ],
  ])('is ignored when the file is %s', async (_name, spoil) => {
    const { resolveChildPath } = await relaunchWithSilentShell(spoil);

    expect(resolveChildPath(LAUNCHD_PATH)).toBe(LAUNCHD_PATH);
  });
});

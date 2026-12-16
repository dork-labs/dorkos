import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { resolveFreeGate, resolveSmokeGate } from '../harness-smoke/gate.js';
import { SMOKE_HARNESSES } from '../harness-smoke/harnesses.js';
import { selectTurnProbe } from '../harness-smoke/probe-process.js';
import { processStarted, turnProcessNote } from '../harness-smoke/probe-report.js';
import { runWindowsSmokeProbe } from '../harness-smoke/windows-smoke-probe.js';
import type { runWindowsOwnedProbe } from '../harness-smoke/windows-owned-probe.mjs';

const openCode = SMOKE_HARNESSES.opencode;

function fixture() {
  const path = mkdtempSync(join(tmpdir(), 'harness-windows-entry-'));
  onTestFinished(() => rmSync(path, { recursive: true }));
  return path;
}

it('checks ordinary admission before resolving the selected Windows executable', () => {
  const root = fixture();
  const exe = join(root, 'opencode.exe');
  const shim = join(root, 'opencode.cmd');
  const dir = join(root, 'folder.exe');
  writeFileSync(exe, 'inert executable path fixture');
  writeFileSync(shim, 'inert command shim path fixture');
  mkdirSync(dir);
  const findBinary = vi.fn(() => exe);
  const deps = {
    platform: 'win32' as const,
    optIn: true,
    env: { [openCode.keyVar]: 'fake-fixture-value' },
    findBinary,
  };

  expect(resolveSmokeGate(openCode, { ...deps, optIn: false })).toMatchObject({
    reason: 'no-opt-in',
  });
  expect(resolveSmokeGate(openCode, { ...deps, env: {} })).toMatchObject({ reason: 'no-key' });
  expect(resolveFreeGate(openCode, deps)).toMatchObject({ reason: 'no-free-probe' });
  expect(findBinary).not.toHaveBeenCalled();

  expect(resolveSmokeGate(openCode, deps)).toMatchObject({
    ok: true,
    binaryPath: realpathSync(exe),
  });
  expect(findBinary).toHaveBeenCalledExactlyOnceWith('opencode.exe');
  expect(resolveSmokeGate(openCode, { ...deps, binaryOverride: exe })).toMatchObject({ ok: true });
  expect(resolveSmokeGate(openCode, { ...deps, binaryOverride: shim })).toMatchObject({
    reason: 'no-binary',
  });
  expect(resolveSmokeGate(openCode, { ...deps, binaryOverride: dir })).toMatchObject({
    reason: 'no-binary',
  });
  expect(findBinary).toHaveBeenCalledTimes(1);
});

it('leaves the exact Windows target unstarted when the prepared helper digest is missing', async () => {
  const root = fixture();
  const marker = join(root, 'started');
  const probe = {
    command: process.execPath,
    args: ['-e', 'require("node:fs").writeFileSync(process.argv[1], "started")', '--', marker],
    env: {},
  };
  vi.stubEnv('GUARDIAN_MANIFEST_SHA256', undefined);
  try {
    const selected = selectTurnProbe('opencode', 'win32');
    const result = await selected.run(probe, root, { HOME: root }, 1_000);
    expect(existsSync(marker)).toBe(false);
    expect(processStarted(result, selected.owned)).toBe(false);
    expect(result).toMatchObject({
      pid: 0,
      start: 'never-started',
      cleanup: 'never-acquired',
      error: { message: 'Prepare the Windows smoke helper and use its matching build digest.' },
    });
  } finally {
    vi.unstubAllEnvs();
  }
});

it('passes the exact turn and isolated Windows paths and preserves uncertain completion', async () => {
  const root = fixture();
  const manifestSha256 = 'b'.repeat(64);
  const windowsDirectory = String.raw`C:\Windows`;
  const probe = {
    command: join(root, 'opencode.exe'),
    args: ['run', '--model', 'fixture-model', 'fixture prompt'],
    env: {},
  };
  const completion = {
    stdout: 'partial output',
    stderr: 'partial diagnostic',
    pid: 0,
    status: null,
    signal: null,
    start: 'unobserved',
    cleanup: 'uncertain',
    error: { code: 'EIO', message: 'The probe could not be observed.' },
  } as const;
  const run = vi.fn<typeof runWindowsOwnedProbe>().mockResolvedValue(completion);
  const result = await runWindowsSmokeProbe(
    probe,
    root,
    { HOME: root, XDG_CONFIG_HOME: root },
    300_000,
    { manifestSha256, systemRoot: windowsDirectory },
    run
  );
  expect(run).toHaveBeenCalledOnce();
  const [input, cwd, env, timeout, selection] = run.mock.calls[0]!;
  expect(input).toBe(probe);
  expect(cwd).toBe(root);
  expect(timeout).toBe(300_000);
  expect(selection.manifestSha256).toBe(manifestSha256);
  expect(selection.mainSignal).not.toBe(selection.scopeSignal);
  expect(env).toEqual({
    HOME: root,
    USERPROFILE: root,
    XDG_CONFIG_HOME: root,
    APPDATA: join(root, 'roaming'),
    LOCALAPPDATA: join(root, 'local'),
    XDG_DATA_HOME: join(root, 'data'),
    XDG_STATE_HOME: join(root, 'state'),
    XDG_CACHE_HOME: join(root, 'cache'),
    TEMP: root,
    TMP: root,
    TMPDIR: root,
    SystemRoot: windowsDirectory,
  });
  expect(result).toEqual(completion);
  expect(turnProcessNote(result, timeout)).toBe(
    'Note: The start of the turn could not be confirmed.\nstderr:\npartial diagnostic'
  );
});

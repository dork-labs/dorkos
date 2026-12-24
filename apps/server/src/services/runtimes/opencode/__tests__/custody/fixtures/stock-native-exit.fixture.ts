/** A real stock worker starts the pinned manager, then cannot service JS cleanup. */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { lstat, mkdir, realpath, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, inject, vi } from 'vitest';
import { acquireWorkerCustody } from '../worker.js';
import { connectPosixWorker } from '../posix-endpoint.js';
import { guardPinnedOpenCodePort } from '../../pinned-opencode-owned.js';
import { RUNTIME_ENV_PROFILES } from '../../../../shared/runtime-environment-catalog.js';
import { createPinnedManagerCustody } from '../../pinned-manager-custody.js';
import { OFFLINE_PROXY_ENV, pinnedOpenCode } from '../../pinned-opencode.js';
import type { SidecarSpawnPort } from '../../../sidecar-custody.js';

/** Run only in the explicitly selected nested stock fixture worker. */
export async function holdPinnedSidecar() {
  const root = await realpath(tmpdir());
  const owned = await lstat(root);
  expect(basename(root)).toMatch(/^stock-native-[a-zA-Z0-9]{6}$/);
  expect(owned.isDirectory() && owned.uid === process.getuid?.()).toBe(true);
  expect(owned.mode & 0o077).toBe(0);
  const binary = pinnedOpenCode();
  if (!binary) throw new Error('Pinned stock fixture unavailable');
  const flags = new Set(['OPENCODE_DISABLE_MODELS_FETCH', 'OPENCODE_DISABLE_AUTOUPDATE']);
  if (
    RUNTIME_ENV_PROFILES.OpenCode.some(
      (name) => !flags.has(name) && Object.hasOwn(process.env, name)
    )
  )
    throw new Error('Stock fixture refuses ambient OpenCode configuration');
  const suite = new AbortController();
  let socketDirectory: string | undefined;
  const fixture = createPinnedManagerCustody(inject('openCodeCustody'), suite.signal, {
    guard: guardPinnedOpenCodePort,
    acquire(options) {
      return acquireWorkerCustody({
        ...options,
        async connect(reply, signal) {
          if (reply.transport !== 'posix') throw new Error('Expected POSIX fixture scope');
          socketDirectory = reply.directory;
          return connectPosixWorker(reply, signal);
        },
      });
    },
  });
  let manager: { shutdown(): Promise<void> } | undefined;
  let released = false;
  try {
    for (const dir of [
      'home',
      'config/opencode',
      'data',
      'cache',
      'state',
      'dork',
      'workspace',
      'temp',
    ])
      await mkdir(join(root, dir), { recursive: true, mode: 0o700 });
    await writeFile(
      join(root, 'config/opencode/opencode.json'),
      JSON.stringify({ enabled_providers: [] }),
      { flag: 'wx', mode: 0o600 }
    );
    for (const [name, dir] of Object.entries({
      HOME: 'home',
      DORK_HOME: 'dork',
      CLAUDE_CONFIG_DIR: 'claude',
      CODEX_HOME: 'codex',
      XDG_CONFIG_HOME: 'config',
      XDG_DATA_HOME: 'data',
      XDG_CACHE_HOME: 'cache',
      XDG_STATE_HOME: 'state',
      TMPDIR: 'temp',
      TMP: 'temp',
      TEMP: 'temp',
    }))
      vi.stubEnv(name, join(root, dir));
    vi.stubEnv('OPENCODE_DISABLE_MODELS_FETCH', '1');
    vi.stubEnv('OPENCODE_DISABLE_AUTOUPDATE', '1');
    for (const [name, value] of Object.entries(OFFLINE_PROXY_ENV)) vi.stubEnv(name, value);
    await writeFile(
      join(root, 'dork/config.json'),
      JSON.stringify({
        runtimes: {
          default: 'opencode',
          opencode: {
            enabled: true,
            binaryPath: binary,
            port: 0,
            provider: null,
            baseURL: null,
            defaultModel: null,
            defaultTrustStop: null,
          },
        },
      }),
      { flag: 'wx', mode: 0o600 }
    );
    (await import('../../../../../core/config-manager.js')).initConfigManager(join(root, 'dork'));
    const starts: Awaited<ReturnType<SidecarSpawnPort['start']>>[] = [];
    const custody: SidecarSpawnPort = {
      async start(request, signal) {
        expect(request.argv[0]).toBe('serve');
        expect(await realpath(request.executable)).toBe(await realpath(binary));
        for (const name of RUNTIME_ENV_PROFILES.OpenCode.filter((name) => !flags.has(name)))
          expect(Object.hasOwn(request.env, name)).toBe(false);
        expect(request.env.HOME).toBe(join(root, 'home'));
        expect(request.env.TMPDIR).toBe(join(root, 'temp'));
        const child = await fixture.port.start(request, signal);
        starts.push(child);
        return child;
      },
    };
    const { OpenCodeServerManager } = await import('../../../server-manager.js');
    const live = new OpenCodeServerManager({ custody, runsOnCredits: () => false });
    manager = live;
    await live.getClient(join(root, 'workspace'));
    expect(starts).toHaveLength(1);
    const target = await starts[0].spawn;
    const deadline = Date.now() + 12_000;
    expect(fixture.report()).toEqual({ retain: true, failures: [] });
    // Write then rename, like native-held: the outer poll must never read a half-written receipt.
    process.once('exit', () => {
      writeFileSync(
        join(root, 'worker-exit.part'),
        JSON.stringify({ worker: process.pid, released }),
        { flag: 'wx', mode: 0o600 }
      );
      renameSync(join(root, 'worker-exit.part'), join(root, 'worker-exit.json'));
    });
    writeFileSync(
      join(root, 'native-held.part'),
      JSON.stringify({
        main: process.ppid,
        worker: process.pid,
        target,
        deadline,
        socketDirectory,
      }),
      { flag: 'wx', mode: 0o600 }
    );
    renameSync(join(root, 'native-held.part'), join(root, 'native-held.json'));
    const cell = new Int32Array(new SharedArrayBuffer(4));
    // No event-loop callbacks, manager shutdown or worker-scope close before release.
    while (Date.now() < deadline) {
      if (existsSync(join(root, 'release'))) {
        released = readFileSync(join(root, 'release'), 'utf8') === 'observed\n';
        break;
      }
      Atomics.wait(cell, 0, 0, 20);
    }
    if (!released) throw new Error('Stock native fixture was not released after independent proof');
  } finally {
    if (!released) {
      writeFileSync(join(root, 'ordinary-cleanup'), '', { flag: 'wx', mode: 0o600 });
      await manager?.shutdown();
      suite.abort();
    }
    vi.unstubAllEnvs();
  }
}

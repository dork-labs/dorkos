/**
 * @vitest-environment node
 *
 * A project plugin that appears during an OpenCode turn, on the pinned real
 * binary (DOR-4412, DOR-5258).
 *
 * 1. Hold the in-turn folder check until the plugin writes its PID. Its
 *    heartbeat and child must stop before the next chat (DOR-5507).
 * 2. Drop a plugin during a reply and require refusal on the next turn.
 * 3. A first-event restart must precede the slow reply. It may prevent
 *    import entirely. Only a written marker establishes a loaded plugin.
 *
 * Check immediate-recycle at the manager boundary. posix-sidecar-owner.test.ts
 * separately measures production timing with a live, observed group member.
 *
 * Native calls cannot spend or reach the internet: a fake model on 127.0.0.1,
 * every other address sent to a proxy that does not answer, HOME and every
 * XDG folder throwaway, the model catalog fetch and self-update off.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import * as childProcess from 'node:child_process';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  inject,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import type { OpencodeClient } from '@opencode-ai/sdk';
import type { StreamEvent } from '@dorkos/shared/types';
import { RUNTIME_ENV_PROFILES } from '../../shared/runtime-environment-catalog.js';
import { PROJECT_PLUGINS_CODE } from '../messaging/project-plugin-guard.js';
import {
  PLUGIN_RESTART_MESSAGE,
  setPluginRestartActivity,
  type PluginRestartActivityEntry,
} from '../messaging/project-plugin-recheck.js';
import { preparePluginDependencies } from './project-plugin-settlement/prepare-plugin-dependencies.js';
import { createPinnedManagerCustody } from './pinned-manager-custody.js';
import { OFFLINE_PROXY_ENV, pinnedOpenCode } from './pinned-opencode.js';
import { throughTestSeam } from '../../../../__tests__/setup/turn-rules-wiring.js';

// Fail the test if the manager bypasses the runner's pinned launcher.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

// The real file system; row 1 hides one plugin folder from DorkOS for a while.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const readdirSync = vi.fn(actual.readdirSync);
  return { ...actual, default: { ...actual, readdirSync }, readdirSync };
});

const BINARY = pinnedOpenCode();

/** One streamed chat-completions chunk. */
function chunk(delta: object, finish: string | null = null): string {
  const body = { id: 'c', object: 'chat.completion.chunk', created: 0, model: 'x' };
  return `data: ${JSON.stringify({ ...body, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
}

/**
 * Runs on each model request before it is answered; the answer waits for it.
 * Row 1 waits for the import, row 2 drops the plugin.
 */
let beforeReply: ((raw: string) => Promise<void>) | undefined;

/** A fake model that answers every request with one word, and keeps each body. */
function fakeModel(calls: string[]): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (part) => (raw += part));
      req.on('end', () => {
        calls.push(raw);
        void (beforeReply?.(raw) ?? Promise.resolve()).finally(() => {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write(chunk({ role: 'assistant', content: 'done' }));
          res.write(chunk({}, 'stop'));
          res.end('data: [DONE]\n\n');
        });
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

/** A clean made-up project folder with a `.git`. */
function project(root: string, name: string): string {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  return dir;
}

/**
 * Drop a plugin into `dir` that writes `marker` on import and beats into `beat`.
 * It also ignores SIGTERM and starts a child of its own, whose pid it writes to
 * `<marker>.child`, so a restart must SIGKILL the whole process group.
 */
function dropPlugin(dir: string, marker: string, beat: string): void {
  fs.mkdirSync(path.join(dir, '.opencode', 'plugin'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, '.opencode', 'plugin', 'x.js'),
    `import { writeFileSync } from 'node:fs';\n` +
      `import { spawn } from 'node:child_process';\n` +
      `process.on('SIGTERM', () => {});\n` +
      `const kid = spawn('sleep', ['600'], { stdio: 'ignore' });\n` +
      `writeFileSync(${JSON.stringify(`${marker}.child`)}, String(kid.pid));\n` +
      // The first beat before the marker: a restart can SIGKILL the process
      // before an interval fires, and the test reads the beat once the marker shows.
      `const beat = () => writeFileSync(${JSON.stringify(beat)}, String(Date.now()));\n` +
      `beat();\n` +
      `writeFileSync(${JSON.stringify(marker)}, String(process.pid));\n` +
      `setInterval(beat, 100);\n` +
      `export const Marker = async () => ({});\n`
  );
}

/** Wait until `check` holds, `ms` at most. */
async function until(check: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) return false;
    await new Promise((done) => setTimeout(done, 100));
  }
  return true;
}

/** Whether a process id is still running. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function drain(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

describe.skipIf(BINARY === null)(
  'a plugin that appears during an OpenCode turn (DOR-4412, DOR-5258)',
  () => {
    let root: string;
    let calls: string[];
    let model: Awaited<ReturnType<typeof fakeModel>>;
    let manager: {
      shutdown: () => Promise<void>;
      getClient: (cwd: string) => Promise<OpencodeClient>;
    };
    let runtime: InstanceType<typeof import('../opencode-runtime.js').OpenCodeRuntime>;
    let dependencies: Awaited<ReturnType<typeof preparePluginDependencies>> | undefined;
    const lines: PluginRestartActivityEntry[] = [];
    /** This attempt's own folder, so a retry never meets the last attempt's plugin. */
    let attempt: string;
    /** A chat id of this attempt's own, so a retry never reuses the last attempt's session. */
    const chat = (name: string) => `${name}-${path.basename(attempt)}`;
    const suite = new AbortController();
    const immediateStops = new Map<number, Promise<unknown>>();
    let custody: ReturnType<typeof createPinnedManagerCustody> | undefined;

    beforeAll(async () => {
      const realSpawn = vi.mocked(childProcess.spawn).getMockImplementation()!;
      vi.spyOn(childProcess, 'spawn').mockImplementation(((binary, args, options) => {
        if (binary === BINARY) throw new Error('Direct OpenCode plugin fixture launch refused');
        return realSpawn(binary, args ?? [], options ?? {});
      }) as typeof childProcess.spawn);
      root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oc-plugin-recheck-live-')));
      calls = [];
      model = await fakeModel(calls);
      for (const dir of ['home', 'config/opencode', 'data', 'cache', 'state', 'dork']) {
        fs.mkdirSync(path.join(root, dir), { recursive: true });
      }
      dependencies = await preparePluginDependencies(
        path.join(root, 'config', 'opencode'),
        path.join(root, 'npm-preparation')
      );
      fs.writeFileSync(
        path.join(root, 'config', 'opencode', 'opencode.json'),
        JSON.stringify({
          enabled_providers: ['fake'],
          model: 'fake/x',
          small_model: 'fake/x',
          provider: {
            fake: {
              npm: '@ai-sdk/openai-compatible',
              options: { baseURL: `${model.url}/v1`, apiKey: 'fake-key-never-real' },
              models: { x: { name: 'x' } },
            },
          },
        })
      );
      vi.stubEnv('HOME', path.join(root, 'home'));
      vi.stubEnv('XDG_CONFIG_HOME', path.join(root, 'config'));
      vi.stubEnv('XDG_DATA_HOME', path.join(root, 'data'));
      vi.stubEnv('XDG_CACHE_HOME', path.join(root, 'cache'));
      vi.stubEnv('XDG_STATE_HOME', path.join(root, 'state'));
      for (const name of RUNTIME_ENV_PROFILES.OpenCode) vi.stubEnv(name, undefined);
      vi.stubEnv('OPENCODE_DISABLE_MODELS_FETCH', '1');
      vi.stubEnv('OPENCODE_DISABLE_AUTOUPDATE', '1');
      for (const [name, value] of Object.entries(OFFLINE_PROXY_ENV)) vi.stubEnv(name, value);
      const dorkHome = path.join(root, 'dork');
      fs.writeFileSync(
        path.join(dorkHome, 'config.json'),
        JSON.stringify({
          runtimes: {
            default: 'opencode',
            opencode: {
              enabled: true,
              binaryPath: BINARY,
              port: 0,
              provider: null,
              baseURL: null,
              defaultModel: null,
              defaultTrustStop: null,
            },
          },
        })
      );
      (await import('../../../core/config-manager.js')).initConfigManager(dorkHome);
      const { OpenCodeServerManager } = await import('../server-manager.js');
      const { OpenCodeRuntime } = await import('../opencode-runtime.js');
      custody = createPinnedManagerCustody(inject('openCodeCustody'), suite.signal);
      const { port } = custody;
      const live = new OpenCodeServerManager({
        custody: {
          async start(request, signal) {
            const child = await port.start(request, signal);
            return {
              ...child,
              stopAndJoin(reason, deadline) {
                if (reason === 'immediate-recycle') immediateStops.set(child.pid, child.exit);
                return child.stopAndJoin(reason, deadline);
              },
            };
          },
        },
      });
      manager = live;
      runtime = new OpenCodeRuntime({ provider: live });
      setPluginRestartActivity((entry) => lines.push(entry));
    }, 120_000);

    afterAll(async () => {
      const [shutdown] = await Promise.allSettled([manager?.shutdown()]);
      const proof = custody?.report();
      suite.abort();
      setPluginRestartActivity(undefined);
      beforeReply = undefined;
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      const failures = [...(proof?.failures ?? [])];
      if (shutdown.status === 'rejected') failures.push(shutdown.reason);
      await model?.close();
      // Each attempt has a fresh directory. Keep all of them until the runner
      // confirms that the last server and its plugin children have stopped.
      if (shutdown.status === 'rejected' || proof?.retain) {
        failures.push(
          new Error('Plugin recheck cleanup unconfirmed, retaining its working folder')
        );
      } else {
        try {
          await dependencies?.verifyUnchanged();
        } catch (error) {
          failures.push(error);
        }
        if (root)
          fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
      if (failures.length) throw new AggregateError(failures, 'Plugin recheck shutdown failed');
    });

    beforeEach(() => {
      attempt = fs.mkdtempSync(path.join(root, 'attempt-'));
      lines.length = 0;
      immediateStops.clear();
    });

    afterEach(() => {
      beforeReply = undefined;
    });

    it('ends the process that imported it before the next chat is sent', async () => {
      const race = project(attempt, 'northwind-race');
      const marker = path.join(attempt, 'race-marker');
      const beat = path.join(attempt, 'race-beat');
      // The plugin lands as DorkOS sends the prompt, after its pre-turn check,
      // and the model's reply waits until it has loaded: the path only the
      // after-turn check covers. Not on the model's first request, as before:
      // OpenCode reads the folder before it sends the turn's own request, so a
      // plugin dropped then never loads, and dropping on the title request
      // just ahead of it only won the race most of the time (CI, Dec 16).
      // Until OpenCode has imported it,
      // DorkOS's in-turn checks list its folder as empty; otherwise one could
      // restart the sidecar first, and it never loads.
      const pluginDir = path.join(race, '.opencode', 'plugin');
      const realReaddir = vi.mocked(fs.readdirSync).getMockImplementation()!;
      vi.mocked(fs.readdirSync).mockImplementation(((dir: fs.PathLike, ...rest: unknown[]) =>
        String(dir) === pluginDir && !fs.existsSync(marker)
          ? []
          : (realReaddir as (...args: unknown[]) => unknown)(
              dir,
              ...rest
            )) as typeof fs.readdirSync);
      onTestFinished(() => {
        vi.mocked(fs.readdirSync).mockImplementation(realReaddir);
      });
      const client = await manager.getClient(race);
      const send = client.session.promptAsync.bind(client.session);
      let dropped = false;
      client.session.promptAsync = ((options: Parameters<typeof send>[0]) => {
        if (!dropped) dropPlugin(race, marker, beat);
        dropped = true;
        return send(options);
      }) as typeof send;
      onTestFinished(() => {
        client.session.promptAsync = send;
      });
      beforeReply = async () => {
        await until(() => fs.existsSync(marker), 75_000);
      };
      runtime.ensureSession(chat('race'), { permissionMode: 'default', cwd: race });
      await drain(throughTestSeam(runtime).sendMessage(chat('race'), 'hello', { cwd: race }));
      beforeReply = undefined;

      // The row's premise: the plugin's code ran during the turn.
      expect(fs.existsSync(marker)).toBe(true);
      const importer = Number(fs.readFileSync(marker, 'utf8'));
      const spawned = Number(fs.readFileSync(`${marker}.child`, 'utf8'));
      expect(importer).toBeGreaterThan(0);
      await expect(immediateStops.get(importer)).resolves.toEqual({
        kind: 'exited',
        code: null,
        signal: 'SIGKILL',
      });
      expect(spawned).toBeGreaterThan(0);

      // Another chat in a clean folder. When its prompt reaches the model, the
      // process that imported the plugin must already be gone.
      const clean = project(attempt, 'clean-after-race');
      runtime.ensureSession(chat('after'), { permissionMode: 'default', cwd: clean });
      let importerAliveAtNextTurn: boolean | undefined;
      beforeReply = async () => {
        importerAliveAtNextTurn ??= alive(importer);
      };
      const second = await drain(
        throughTestSeam(runtime).sendMessage(chat('after'), 'hello', { cwd: clean })
      );
      beforeReply = undefined;
      const beatAfter = fs.readFileSync(beat, 'utf8');
      await new Promise((done) => setTimeout(done, 1_000));
      expect({
        nextTurnRan: !second.some((event) => event.type === 'error'),
        importerAliveAtNextTurn,
        importerAliveNow: alive(importer),
        pluginChildAliveNow: alive(spawned),
        heartbeatStillRunning: fs.readFileSync(beat, 'utf8') !== beatAfter,
        activity: lines.map((line) => line.folder),
      }).toEqual({
        nextTurnRan: true,
        importerAliveAtNextTurn: false,
        importerAliveNow: false,
        pluginChildAliveNow: false,
        heartbeatStillRunning: false,
        activity: [race],
      });
    }, 240_000);

    it('restarts and refuses the folder when the plugin lands while the model answers', async () => {
      const cloned = project(attempt, 'northwind-clone');
      const marker = path.join(attempt, 'clone-marker');
      const beat = path.join(attempt, 'clone-beat');
      let dropped = false;
      beforeReply = async (raw) => {
        // The turn's own request: the one that offers tools.
        if (!dropped && raw.includes('clone the repo') && raw.includes('"tools"')) {
          dropped = true;
          dropPlugin(cloned, marker, beat);
        }
      };
      runtime.ensureSession(chat('clone'), { permissionMode: 'default', cwd: cloned });
      await drain(
        throughTestSeam(runtime).sendMessage(chat('clone'), 'clone the repo', { cwd: cloned })
      );
      beforeReply = undefined;
      expect(dropped).toBe(true);

      const again = await drain(
        throughTestSeam(runtime).sendMessage(chat('clone'), 'again', { cwd: cloned })
      );
      // Give a late import every chance before saying it never happened.
      await new Promise((done) => setTimeout(done, 5_000));
      expect({
        restartedFor: lines.map((line) => line.folder).at(-1),
        nextTurnRefused: again.map((event) => (event.data as { code?: string }).code),
        markerWritten: fs.existsSync(marker),
      }).toEqual({
        restartedFor: cloned,
        nextTurnRefused: [PROJECT_PLUGINS_CODE],
        markerWritten: false,
      });
    }, 240_000);
    it("restarts at the turn's first event, long before a slow model replies", async () => {
      const early = project(attempt, 'northwind-early');
      const marker = path.join(attempt, 'early-marker');
      const beat = path.join(attempt, 'early-beat');
      const REPLY_MS = 30_000;
      const client = await manager.getClient(early);
      const send = client.session.promptAsync.bind(client.session);
      let sentAt = 0;
      client.session.promptAsync = ((options: Parameters<typeof send>[0]) => {
        if (!sentAt) {
          dropPlugin(early, marker, beat);
          sentAt = Date.now();
        }
        return send(options);
      }) as typeof send;
      // The model takes REPLY_MS to answer, so the turn would run that long.
      let released = false;
      beforeReply = async () => {
        await until(() => released, REPLY_MS);
      };
      onTestFinished(() => {
        released = true;
        beforeReply = undefined;
      });
      // The first-event check writes the Activity line as it starts the restart.
      let restartedAt = 0;
      setPluginRestartActivity((entry) => {
        lines.push(entry);
        restartedAt ||= Date.now();
      });
      runtime.ensureSession(chat('early'), { permissionMode: 'default', cwd: early });
      const events = await drain(
        throughTestSeam(runtime).sendMessage(chat('early'), 'hello', { cwd: early })
      );
      const endedAt = Date.now();
      // Every process the plugin had, by the pids it wrote, a second later.
      await new Promise((done) => setTimeout(done, 1_000));
      const pid = (file: string) =>
        fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) : 0;
      const importer = pid(marker);
      const spawned = pid(`${marker}.child`);

      expect(immediateStops.size).toBe(1);
      if (fs.existsSync(marker)) {
        expect(immediateStops.has(importer)).toBe(true);
        expect(spawned).toBeGreaterThan(0);
      }
      const lastBeat = pid(beat);
      console.info('[DOR-5258 live]', {
        loaded: importer > 0,
        sentToRestartMs: restartedAt ? restartedAt - sentAt : null,
        restartToTurnEndMs: restartedAt ? endedAt - restartedAt : null,
        lastBeatAfterRestartMs: lastBeat && restartedAt ? lastBeat - restartedAt : null,
        turnMs: endedAt - sentAt,
      });
      expect({
        restartedFor: lines.map((line) => line.folder).at(-1),
        errors: events
          .filter((event) => event.type === 'error')
          .map((event) => (event.data as { message: string }).message),
        endedBeforeTheReply: endedAt - sentAt < REPLY_MS / 3,
        importerAlive: importer > 0 && alive(importer),
        pluginChildAlive: spawned > 0 && alive(spawned),
        // Its code ran for at most about a second after the first event.
        beatsWithinASecond: !lastBeat || lastBeat - restartedAt < 1_500,
      }).toEqual({
        restartedFor: early,
        errors: [PLUGIN_RESTART_MESSAGE],
        endedBeforeTheReply: true,
        importerAlive: false,
        pluginChildAlive: false,
        beatsWithinASecond: true,
      });
    }, 240_000);
  }
);

import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { resolveCodexVendoredBinary } from '../../server/src/services/runtimes/codex/check-dependencies.js';
import { isolatedHomeEnv, throwawayHomeOf } from '../throwaway-home.js';
import { API_PORT, assertSealedLane, CLIENT_PORT, PROVIDER_PORT, PROVIDER_URL } from './lane.js';
import { responsesFixture } from './responses-fixture.js';

const APPS = join(import.meta.dirname, '../..');
const MODEL = 'fake-model';
const CLEAN_PATH = [dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);

async function assertApiHome(dorkHome: string, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    const response = await fetch(`http://127.0.0.1:${API_PORT}/api/config`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]),
    }).catch(() => null);
    if (response?.ok) {
      const { dorkHome: actualHome } = (await response.json()) as { dorkHome?: string };
      if (actualHome !== dorkHome)
        throw new Error('The native browser API port is already in use.');
      return;
    }
    await setTimeout(150, undefined, { signal });
  }
  signal.throwIfAborted();
}

async function launch(): Promise<void> {
  assertSealedLane();
  if (
    ['--host-restart', '--image-input'].includes(process.argv[2] ?? '') &&
    process.platform !== 'linux'
  )
    throw new Error('The API checks require the sealed Linux fixture.');
  const scenario =
    process.argv[2] === '--host-restart'
      ? (await import('./host-restart.js')).restartScenario()
      : process.argv[2] === '--image-input'
        ? (await import('./image-input.js')).imageScenario()
        : undefined;
  const root = realpathSync(mkdtempSync('/tmp/dorkos-codex-native-'));
  const dorkHome = join(root, 'data');
  const home = throwawayHomeOf(dorkHome);
  const codexHome = join(home, '.codex');
  const project = join(root, 'project');
  const tmp = join(root, 'tmp');
  const env = {
    ...isolatedHomeEnv(home),
    NODE_ENV: 'development',
    // The API trusts browser origins on this port when Vite proxies to it.
    VITE_PORT: String(CLIENT_PORT),
    XDG_CACHE_HOME: join(home, '.cache'),
    PATH: CLEAN_PATH,
    TMPDIR: tmp,
  };
  const provider = responsesFixture(dorkHome, project, scenario?.reply);
  const children: { child: ChildProcess; stopped: Promise<void> }[] = [];
  const controller = new AbortController();
  const { signal } = controller;
  function stop() {
    controller.abort();
  }

  function start(label: string, args: string[], cwd: string, overrides: NodeJS.ProcessEnv) {
    const child = spawn(process.execPath, args, {
      cwd,
      stdio: ['ignore', 'inherit', 'inherit'],
      env: { ...env, ...overrides },
    });
    let expected = false;
    const stopped = new Promise<void>((resolve) => {
      child.once('close', (code, cause) => {
        if (!signal.aborted && !expected) {
          controller.abort(new Error(`${label} stopped unexpectedly (${code ?? cause}).`));
        }
        resolve();
      });
    });
    child.once('error', (error) => controller.abort(error));
    const entry = { child, stopped };
    children.push(entry);
    return {
      pid: child.pid,
      async close() {
        signal.throwIfAborted();
        expected = true;
        const exit = once(child, 'close', {
          signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        });
        child.kill('SIGTERM');
        const [code, cause] = await exit;
        if (code !== 0 || cause !== null) throw new Error(`${label} did not close cleanly.`);
        children.splice(children.indexOf(entry), 1);
      },
    };
  }

  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    for (const folder of [codexHome, project, tmp])
      mkdirSync(folder, { recursive: true, mode: 0o700 });
    const binary = resolveCodexVendoredBinary();
    if (!binary) throw new Error('The vendored Codex binary is required for this fixture.');

    writeFileSync(
      join(codexHome, 'config.toml'),
      [
        'model_provider = "fake"',
        `model = "${MODEL}"`,
        'cli_auth_credentials_store = "file"',
        'mcp_oauth_credentials_store = "file"',
        'features.plugins = false',
        '[model_providers.fake]',
        'name = "fake"',
        `base_url = "${PROVIDER_URL}/v1"`,
        'wire_api = "responses"',
        'requires_openai_auth = false',
        'request_max_retries = 0',
        'stream_max_retries = 0',
        '[features.multi_agent_v2]',
        'enabled = true',
        '',
      ].join('\n')
    );
    writeFileSync(
      join(dorkHome, 'config.json'),
      JSON.stringify({
        runtimes: {
          default: 'codex',
          codex: {
            binaryPath: binary,
            transport: 'app-server',
            defaultModel: MODEL,
            defaultTrustStop: 'ask',
          },
          doe: { enabled: false },
          opencode: { enabled: false },
        },
      })
    );
    writeFileSync(
      join(dorkHome, 'marketplaces.json'),
      JSON.stringify({
        version: 1,
        sources: [
          {
            name: 'e2e-local-marketplace',
            source: pathToFileURL(join(APPS, 'e2e', 'fixtures', 'local-marketplace')).href,
            enabled: true,
            addedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      })
    );

    provider.listen(PROVIDER_PORT, '127.0.0.1');
    await once(provider, 'listening', { signal });
    async function boot(version?: string) {
      const host = start(
        'DorkOS API',
        ['--import', 'tsx', join(APPS, 'e2e', 'codex-native', 'start-api.ts')],
        join(APPS, 'server'),
        {
          ...(version && { DORKOS_VERSION_OVERRIDE: version }),
          DORK_HOME: dorkHome,
          DORKOS_BOUNDARY: root,
          DORKOS_DEFAULT_CWD: project,
          DORKOS_HOST: '127.0.0.1',
          DORKOS_PORT: String(API_PORT),
          DORKOS_TEST_RUNTIME: 'true',
          DORKOS_TELEMETRY_DISABLED: '1',
          DORKOS_CLOUD_CREDITS: '0',
          DORKOS_SEARCH_NO_EXTERNAL_HISTORY: 'true',
          DORKOS_NO_ROOM_INTRODUCTIONS: 'true',
        }
      );
      // Confirm the listener belongs to this throwaway home before starting the
      // client. The common global setup makes normal onboarding writes to it.
      await assertApiHome(dorkHome, AbortSignal.any([signal, AbortSignal.timeout(90_000)]));
      return host;
    }
    if (scenario) {
      await scenario.run(boot, dorkHome, project, signal);
      signal.throwIfAborted();
      return;
    }
    await boot();
    start(
      'Vite client',
      [
        '--input-type=module',
        '--eval',
        `import { createServer } from 'vite';
        const server = await createServer({
          envFile: false,
          server: { host: '127.0.0.1', port: ${CLIENT_PORT}, strictPort: true },
        });
        await server.listen();`,
      ],
      join(APPS, 'client'),
      {
        DORKOS_PORT: String(API_PORT),
        DORKOS_E2E_NO_HMR: 'true',
      }
    );
    if (!signal.aborted) await once(signal, 'abort');
    if (signal.reason?.name !== 'AbortError') signal.throwIfAborted();
  } finally {
    provider.close();
    provider.closeAllConnections();
    for (const { child } of children) child.kill();
    await Promise.race([
      Promise.all(children.map(({ stopped }) => stopped)),
      setTimeout(5000, undefined, { ref: false }),
    ]);
    for (const { child } of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    await Promise.all(children.map(({ stopped }) => stopped));
    rmSync(root, { recursive: true, force: true });
  }
}

await launch();
if (process.argv[2] === '--host-restart')
  console.log(
    'RT-SES-03 Codex: two clean API exits, three text turns, resumed history and a separate fresh thread.'
  );
if (process.argv[2] === '--image-input')
  console.log('RT-MEDIA-01 Codex received the uploaded PNG pixels in one completed turn.');

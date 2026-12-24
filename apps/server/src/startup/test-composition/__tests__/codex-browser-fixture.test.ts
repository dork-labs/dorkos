import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { NetworkInterfaceInfo } from 'node:os';
import { join } from 'node:path';
import { loadCeilingMs } from '@dorkos/shared/test-budget';
import { createTestDb } from '@dorkos/test-utils/db';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const networkInterfaces = vi.hoisted(() => vi.fn<() => NodeJS.Dict<NetworkInterfaceInfo[]>>());
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  networkInterfaces,
}));

// Loading and registering the runtimes cold takes past 5s in a fresh worker, so the
// tests that call registerRuntimes get the same limit as the module load.
const LOAD_MS = Math.min(60_000, loadCeilingMs(10_000));

describe.skipIf(process.platform === 'win32')('native Codex browser fixture composition', () => {
  let root: string;
  let dorkHome: string;
  let project: string;
  let binaryPath: string;
  let db: ReturnType<typeof createTestDb>;
  let startup: typeof import('../../runtimes.js');
  let config: typeof import('../../../services/core/config-manager.js');
  let runtimes: typeof import('../../../services/core/runtime-registry.js');

  beforeAll(() => {
    db = createTestDb();
  });

  afterAll(() => db.$client.close());

  beforeEach(async () => {
    vi.resetModules();
    root = mkdtempSync(join(realpathSync('/tmp'), 'dorkos-codex-native-'));
    dorkHome = join(root, 'data');
    project = join(root, 'project');
    binaryPath = join(root, 'verified-codex-fixture');
    const home = join(dorkHome, 'home');
    const codexHome = join(home, '.codex');
    for (const folder of [codexHome, project]) mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(dorkHome, 'config.json'),
      JSON.stringify({
        runtimes: {
          codex: { enabled: true, binaryPath },
          opencode: { enabled: true, binaryPath },
        },
      })
    );
    vi.stubEnv('DORKOS_TEST_RUNTIME', 'true');
    vi.stubEnv('DORKOS_TEST_RUNTIME_DOE', 'false');
    vi.stubEnv('DORKOS_TEST_RUNTIME_SECONDARY', 'false');
    vi.stubEnv('DORKOS_TEST_RUNTIME_CLAUDE_ALIAS', 'false');
    vi.stubEnv('DORKOS_REPLAY_RECORDING', undefined);
    vi.stubEnv('DORKOS_SERVER_ROLE', 'computer');
    vi.stubEnv('DORKOS_HOST', '127.0.0.1');
    vi.stubEnv('DORK_HOME', dorkHome);
    vi.stubEnv('HOME', home);
    vi.stubEnv('CODEX_HOME', codexHome);
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, '.claude'));
    vi.stubEnv('DORKOS_DEFAULT_CWD', project);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected external request')));
    networkInterfaces.mockReturnValue({
      lo: [
        {
          internal: true,
          address: '127.0.0.1',
          family: 'IPv4',
          netmask: '255.0.0.0',
          mac: '00:00:00:00:00:00',
          cidr: '127.0.0.1/8',
        },
      ],
    });
    // One at a time, and with what the test-mode branch imports on demand, so
    // the first cold load spends this hook's load budget, not a case's 5 s. One
    // at a time also guards against Vitest's runner handing a second import a
    // half-built module when shared code has an import cycle.
    startup = await import('../../runtimes.js');
    config = await import('../../../services/core/config-manager.js');
    runtimes = await import('../../../services/core/runtime-registry.js');
    await import('../../../services/runtimes/test-mode/test-mode-runtime.js');
    await import('../scenario-world.js');
    await import('../compose-test-cloud.js');
  }, LOAD_MS);

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  async function compose(install: boolean) {
    const { installCodexBrowserFixture } = await import('../codex-browser-fixture.js');
    const fixture = { dorkHome, project, binaryPath };
    if (install) {
      installCodexBrowserFixture(fixture);
      expect(() => installCodexBrowserFixture(fixture)).toThrow('unused test-mode startup');
    }
    const { runtimeRegistry } = runtimes;
    config.initConfigManager(dorkHome);
    runtimeRegistry.setDb(db);
    const result = await startup.registerRuntimes({
      db,
      dorkHome,
      currentCreditsRelay: () => null,
    });
    expect(result.creditsRelay).toBeNull();
    expect(runtimeRegistry.getDefaultType()).toBe('test-mode');
    expect(() => installCodexBrowserFixture(fixture)).toThrow('unused test-mode startup');
    return runtimeRegistry;
  }

  it(
    'keeps ordinary test mode scripted when the saved config enables native runtimes',
    async () => {
      const registry = await compose(false);
      expect(registry.listRuntimes().map(({ type }) => type)).toEqual(['test-mode']);
    },
    LOAD_MS
  );

  it(
    'registers the real Codex adapter only for the explicit isolated fixture',
    async () => {
      const registry = await compose(true);
      const { CodexRuntime } = await import('../../../services/runtimes/codex/index.js');
      expect(registry.listRuntimes().map(({ type }) => type)).toEqual(['test-mode', 'codex']);
      expect(registry.get('codex')).toBeInstanceOf(CodexRuntime);
    },
    LOAD_MS
  );

  it('refuses to arm outside test mode or without an isolated loopback interface', async () => {
    const { installCodexBrowserFixture } = await import('../codex-browser-fixture.js');
    const fixture = { dorkHome, project, binaryPath };
    vi.stubEnv('DORKOS_TEST_RUNTIME', 'false');
    expect(() => installCodexBrowserFixture(fixture)).toThrow('unused test-mode startup');
    vi.stubEnv('DORKOS_TEST_RUNTIME', 'true');
    networkInterfaces.mockReturnValue({});
    expect(() => installCodexBrowserFixture(fixture)).toThrow('only a loopback network interface');
  });
});

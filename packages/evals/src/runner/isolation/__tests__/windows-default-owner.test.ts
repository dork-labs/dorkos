import { expect, it, vi } from 'vitest';
import { ChildProcessLauncher, defaultChildLauncher } from '../child-process-launcher.js';

const key = 'DORKOS_TEST_CUSTODY_WINDOWS_MANIFEST_SHA256';

it('requires the runner’s prepared guardian only for Windows OpenCode and never falls back to direct launch', async () => {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const opts = { serverEntry: 'C:\\fixture\\stub', nodeExecPath: 'C:\\fixture\\unused.exe' };
  const choose = () => defaultChildLauncher(true, undefined, opts);
  Object.defineProperty(process, 'platform', { ...original, value: 'win32' });
  try {
    vi.stubEnv(key, undefined);
    expect(defaultChildLauncher(false, undefined, opts)).toBeInstanceOf(ChildProcessLauncher);
    expect(choose).toThrow('build:run-custody:windows');
    vi.stubEnv(key, 'invalid');
    expect(choose).toThrow(key);
    vi.stubEnv(key, '0'.repeat(64));
    const launcher = choose();
    expect(launcher).not.toBeInstanceOf(ChildProcessLauncher);
    // Even an installed helper will not match this independent digest.
    await expect(
      launcher.launch({
        dorkHome: 'C:\\fixture\\.dork',
        host: '127.0.0.1',
        port: 1,
        env: { [key]: 'invalid' },
      })
    ).rejects.toThrow('build:run-custody:windows');
  } finally {
    Object.defineProperty(process, 'platform', original);
    vi.unstubAllEnvs();
  }
});

/** One verified OpenCode server in the eval Job. No account, prompt or inference. */
import assert from 'node:assert/strict';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { setTimeout } from 'node:timers';
import { URL } from 'node:url';

const source = (path) => new URL(path, import.meta.resolve('@dorkos/server'));
const pins = () => import(source('services/runtimes/opencode/__tests__/pinned-opencode.ts'));

/** Resolve the test-only dependency independently in the runner and its child. */
export async function windowsPeer() {
  assert.equal(process.platform, 'win32');
  assert.equal(process.arch, 'x64');
  const { resolveOpenCodePlatformManifest } = await import('@dorkos/test-utils/opencode-binary');
  const { OPENCODE_PIN, sha256Of } = await pins();
  const platform = 'windows-x64-baseline';
  const pin = OPENCODE_PIN.windowsLayout.find(({ key }) => key === platform);
  assert.equal(pin?.arch, process.arch);
  const manifest = resolveOpenCodePlatformManifest(platform);
  const installed = JSON.parse(await readFile(manifest, 'utf8'));
  assert.equal(installed.name, 'opencode-' + platform);
  assert.equal(installed.version, OPENCODE_PIN.version);
  const binary = await realpath(join(dirname(manifest), 'bin', 'opencode.exe'));
  assert.equal(sha256Of(binary), pin.sha256);
  return binary;
}

/** Keep the configured sidecar alive through the observation window. */
export async function startWindowsPeer() {
  assert.equal(process.env.DO_NOT_TRACK, '1');
  const { initConfigManager } = await import(source('services/core/config-manager.ts'));
  const { composeOpenCodeSidecarOwnership } = await import(
    source('startup/runtimes/opencode-sidecar.ts')
  );
  const { OpenCodeServerManager } = await import(
    source('services/runtimes/opencode/server-manager.ts')
  );
  const { OFFLINE_PROXY_ENV } = await pins();
  const { HOME: home, DORK_HOME: data } = process.env;
  assert.equal(data, join(home, '.dork'));
  const settings = initConfigManager(data).get('runtimes').opencode;
  assert.equal(settings.binaryPath, await windowsPeer());
  assert.equal(settings.port, 0);
  assert.equal(settings.provider, 'fixture');
  Object.assign(process.env, OFFLINE_PROXY_ENV, {
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    OPENCODE_DISABLE_MODELS_FETCH: '1',
    npm_config_offline: 'true',
  });
  const custody = composeOpenCodeSidecarOwnership(data);
  assert.equal(custody?.managedOnly, true);
  const manager = new OpenCodeServerManager({ custody, runsOnCredits: () => false });
  // Rescue a failed witness well after the observer's deadline. Never count this as cleanup.
  setTimeout(async () => {
    await manager.shutdown();
    process.exit(1);
  }, 60_000).unref();
  try {
    await manager.getClient(home);
    const child = manager.child;
    assert.ok(child?.pid && child.exitCode === null && child.signalCode === null);
    assert.equal(child.spawnfile, settings.binaryPath);
    return child.pid;
  } catch (error) {
    await manager.shutdown();
    throw error;
  }
}

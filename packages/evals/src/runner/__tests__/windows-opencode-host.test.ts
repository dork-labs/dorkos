import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { resolveHostOpenCodeBinary } from '../opencode-sandbox.js';
import { managedOpenCodeFixture } from './fixtures/managed-opencode.js';

it('accepts only the pinned Windows native image for the host architecture', async () => {
  const { OPENCODE_PACKAGE_VERSION } = await import('@dorkos/server/opencode-host');
  const home = await mkdtemp(path.join(tmpdir(), 'eval-opencode-'));
  try {
    const { exe, install } = await managedOpenCodeFixture(home, 'x64');
    const resolve = (arch: NodeJS.Architecture) =>
      resolveHostOpenCodeBinary({ dorkHome: home, platform: 'win32', arch });
    expect(await resolve('x64')).toBeUndefined();
    await install('0.0.0');
    expect(await resolve('x64')).toBeUndefined();
    await install(OPENCODE_PACKAGE_VERSION);
    expect(await resolve('arm64')).toBeUndefined();
    expect(await resolve('x64')).toBe(exe);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

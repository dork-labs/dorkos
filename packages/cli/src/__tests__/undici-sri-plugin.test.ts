import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type Plugin } from 'esbuild';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertNoGetHashesUnder,
  undiciSriNoGetHashesPlugin,
} from '../../scripts/bundle-guards/undici-sri-plugin.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
// The Slack connection is what brings undici into the server bundle.
const undiciDir = path.dirname(
  createRequire(path.join(ROOT, 'packages/relay/package.json')).resolve('undici')
);
const SRI_MODULE = path.join(undiciDir, 'lib/web/subresource-integrity/subresource-integrity.js');

const temps: string[] = [];
afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'undici-sri-plugin-'));
  temps.push(dir);
  return dir;
}

/** Bundle undici's real SRI module the way the CLI build does, into `out`. */
async function bundleSri(out: string, plugins: Plugin[]): Promise<string> {
  const outfile = path.join(out, 'sri.cjs');
  await build({
    entryPoints: [SRI_MODULE],
    bundle: true,
    platform: 'node',
    target: 'node22.22',
    format: 'cjs',
    outfile,
    plugins,
    logLevel: 'silent',
  });
  return outfile;
}

describe('undiciSriNoGetHashesPlugin (startup freeze, item 66)', () => {
  it('leaves no getHashes call in the bundle, which the unpatched bundle has', async () => {
    const plain = await tempDir();
    await bundleSri(plain, []);
    await expect(assertNoGetHashesUnder([plain])).rejects.toThrow(/calls crypto\.getHashes\(\)/);

    const patched = await tempDir();
    await bundleSri(patched, [undiciSriNoGetHashesPlugin()]);
    await expect(assertNoGetHashesUnder([patched])).resolves.toBeUndefined();
  });

  it('keeps subresource integrity working', async () => {
    const outfile = await bundleSri(await tempDir(), [undiciSriNoGetHashesPlugin()]);
    const sri = createRequire(import.meta.url)(outfile) as {
      isValidSRIHashAlgorithm: (algorithm: string) => boolean;
      bytesMatch: (bytes: Uint8Array, metadata: string) => boolean;
    };
    const bytes = Buffer.from('made-up payload');
    const digest = createHash('sha384').update(bytes).digest('base64');

    for (const algorithm of ['sha256', 'sha384', 'sha512']) {
      expect(sri.isValidSRIHashAlgorithm(algorithm)).toBe(true);
    }
    expect(sri.bytesMatch(bytes, `sha384-${digest}`)).toBe(true);
    expect(sri.bytesMatch(Buffer.from('other payload'), `sha384-${digest}`)).toBe(false);
  });

  it('fails the build when undici no longer has the line it replaces', async () => {
    const fake = path.join(
      await tempDir(),
      'node_modules/undici/lib/web/subresource-integrity/subresource-integrity.js'
    );
    await mkdir(path.dirname(fake), { recursive: true });
    await writeFile(fake, "module.exports = require('node:crypto').getHashes();\n");

    await expect(
      build({
        entryPoints: [fake],
        bundle: true,
        platform: 'node',
        write: false,
        plugins: [undiciSriNoGetHashesPlugin()],
        logLevel: 'silent',
      })
    ).rejects.toThrow(/undici changed this module/);
  });
});

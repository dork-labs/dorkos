import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Plugin } from 'esbuild';

/**
 * The one call this plugin removes, exactly as undici writes it at the top of
 * `lib/web/subresource-integrity/subresource-integrity.js`.
 */
export const UNDICI_SRI_GET_HASHES = 'const cryptoHashes = crypto.getHashes()';

/**
 * What it becomes: the three algorithms undici then filters that list down to.
 * Every Node build that has `crypto` at all ships SHA-256, SHA-384 and SHA-512,
 * so the filter it feeds keeps all three either way.
 */
export const UNDICI_SRI_STATIC_HASHES = "const cryptoHashes = ['sha256', 'sha384', 'sha512']";

/** The module, by its path inside any undici install (either separator). */
const UNDICI_SRI_MODULE =
  /[\\/]undici[\\/]lib[\\/]web[\\/]subresource-integrity[\\/]subresource-integrity\.js$/;

/**
 * esbuild plugin that keeps `crypto.getHashes()` out of a bundle's import path
 * (startup freeze, item 66).
 *
 * undici calls `crypto.getHashes()` when its subresource-integrity module
 * loads, and the Slack connection loads undici at server import. On Node 22
 * that call can deadlock against Node's own background thread that loads the
 * CA certificates: the main thread waits on an OpenSSL write lock the loader
 * holds for read, and `dorkos` hangs with no output (about 1 cold boot in 17
 * in QA's runs). The answer the call gives is never in doubt, so the plugin
 * writes it in.
 *
 * It fails the build if undici's text changes, rather than quietly shipping
 * the call again. {@link assertNoGetHashes} then checks the finished bundle.
 *
 * @returns The configured esbuild plugin.
 */
export function undiciSriNoGetHashesPlugin(): Plugin {
  return {
    name: 'undici-sri-no-gethashes',
    setup(build) {
      build.onLoad({ filter: UNDICI_SRI_MODULE }, async (args) => {
        const source = await readFile(args.path, 'utf8');
        const occurrences = source.split(UNDICI_SRI_GET_HASHES).length - 1;
        if (occurrences !== 1) {
          throw new Error(
            `${args.path}: expected undici's import-time "${UNDICI_SRI_GET_HASHES}" exactly once, ` +
              `found it ${occurrences} times. undici changed this module: check whether it still ` +
              'calls crypto.getHashes() when it loads (startup freeze, item 66) and update ' +
              'packages/cli/scripts/bundle-guards/undici-sri-plugin.ts.'
          );
        }
        return {
          contents: source.replace(UNDICI_SRI_GET_HASHES, UNDICI_SRI_STATIC_HASHES),
          loader: 'js',
        };
      });
    },
  };
}

/**
 * Fail the build if a bundle still calls `crypto.getHashes()` anywhere. A new
 * dependency that calls it at import would bring the startup freeze back.
 *
 * @param label - Which bundle it is, for the error message.
 * @param code - The bundle's text.
 * @throws If the bundle contains a `getHashes(` call.
 */
export function assertNoGetHashes(label: string, code: string): void {
  if (/\bgetHashes\s*\(/.test(code)) {
    throw new Error(
      `The ${label} bundle calls crypto.getHashes(). At import it can hang startup forever ` +
        '(startup freeze, item 66). Find the dependency that calls it and keep the call off the ' +
        'import path, as packages/cli/scripts/bundle-guards/undici-sri-plugin.ts does for undici.'
    );
  }
}

/**
 * {@link assertNoGetHashes} over every `.js`, `.cjs` and `.mjs` file under the
 * given folders (recursively), so a bundle added later is checked too.
 *
 * @param dirs - Output folders that hold the Node bundles.
 * @throws If any file there calls `getHashes(`.
 */
export async function assertNoGetHashesUnder(dirs: readonly string[]): Promise<void> {
  for (const dir of dirs) {
    for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.(?:c|m)?js$/.test(entry.name)) continue;
      const file = path.join(entry.parentPath, entry.name);
      assertNoGetHashes(path.relative(path.dirname(dir), file), await readFile(file, 'utf8'));
    }
  }
}

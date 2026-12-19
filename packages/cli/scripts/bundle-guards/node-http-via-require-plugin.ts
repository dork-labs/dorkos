import { createRequire } from 'node:module';
import type { Plugin } from 'esbuild';

/** The virtual namespace the plugin serves `node:http` from. */
const NAMESPACE = 'node-http-via-require';

/** `http` and `node:http`, the two names an ES `import` can use for it. */
const HTTP_SPECIFIER = /^(?:node:)?http$/;

/**
 * The names `node:http` exports as plain values on the Node that runs the build.
 *
 * Getters are left out on purpose. Three of them (`WebSocket`, `CloseEvent`,
 * `MessageEvent`) load Node's bundled undici, which calls `crypto.getHashes()`
 * as it loads. Listing them as named exports would read them at import, the
 * very call this plugin exists to keep off startup. A bundle that imports one
 * by name fails to build, loudly, rather than quietly bringing the call back.
 *
 * @returns The export names, sorted.
 */
function httpValueExports(): string[] {
  const http = createRequire(import.meta.url)('node:http') as object;
  return Object.entries(Object.getOwnPropertyDescriptors(http))
    .filter(([name, descriptor]) => !descriptor.get && /^[A-Za-z_$][\w$]*$/.test(name))
    .map(([name]) => name)
    .sort();
}

/**
 * esbuild plugin that loads `node:http` through `require` wherever a bundle
 * `import`s it (startup freeze, item 66; Batch 50's "node:http still calls
 * crypto.getHashes() at startup").
 *
 * An ES `import` of a Node built-in makes Node build the module's ES facade,
 * and building it reads every export, getters included. `node:http`'s
 * `WebSocket` getter loads Node's own undici, and undici calls
 * `crypto.getHashes()` as it loads: the OpenSSL call that can deadlock against
 * Node's CA-certificate loader thread and hang `dorkos` with no output. A
 * `require('node:http')` builds no facade and reads no getter, so it makes no
 * such call.
 *
 * It only rewrites ES `import`s. A CommonJS dependency's `require('http')`
 * already takes the safe path, as long as the bundle has a real `require` in
 * scope: the banner `createRequire` both bundles carry. Without that banner
 * esbuild's stand-in throws `Dynamic require of "http" is not supported`
 * (DOR-5735). The two fixes travel together; `scripts/cli-bundle-smoke.mjs`
 * checks both against the built CLI.
 *
 * @returns The configured esbuild plugin.
 */
export function nodeHttpViaRequirePlugin(): Plugin {
  return {
    name: 'node-http-via-require',
    setup(build) {
      build.onResolve({ filter: HTTP_SPECIFIER }, (args) =>
        args.kind === 'import-statement' || args.kind === 'dynamic-import'
          ? { path: 'node:http', namespace: NAMESPACE }
          : undefined
      );
      build.onLoad({ filter: /.*/, namespace: NAMESPACE }, () => ({
        contents: [
          "import { createRequire } from 'node:module';",
          "const http = createRequire(import.meta.url)('node:http');",
          'export default http;',
          `export const { ${httpValueExports().join(', ')} } = http;`,
        ].join('\n'),
        loader: 'js',
      }));
    },
  };
}

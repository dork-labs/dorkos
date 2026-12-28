/**
 * Is `better-sqlite3` built for the Node that is running?
 *
 * Its native file works with one Node major version only. pnpm saves a build
 * per Node major and labels each one correctly, but it never swaps the build in
 * a `node_modules` that already has the package. So a checkout first installed
 * under Node 22 keeps the Node 22 build after a later `pnpm install` under
 * Node 24, and every test that opens a database then fails: thousands of
 * failures with one cause. Packaging the desktop app leaves the same kind of
 * mismatch behind, with a build for Electron.
 *
 * Two callers:
 *
 *   * `prepare` in the root package.json runs `scripts/native-sqlite-repair.mjs`
 *     after every install, which rebuilds the file when it is the wrong one. It
 *     does so only under the Node in `.nvmrc`: under any other, the build is
 *     often right and the Node is wrong.
 *   * The server and db Vitest projects load `scripts/lib/native-sqlite-setup.mjs`
 *     as a global setup, which stops the run with one clear message. A person
 *     can switch Node after installing, and no install step can see that.
 *
 * Only a version mismatch counts. A missing package or any other load error is
 * left for the code that really needs the database to report.
 */
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The command that puts the right build in place. */
export const REBUILD_COMMAND = 'pnpm rebuild better-sqlite3';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

/**
 * Is the running Node the one this repo asks for?
 *
 * @param nodeVersion - The running Node's version, such as `v24.19.0`.
 * @param wanted - What `.nvmrc` says, such as `24` or `v24.19.0`.
 */
export function isRepoNode(
  nodeVersion = process.version,
  wanted = readFileSync(path.join(repoRoot, '.nvmrc'), 'utf8')
) {
  const major = (version) => version.trim().replace(/^v/, '').split('.')[0];
  return major(nodeVersion) === major(wanted);
}

/**
 * Where this checkout's native file is.
 *
 * @param root - The checkout to look in.
 */
export function nativeFile(root = repoRoot) {
  const require = createRequire(path.join(root, 'packages/db/package.json'));
  return path.join(
    path.dirname(realpathSync(require.resolve('better-sqlite3/package.json'))),
    'build/Release/better_sqlite3.node'
  );
}

/**
 * Open an in-memory database with this checkout's own copy of the package.
 *
 * It resolves from `packages/db`, which depends on it; the root package.json
 * does not. Node also searches every folder above the checkout, so a stray
 * `~/node_modules` can answer instead. That copy says nothing about this
 * checkout, and is refused.
 *
 * @param root - The checkout to look in.
 */
export function openDatabase(root = repoRoot) {
  const require = createRequire(path.join(root, 'packages/db/package.json'));
  const found = realpathSync(require.resolve('better-sqlite3'));
  if (!found.startsWith(realpathSync(root) + path.sep)) {
    throw new Error(`better-sqlite3 is not installed in this checkout (found ${found})`);
  }
  const Database = require('better-sqlite3');
  new Database(':memory:').close();
}

/**
 * The versions in a "was compiled against a different Node.js version" error.
 *
 * @param error - Whatever loading the package threw.
 * @returns The build's and this Node's module versions, or `null` for any other error.
 */
export function readMismatch(error) {
  const message = error instanceof Error ? error.message : String(error);
  const versions = [...message.matchAll(/NODE_MODULE_VERSION (\d+)/g)].map((match) => match[1]);
  return versions.length >= 2 ? { built: versions[0], running: versions[1] } : null;
}

/**
 * Load the package and say whether its build is for another Node.
 *
 * @param open - Opens a database; replaced in tests.
 * @returns The mismatch, or `null` when it loads or fails for another reason.
 */
export function findMismatch(open = openDatabase) {
  try {
    open();
    return null;
  } catch (error) {
    return readMismatch(error);
  }
}

/**
 * One message that names the cause and the fix.
 *
 * @param mismatch - What {@link findMismatch} found.
 * @param nodeVersion - The running Node's version, such as `v24.19.0`.
 * @param repoNode - Whether that is the Node this repo asks for.
 */
export function describeMismatch(
  mismatch,
  nodeVersion = process.version,
  repoNode = isRepoNode(nodeVersion)
) {
  return (
    `better-sqlite3 was built for a different Node (module version ${mismatch.built}; ` +
    `Node ${nodeVersion} needs ${mismatch.running}), so nothing here can open a database.\n` +
    (repoNode
      ? `Fix it from the repo root: ${REBUILD_COMMAND}`
      : 'This repo uses the Node version in .nvmrc. Switch to it (`nvm use`), then run `pnpm install`.')
  );
}

/**
 * Rebuild the native file when it is for another Node, and say how that went.
 *
 * The old file is moved aside first. The rebuild then writes a new one, so a
 * running server keeps the file it loaded, and a copy that pnpm's store shares
 * through a hard link is not changed. If no database opens afterwards, the old
 * file goes back: a failed `node-gyp rebuild` deletes the whole `build` folder,
 * and a missing file would hide the mismatch from the next install.
 *
 * @param steps - What it reads and runs; replaced in tests.
 * @returns `'fine'`, `'wrong-node'`, `'repaired'` or `'failed'`.
 */
export function repair({ probe, rebuild, file, repoNode, log }) {
  const before = probe();
  if (!before.mismatch) return 'fine';
  if (!repoNode()) {
    log(describeMismatch(before.mismatch, process.version, false));
    return 'wrong-node';
  }
  log('better-sqlite3 was built for another Node. Rebuilding it...');
  // Beside `build`, not in it, because the rebuild may delete that folder.
  const installed = file();
  const aside = path.join(path.dirname(installed), '../../better_sqlite3.node.before-repair');
  renameSync(installed, aside);
  let opens = false;
  try {
    rebuild();
    opens = probe().opens;
  } finally {
    if (opens) {
      rmSync(aside, { force: true });
    } else {
      mkdirSync(path.dirname(installed), { recursive: true });
      renameSync(aside, installed);
    }
  }
  log(
    opens
      ? 'better-sqlite3 now matches this Node.'
      : describeMismatch(before.mismatch, process.version, true)
  );
  return opens ? 'repaired' : 'failed';
}

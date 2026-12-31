/**
 * Runs at the end of `pnpm install` (the root `prepare` script): rebuilds
 * `better-sqlite3` when the installed build is for another Node. See
 * `lib/native-sqlite.mjs` for why pnpm leaves the wrong one in place.
 *
 * It rebuilds only under the Node in `.nvmrc`. An install from a shell on another
 * Node would otherwise swap a good build for one the repo's own Node can't load.
 *
 * It never fails the install. When the rebuild doesn't work it says what to run,
 * and the test setup stops with the same message. CI installs from scratch with
 * one Node, so there is nothing to repair there.
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isRepoNode, nativeFile, REBUILD_COMMAND, repair } from './lib/native-sqlite.mjs';

/** A download takes seconds; a build from source, a minute or two. */
const REBUILD_TIMEOUT_MS = 5 * 60 * 1000;

const lib = JSON.stringify(new URL('./lib/native-sqlite.mjs', import.meta.url).href);
const PROBE = `
  import { openDatabase, readMismatch } from ${lib};
  let result = { opens: true, mismatch: null };
  try { openDatabase(); } catch (error) { result = { opens: false, mismatch: readMismatch(error) }; }
  process.stdout.write(JSON.stringify(result));
`;

/**
 * Try the file in its own process. A process can't load a second copy of a file
 * it has already tried, and macOS can kill one that loads a file left by desktop
 * packaging; that counts as a mismatch too.
 */
function probe() {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', PROBE], {
    encoding: 'utf8',
  });
  if (child.signal) {
    return {
      opens: false,
      mismatch: { built: `unknown, ${child.signal}`, running: process.versions.modules },
    };
  }
  return JSON.parse(child.stdout);
}

if (!process.env.CI) {
  try {
    repair({
      probe,
      // One fixed string through a shell: on Windows pnpm is a .cmd file, which
      // Node won't start directly.
      rebuild: () =>
        spawnSync(REBUILD_COMMAND, {
          cwd: fileURLToPath(new URL('../', import.meta.url)),
          shell: true,
          stdio: 'inherit',
          timeout: REBUILD_TIMEOUT_MS,
        }),
      file: nativeFile,
      repoNode: isRepoNode,
      log: (line) => console.log(line),
    });
  } catch (error) {
    console.warn(`Could not check better-sqlite3's build: ${error.message}`);
  }
}

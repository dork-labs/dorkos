import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_PKG = path.resolve(__dirname, '..');

const NATIVE_MODULES = ['node-pty'];

/**
 * Rebuild node-pty for Electron's own Node, immediately before packaging.
 *
 * `better-sqlite3` is not here on purpose: since 13 it is built on Node-API
 * and ships one ready-made binary per platform, which Node and Electron both
 * load. `--only` keeps it out; `-w` would add to the default list, not limit it.
 *
 * Runs from the PACKAGING entry points only (`pack`/`dist` scripts and the
 * desktop-release workflow), never from `build`: the rebuilt binary lives in
 * the pnpm store shared by the whole monorepo, and a plain build must leave
 * that store alone. After packaging locally, `pnpm rebuild node-pty` puts the
 * system-Node binary back.
 *
 * It calls the `@electron/rebuild` CLI instead of electron-builder's built-in
 * `npmRebuild`, which was observed producing a native binary that looked right
 * and still failed to `dlopen`. It runs as a subprocess because the package's
 * JS API throws `paths[0] must be of type string` in this monorepo's
 * npm-config environment. electron-builder.yml sets `npmRebuild: false` so the
 * binary built here is packaged as it is.
 */
function main(): void {
  const electronPkg = JSON.parse(
    readFileSync(path.join(DESKTOP_PKG, 'node_modules/electron/package.json'), 'utf-8')
  ) as { version: string };

  console.log(
    `Rebuilding ${NATIVE_MODULES.join(', ')} for Electron ${electronPkg.version} (${process.arch})...`
  );
  // On Windows the `.bin` shim is `electron-rebuild.cmd`; the extensionless
  // Unix shim doesn't exist there. Node also refuses to spawn a `.cmd` without
  // `shell: true` (CVE-2024-27980 hardening), so opt into a shell on Windows
  // only. The args are all trusted (a package.json version, a fixed arch, and
  // a hardcoded module list) — no untrusted input reaches the shell.
  const isWindows = process.platform === 'win32';
  const cli = path.join(
    DESKTOP_PKG,
    'node_modules/.bin',
    isWindows ? 'electron-rebuild.cmd' : 'electron-rebuild'
  );
  execFileSync(
    cli,
    ['-f', '-v', electronPkg.version, '-a', process.arch, '--only', NATIVE_MODULES.join(',')],
    { cwd: DESKTOP_PKG, stdio: 'inherit', shell: isWindows }
  );
  console.log('✓ Native addon rebuilt for Electron.');
}

main();

// Its own block, not a bare console.log line: electron-builder and
// @electron/rebuild both stream verbose output, and one line gets lost in it.
// Only a successful rebuild reaches it, because a failed one throws.
const RULE = '═'.repeat(70);
console.log(`
${RULE}
⚠️  ${NATIVE_MODULES.join(' and ')} in the shared pnpm store is now built for Electron.
   To put the system-Node build back:

       pnpm rebuild ${NATIVE_MODULES.join(' ')}

   Details: contributing/desktop-app-development.md §2.
${RULE}
`);

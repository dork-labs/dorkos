import { realpathSync, statSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';

interface CodexBrowserFixture {
  dorkHome: string;
  project: string;
  binaryPath: string;
}

let pending: CodexBrowserFixture | undefined;
let consumed = false;

/** Refuse the native browser fixture on any host with a non-loopback network address. */
export function assertLoopbackOnly(): void {
  const addresses = Object.values(networkInterfaces()).flatMap((entries) => entries ?? []);
  if (!addresses.some(({ internal }) => internal) || addresses.some(({ internal }) => !internal)) {
    throw new Error('Run the native Codex browser fixture with only a loopback network interface.');
  }
}

function privateDirectory(path: string): boolean {
  const stat = statSync(path);
  return (
    realpathSync(path) === path &&
    stat.isDirectory() &&
    stat.uid === process.getuid?.() &&
    (stat.mode & 0o777) === 0o700
  );
}

/** Admit the e2e entry's verified bundled executable for one isolated test-mode startup. */
export function installCodexBrowserFixture(fixture: CodexBrowserFixture): void {
  // eslint-disable-next-line no-restricted-syntax -- the e2e entry arms the fixture before loading server startup.
  const { DORKOS_TEST_RUNTIME, HOME, CODEX_HOME, CLAUDE_CONFIG_DIR } = process.env;
  if (DORKOS_TEST_RUNTIME !== 'true' || pending || consumed)
    throw new Error('Codex browser fixture requires an unused test-mode startup.');
  assertLoopbackOnly();
  const { dorkHome, project, binaryPath } = fixture;
  const root = dirname(dorkHome);
  const home = join(dorkHome, 'home');
  if (
    dirname(root) !== realpathSync('/tmp') ||
    !basename(root).startsWith('dorkos-codex-native-') ||
    dorkHome !== join(root, 'data') ||
    project !== join(root, 'project') ||
    HOME !== home ||
    CODEX_HOME !== join(home, '.codex') ||
    CLAUDE_CONFIG_DIR !== join(home, '.claude') ||
    ![root, dorkHome, home, project, CODEX_HOME].every(privateDirectory) ||
    !isAbsolute(binaryPath)
  )
    throw new Error('Codex browser fixture requires its own private data, home, and project.');
  pending = { dorkHome, project, binaryPath };
}

/** Consume the fixture inside test-mode composition, with the server's resolved data identity. */
export function takeCodexBrowserFixture(dorkHome: string): CodexBrowserFixture | undefined {
  const fixture = pending;
  pending = undefined;
  consumed = true;
  if (fixture && fixture.dorkHome !== dorkHome)
    throw new Error('Codex browser fixture data directory does not match the test server.');
  return fixture;
}

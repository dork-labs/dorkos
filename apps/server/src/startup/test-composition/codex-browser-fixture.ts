import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import {
  assertNativeFixtureLoopback,
  isPrivateFixtureDirectory,
} from './native-fixture-environment.js';

interface CodexBrowserFixture {
  dorkHome: string;
  project: string;
  binaryPath: string;
}

let pending: CodexBrowserFixture | undefined;
let consumed = false;

/**
 * Refuse the native browser fixture on any host with a non-loopback network address.
 *
 * @internal Exported for testing.
 */
export function assertLoopbackOnly(): void {
  assertNativeFixtureLoopback('native Codex browser fixture');
}

/**
 * Admit the e2e entry's verified bundled executable for one isolated test-mode startup.
 *
 * @internal Exported for testing.
 */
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
    ![root, dorkHome, home, project, CODEX_HOME].every(isPrivateFixtureDirectory) ||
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

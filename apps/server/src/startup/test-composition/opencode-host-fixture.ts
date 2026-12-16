import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import {
  assertNativeFixtureLoopback,
  isPrivateFixtureDirectory,
} from './native-fixture-environment.js';

interface OpenCodeHostFixture {
  dorkHome: string;
  project: string;
  binaryPath: string;
  sidecarPort: number;
}

let pending: OpenCodeHostFixture | undefined;
let consumed = false;

/**
 * Admit the OpenCode restart driver for one isolated test-mode startup.
 *
 * @internal Exported for testing.
 */
export function installOpenCodeHostFixture(fixture: OpenCodeHostFixture): void {
  // eslint-disable-next-line no-restricted-syntax -- this permit is installed before loading the server env.
  const env = process.env;
  if (env.DORKOS_TEST_RUNTIME !== 'true' || pending || consumed) {
    throw new Error('OpenCode host fixture requires an unused test-mode startup.');
  }
  assertNativeFixtureLoopback('native OpenCode restart fixture');
  const { dorkHome, project, binaryPath, sidecarPort } = fixture;
  const root = dirname(dorkHome);
  const home = join(dorkHome, 'home');
  const config = join(home, '.config');
  const data = join(home, '.local', 'share');
  const cache = join(home, '.cache');
  const state = join(home, '.local', 'state');
  const tmp = join(root, 'tmp');
  if (
    dirname(root) !== realpathSync('/tmp') ||
    !basename(root).startsWith('dorkos-opencode-restart-') ||
    dorkHome !== join(root, 'data') ||
    project !== join(root, 'project') ||
    env.DORKOS_BOUNDARY !== root ||
    env.HOME !== home ||
    env.CLAUDE_CONFIG_DIR !== join(home, '.claude') ||
    env.CODEX_HOME !== join(home, '.codex') ||
    env.DORKOS_CLOUD_CREDITS !== '0' ||
    env.XDG_CONFIG_HOME !== config ||
    env.XDG_DATA_HOME !== data ||
    env.XDG_CACHE_HOME !== cache ||
    env.XDG_STATE_HOME !== state ||
    env.OPENCODE_DB !== join(data, 'opencode', 'opencode.db') ||
    env.TMPDIR !== tmp ||
    ![root, dorkHome, home, project, config, data, cache, state, tmp, join(home, '.claude')].every(
      isPrivateFixtureDirectory
    ) ||
    !isAbsolute(binaryPath) ||
    !Number.isInteger(sidecarPort) ||
    sidecarPort < 1024 ||
    sidecarPort > 65535
  ) {
    throw new Error('OpenCode host fixture requires its own private data, home, and project.');
  }
  pending = { ...fixture };
}

/** Consume the permit only during test-mode startup for its own data directory. */
export function takeOpenCodeHostFixture(dorkHome: string): OpenCodeHostFixture | undefined {
  const fixture = pending;
  pending = undefined;
  consumed = true;
  if (fixture && fixture.dorkHome !== dorkHome) {
    throw new Error('OpenCode host fixture data directory does not match the test server.');
  }
  return fixture;
}

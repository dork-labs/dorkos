import { execFileSync } from 'node:child_process';
import { PINNED_CODEX_APP_SERVER_VERSION } from '../../server/src/services/runtimes/codex/app-server/protocol/methods.js';
import { resolveCodexVendoredBinary } from '../../server/src/services/runtimes/codex/check-dependencies.js';
import { installCodexBrowserFixture } from '../../server/src/startup/test-composition/codex-browser-fixture.js';

const { DORK_HOME: dorkHome, DORKOS_DEFAULT_CWD: project } = process.env;
const binaryPath = resolveCodexVendoredBinary();
if (!dorkHome || !project || !binaryPath)
  throw new Error('The native browser fixture requires private directories and bundled Codex.');

installCodexBrowserFixture({ dorkHome, project, binaryPath });
const version = execFileSync(binaryPath, ['--version'], { encoding: 'utf8', timeout: 5000 });
if (version.trim().split(/\s+/).at(-1) !== PINNED_CODEX_APP_SERVER_VERSION)
  throw new Error(`This fixture requires Codex ${PINNED_CODEX_APP_SERVER_VERSION}.`);

// Use the ordinary startup after the e2e process has admitted the one private fixture.
await import(new URL('../../server/src/index.ts', import.meta.url).href);

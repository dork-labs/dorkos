import { pinnedOpenCode } from '../../server/src/services/runtimes/opencode/__tests__/pinned-opencode.js';
import { EVAL_SHUTDOWN_ARGUMENT } from '../../server/src/startup/shutdown/eval-contract.js';
import { installOpenCodeHostFixture } from '../../server/src/startup/test-composition/opencode-host-fixture.js';

// eslint-disable-next-line no-restricted-syntax -- arm the fixture before env.ts captures the server settings.
const { DORK_HOME: dorkHome, DORKOS_DEFAULT_CWD: project } = process.env;
const binaryPath = pinnedOpenCode();
if (process.argv[2] !== EVAL_SHUTDOWN_ARGUMENT)
  throw new Error('Missing fixture shutdown channel.');
const sidecarPort = Number(process.argv[3]);
if (!dorkHome || !project || !binaryPath) {
  throw new Error('The OpenCode restart fixture requires private directories and pinned OpenCode.');
}

installOpenCodeHostFixture({ dorkHome, project, binaryPath, sidecarPort });
await import(new URL('../../server/src/index.ts', import.meta.url).href);

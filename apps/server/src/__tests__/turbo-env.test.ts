/**
 * `turbo.json` lets through every name the server's env schema declares
 * (DOR-5717), or the name is excused here with the reason.
 *
 * turbo runs in strict env mode (`turbo.json` sets no `envMode`), so a task sees
 * only the names it lists: a variable set in a shell or `.env` but missing from
 * `turbo.json` silently does nothing in `pnpm dev`, a test run or a build. A new
 * schema name fails this test until it is listed (`globalPassThroughEnv` for a
 * runtime setting, a task's `env` for one that changes a build) or excused below.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { turboEnvGaps, turboEnvPatterns } from '@dorkos/shared/env-declaration';
import { serverEnvSchema } from '../env.js';
import { communityEnvSchema } from '../services/spaces/config.js';
import { decisionsEnvSchema } from '../services/spaces/decisions/settings.js';

const turbo = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', '..', '..', '..', 'turbo.json'), 'utf8')
);

/** Server names turbo need not pass through, and why. */
const NOT_THROUGH_TURBO: Record<string, string> = {
  // Set by the operating system, not a DorkOS setting.
  HOME: 'the operating system sets it',
  LANG: 'the operating system sets it',
  LC_ALL: 'the operating system sets it',
  LC_MESSAGES: 'the operating system sets it',
  // Set by the program that starts the server, which never runs under turbo.
  DORKOS_CLAUDE_CLI_PATH: 'set by the desktop app for the server it starts',
  DORKOS_CLI_ENTRYPOINT: 'set by the dorkos command for the server it starts',
  DORKOS_CLI_VERSION: 'set by the dorkos command for the server it starts',
  DORKOS_DESKTOP_VERSION: 'set by the desktop app for the server it starts',
  DORKOS_DISTRIBUTION: 'set by whatever launches the server (desktop, CLI, Docker image)',
  DORKOS_SYSTEM_LOCALE: 'set by the desktop app for the server it starts',
  DORKOS_LOCAL_BROWSER_BRIDGE: 'set by the desktop app for the server it starts',
  DORKOS_LOCAL_BROWSER_BRIDGE_TOKEN: 'set by the desktop app for the server it starts',
  DORKOS_SERVER_ROLE: 'set by DorkOS Cloud when it starts a hub; `pnpm dev` ignores it on purpose',
  DORKOS_HUB_INSTANCE_KEY: 'set by DorkOS Cloud when it starts a hub',
  // Credentials for a deployment. Kept out of turbo so a developer's own value never
  // reaches a test run.
  BETTER_AUTH_SECRET: 'a credential; DorkOS makes and keeps one when it is unset',
  GITHUB_TOKEN: 'a credential; read from the environment gh already set up',
  DORKOS_POSTHOG_KEY: 'a credential for your own PostHog, set in a deployment',
  NANGO_ENCRYPTION_KEY: 'a credential for a self-hosted Nango, set in a deployment',
  // Set by the test and demo harnesses that start the server directly, not via turbo.
  DORKOS_APPROVAL_TTL_MS: 'set by the eval harness for the server it starts',
  DORKOS_REPLAY_RECORDING: 'set by the demo harness for the server it starts',
  DORKOS_TEST_CLOUD_AUTO_APPROVE: 'set by the capture harness for the server it starts',
  DORKOS_TEST_MIGRATION_STOP_AFTER_STEP: 'set by the data-update tests for the server they start',
  DORKOS_TEST_RUNTIME_CLAUDE_ALIAS: 'set by the e2e harness for the server it starts',
  DORKOS_TEST_RUNTIME_DOE: 'set by the e2e harness for the server it starts',
  DORKOS_Q3_CANARY_MAP: 'set by the q3 contention harness for the server it starts',
  DORKOS_Q3_DURATION_MS: 'set by the q3 contention harness for the server it starts',
  DORKOS_Q3_TICK_MS: 'set by the q3 contention harness for the server it starts',
  DORKOS_TLS_PORT: 'test homes only until the certificate story ships (DOR-3173)',
  DORKOS_TLS_CERT: 'test homes only until the certificate story ships (DOR-3173)',
  DORKOS_TLS_KEY: 'test homes only until the certificate story ships (DOR-3173)',
  DORKOS_TLS_HOST: 'test homes only until the certificate story ships (DOR-3173)',
  DORKOS_MANAGED_REMOTE: 'off until its live acceptance passes (DOR-2086); not a dev setting yet',
  DORKOS_CLOUD_CREDITS:
    'a spend switch: no turbo task may receive one (packages/evals paid-provider.test.ts)',
};

describe('turbo.json and the space server env schema', () => {
  it('needs none of its names: the space server never runs as a turbo task', () => {
    // It runs from its own image (or `apps/space/compose.yml`), which sets its
    // environment directly; its tests build their settings in code. So every
    // COMMUNITY_* name is excused by this one rule, and the rule is checked: a
    // space name that does not start with COMMUNITY_ fails here.
    const names = [
      ...Object.keys(communityEnvSchema.shape),
      ...Object.keys(decisionsEnvSchema.shape),
    ];
    expect(names.filter((name) => !name.startsWith('COMMUNITY_'))).toEqual([]);
    expect(turboEnvPatterns(turbo).filter((pattern) => pattern.startsWith('COMMUNITY_'))).toEqual(
      []
    );
  });
});

describe('turbo.json and the server env schema', () => {
  const names = Object.keys(serverEnvSchema.shape);

  it('lets every declared name through, or excuses it', () => {
    expect(turboEnvGaps(names, turbo, NOT_THROUGH_TURBO)).toEqual([]);
  });

  it('excuses only names that are declared and not already listed', () => {
    const patterns = turboEnvPatterns(turbo);
    const stale = Object.keys(NOT_THROUGH_TURBO).filter(
      (name) => !names.includes(name) || turboEnvGaps([name], turbo, {}).length === 0
    );
    expect(stale, 'remove these from NOT_THROUGH_TURBO').toEqual([]);
    expect(patterns.length).toBeGreaterThan(20);
  });
});

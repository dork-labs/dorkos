/**
 * `turbo.json` lets through every name the CLI's env schema declares (DOR-5717),
 * or the name is excused here with the reason. See the server's twin,
 * `apps/server/src/__tests__/turbo-env.test.ts`, for why this matters.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { turboEnvGaps } from '@dorkos/shared/env-declaration';
import { cliEnvSchema } from '../env.js';

const turbo = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', '..', '..', '..', 'turbo.json'), 'utf8')
);

/** Set by the operating system or another tool, not a DorkOS setting. */
const PLATFORM = 'set by the system or another tool, not a DorkOS setting';
/** The dorkos command runs from a shell or the desktop app, never as a turbo task. */
const CLI_ONLY = 'read only by the dorkos command, which never runs as a turbo task';

/** CLI names turbo need not pass through, and why. */
const NOT_THROUGH_TURBO: Record<string, string> = {
  APPDATA: PLATFORM,
  EDITOR: PLATFORM,
  FLY_CONFIG_DIR: PLATFORM,
  GH_CONFIG_DIR: PLATFORM,
  HOME: PLATFORM,
  INVOCATION_ID: PLATFORM,
  LOCALAPPDATA: PLATFORM,
  NO_COLOR: PLATFORM,
  PATH: PLATFORM,
  PROGRAMFILES: PLATFORM,
  'PROGRAMFILES(X86)': PLATFORM,
  TERM: PLATFORM,
  USERPROFILE: PLATFORM,
  XDG_CONFIG_HOME: PLATFORM,
  BETTER_AUTH_SECRET:
    'a credential for a real install; the dorkos command never runs as a turbo task',
  DORKOS_API_KEY: 'a credential for a real install; the dorkos command never runs as a turbo task',
  DORKOS_AGENT_TOKEN:
    'a credential for a real install; the dorkos command never runs as a turbo task',
  DORKOS_SESSION_ID:
    "set by DorkOS in an agent's shell; the dorkos command never runs as a turbo task",
  DORKOS_API_URL: CLI_ONLY,
  DORKOS_DISTRIBUTION: 'set by whatever launches DorkOS (desktop, Docker image)',
  DORKOS_NO_NEWSLETTER_TIP: CLI_ONLY,
  DORKOS_OPEN: CLI_ONLY,
  DORKOS_STARTUP_RETRY_OF: 'set by the dorkos command for its own retry',
  LOG_LEVEL: CLI_ONLY,
  DORKOS_TELEMETRY_SINK: 'your own PostHog, set in a deployment with its host and key',
};

describe('turbo.json and the CLI env schema', () => {
  const names = Object.keys(cliEnvSchema.shape);

  it('lets every declared name through, or excuses it', () => {
    expect(turboEnvGaps(names, turbo, NOT_THROUGH_TURBO)).toEqual([]);
  });

  it('excuses only names that are declared and not already listed', () => {
    const stale = Object.keys(NOT_THROUGH_TURBO).filter(
      (name) => !names.includes(name) || turboEnvGaps([name], turbo, {}).length === 0
    );
    expect(stale, 'remove these from NOT_THROUGH_TURBO').toEqual([]);
  });
});

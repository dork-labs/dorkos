/**
 * `turbo.json` lets through every name the desktop app's env schema declares
 * (DOR-5717), or the name is excused here with the reason. See the server's
 * twin, `apps/server/src/__tests__/turbo-env.test.ts`, for why this matters.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { turboEnvGaps } from '@dorkos/shared/env-declaration';
import { desktopEnvSchema } from '../env.js';

const turbo = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', '..', '..', '..', 'turbo.json'), 'utf8')
);

/** Desktop names turbo need not pass through, and why. */
const NOT_THROUGH_TURBO: Record<string, string> = {
  PATH: 'set by the system',
  SHELL: 'set by the system',
  ELECTRON_RENDERER_URL: 'set by electron-vite inside its own dev run',
  DORKOS_PARENT_PID: 'set by the desktop app for the server it starts',
  DORKOS_PARENT_STARTED_AT: 'set by the desktop app for the server it starts',
  NODE_EXTRA_CA_CERTS: 'set by the desktop app for the server it starts',
  DORKOS_DESKTOP_SUPPRESS_HEARTBEAT:
    'set by the packaged-app smoke checks, which run outside turbo',
  DORKOS_DESKTOP_SUPPRESS_INSTALL_PROMPT:
    'set by the packaged-app smoke checks, which run outside turbo',
  DORKOS_TELEMETRY_SINK: 'your own PostHog, set in a deployment with its host and key',
};

describe('turbo.json and the desktop env schema', () => {
  const names = Object.keys(desktopEnvSchema.shape);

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

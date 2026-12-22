/**
 * `turbo.json` and the web app's env schema (DOR-5717). The schema holds only
 * Vite's own build facts, which Vite sets itself; a real `VITE_*` variable must go
 * in the build task's `env` list, which the `VITE_*` pattern already covers.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { turboEnvGaps } from '@dorkos/shared/env-declaration';
import { clientEnvSchema } from '../env';

const turbo = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', '..', '..', '..', 'turbo.json'), 'utf8')
);

/** Web app names turbo need not pass through, and why. */
const NOT_THROUGH_TURBO: Record<string, string> = {
  MODE: "Vite's own build mode, set by Vite, not an environment variable",
  DEV: "Vite's own dev flag, set by Vite, not an environment variable",
};

describe('turbo.json and the web app env schema', () => {
  it('lets every declared name through, or excuses it', () => {
    expect(turboEnvGaps(Object.keys(clientEnvSchema.shape), turbo, NOT_THROUGH_TURBO)).toEqual([]);
  });

  it('lets a VITE_ name through to the build', () => {
    expect(turboEnvGaps(['VITE_EXAMPLE'], turbo, {})).toEqual([]);
  });
});

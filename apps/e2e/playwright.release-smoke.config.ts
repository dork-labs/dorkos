import { defineConfig, devices } from '@playwright/test';

/**
 * The release smoke (DOR-5123, design §6): one spec against a `dorkos` the
 * smoke job installed from the tarball a release is about to publish.
 *
 * Its own config, because nothing here boots a server: the job starts the
 * installed `dorkos` itself and names it in `RELEASE_SMOKE_URL`, and
 * `RELEASE_SMOKE_VERSION` is the version it must report. No retries: a smoke
 * that needs a second try is a release that should not ship.
 *
 * release-smoke/require-env.ts refuses to start without both variables; the
 * config itself loads without them, so tools that only read it don't fail.
 */
export default defineConfig({
  testDir: './release-smoke',
  globalSetup: './release-smoke/require-env.ts',
  reporter: [['list']],
  workers: 1,
  retries: 0,
  timeout: 120_000,
  forbidOnly: true,
  use: { baseURL: process.env.RELEASE_SMOKE_URL, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});

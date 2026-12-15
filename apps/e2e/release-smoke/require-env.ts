/**
 * The release smoke's global setup: refuse to run unless the smoke job named the
 * installed `dorkos` it started and the version that server must report.
 *
 * The check runs here, not at the top of playwright.release-smoke.config.ts, so
 * a tool that only reads the config (knip, `playwright test --list`) can load it
 * without the job's variables (DOR-4629). A run without them still stops before
 * any test starts.
 */
export default function requireReleaseSmokeEnv(): void {
  // eslint-disable-next-line no-restricted-syntax -- set by the smoke job, not read by the app
  if (!process.env.RELEASE_SMOKE_URL || !process.env.RELEASE_SMOKE_VERSION) {
    throw new Error('RELEASE_SMOKE_URL and RELEASE_SMOKE_VERSION are both required.');
  }
}

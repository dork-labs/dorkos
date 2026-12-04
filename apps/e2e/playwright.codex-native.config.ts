import { defineConfig, devices } from '@playwright/test';
import { assertSealedLane, CLIENT_URL } from './codex-native/lane';

assertSealedLane();

export default defineConfig({
  // The main suite inventories *.spec.ts under tests. This fixture is selected
  // only by this config, in a prepared lane with only loopback networking.
  testDir: './codex-native',
  testMatch: 'subagent.journey.ts',
  globalSetup: './global-setup.ts',
  reporter: [['list']],
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  use: { ...devices['Desktop Chrome'], baseURL: CLIENT_URL, trace: 'retain-on-failure' },
  webServer: {
    command: 'node --import tsx codex-native/launch.ts',
    url: CLIENT_URL,
    timeout: 120_000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    stdout: 'pipe',
    stderr: 'pipe',
  },
});

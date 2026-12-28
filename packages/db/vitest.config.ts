import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // What `--project <name>` matches from the repo root. Rationale:
    // apps/server/vitest.config.ts. Pinned for every project by
    // scripts/__tests__/vitest-projects.test.ts (DOR-1822).
    name: 'db',
    environment: 'node',
    include: ['src/**/__tests__/**/*.test.ts'],
    globals: false,
    // One clear stop when better-sqlite3 was built for another Node.
    globalSetup: ['../../scripts/lib/native-sqlite-setup.mjs'],
    passWithNoTests: true,
    // Honors the pre-push gate's VITEST_RETRY budget; 0 when unset. CI sets its
    // own budget on the command line instead (DOR-1701).
    // Rationale: apps/server/vitest.config.ts. Pinned for every project by
    // scripts/__tests__/vitest-projects.test.ts (DOR-1772).
    retry: process.env.VITEST_RETRY ? Number(process.env.VITEST_RETRY) : 0,
    // Most tests here open a real SQLite file and run every migration first, so
    // on a busy CI runner one can pass 5 s without anything being wrong: the
    // backup, program-callers and waker-off-since tests did, on three PRs in
    // Dec 2026, each passing on re-run and locally. 30 s still catches a hang.
    testTimeout: 30_000,
  },
});
